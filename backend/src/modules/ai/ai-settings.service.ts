import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Company } from '../companies/entities/company.entity';
import { EncryptionService } from '../encryption/encryption.service';
import { assertTier } from '@shared/utils/tier.util';
import {
  AiKeyStatus,
  AiModelOption,
  AiProviderError,
  ByokProviderName,
} from './ai-provider';
import { createByokProvider, stripGeminiModelPrefix } from './providers';
import { CompanyAiSettings } from './entities/company-ai-settings.entity';
import { AiService } from './ai.service';
import { AI_KEY_ENV, BYOK_TIERS, CHECK_MESSAGES } from './ai.constants';
import { ListAiModelsDto } from './dto/list-ai-models.dto';
import { SaveAiProviderDto } from './dto/save-ai-provider.dto';

// Never carries the key or its ciphertext.
export interface AiProviderView {
  enabled: boolean;
  provider: ByokProviderName | null;
  model: string | null;
  keyLast4: string | null;
  status: AiKeyStatus | null;
  checkedAt: string | null;
}

const KEY_REQUIRED_MESSAGE = 'Enter the API key for this provider';

const NO_KEY_MESSAGE = 'Save a key before turning it on';

const ENCRYPTION_MESSAGE = 'Saving an AI key is not available right now';

@Injectable()
export class AiSettingsService {
  constructor(
    @InjectRepository(CompanyAiSettings)
    private readonly settingsRepo: Repository<CompanyAiSettings>,
    @InjectRepository(Company)
    private readonly companyRepo: Repository<Company>,
    private readonly encryption: EncryptionService,
    private readonly ai: AiService,
  ) {}

  async get(companyId: string): Promise<AiProviderView> {
    return this.view(await this.findRow(companyId));
  }

  async listModels(
    companyId: string,
    dto: ListAiModelsDto,
  ): Promise<AiModelOption[]> {
    await assertTier(this.companyRepo, companyId, BYOK_TIERS);
    const row = await this.findRow(companyId);
    const apiKey = this.keyFor(row, dto.provider, dto.apiKey);
    const provider = createByokProvider(dto.provider, {
      companyId,
      apiKey,
      model: '',
      keyCiphertext: null,
    });
    try {
      const models = await provider.listModels();
      return models.sort(
        (a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) ||
          a.id.localeCompare(b.id),
      );
    } catch (err) {
      if (err instanceof AiProviderError) {
        throw new BadRequestException(CHECK_MESSAGES[err.outcome]);
      }
      throw err;
    }
  }

  // Nothing is stored unless the forced tool call succeeds.
  async save(
    companyId: string,
    dto: SaveAiProviderDto,
  ): Promise<AiProviderView> {
    await assertTier(this.companyRepo, companyId, BYOK_TIERS);
    const row = await this.findRow(companyId);
    const typed = dto.apiKey?.trim();
    const apiKey = this.keyFor(row, dto.provider, typed);
    const model =
      dto.provider === 'gemini'
        ? stripGeminiModelPrefix(dto.model.trim())
        : dto.model.trim();
    const keyCiphertext = typed ? this.encrypt(apiKey) : row!.keyCiphertext;
    const outcome = await createByokProvider(dto.provider, {
      companyId,
      apiKey,
      model,
      keyCiphertext,
    }).check();
    if (outcome !== 'ok') {
      throw new BadRequestException(CHECK_MESSAGES[outcome]);
    }
    await this.settingsRepo.upsert(
      {
        companyId,
        byokEnabled: true,
        provider: dto.provider,
        model,
        keyCiphertext,
        keyLast4: typed ? apiKey.slice(-4) : row!.keyLast4,
        status: 'valid',
        checkedAt: new Date(),
      },
      ['companyId'],
    );
    this.ai.clearCache(companyId);
    return this.get(companyId);
  }

  async toggle(companyId: string, enabled: boolean): Promise<AiProviderView> {
    if (enabled) await assertTier(this.companyRepo, companyId, BYOK_TIERS);
    const row = await this.findRow(companyId);
    if (enabled && !(row?.provider && row.keyCiphertext)) {
      throw new BadRequestException(NO_KEY_MESSAGE);
    }
    if (row) {
      await this.settingsRepo.update(
        { id: row.id, companyId },
        { byokEnabled: enabled },
      );
    }
    this.ai.clearCache(companyId);
    return this.get(companyId);
  }

  // Open on every plan, so a downgraded company can still remove its key.
  async remove(companyId: string): Promise<AiProviderView> {
    await this.settingsRepo.update(
      { companyId },
      {
        byokEnabled: false,
        provider: null,
        model: null,
        keyCiphertext: null,
        keyLast4: null,
        status: null,
        checkedAt: null,
      },
    );
    this.ai.clearCache(companyId);
    return this.get(companyId);
  }

  private findRow(companyId: string): Promise<CompanyAiSettings | null> {
    return this.settingsRepo.findOne({ where: { companyId } });
  }

  // A typed key wins; otherwise the stored key, only for the provider it was saved for.
  private keyFor(
    row: CompanyAiSettings | null,
    provider: ByokProviderName,
    typed: string | undefined,
  ): string {
    const trimmed = typed?.trim();
    if (trimmed) return trimmed;
    const stored =
      row?.provider === provider && row.keyCiphertext
        ? this.encryption.decrypt(row.keyCiphertext, AI_KEY_ENV)
        : null;
    if (!stored) throw new BadRequestException(KEY_REQUIRED_MESSAGE);
    return stored;
  }

  private encrypt(apiKey: string): string {
    try {
      return this.encryption.encrypt(apiKey, AI_KEY_ENV);
    } catch {
      throw new ServiceUnavailableException(ENCRYPTION_MESSAGE);
    }
  }

  private view(row: CompanyAiSettings | null): AiProviderView {
    return {
      enabled: row?.byokEnabled ?? false,
      provider: row?.provider ?? null,
      model: row?.model ?? null,
      keyLast4: row?.keyLast4 ?? null,
      status: row?.status ?? null,
      checkedAt: row?.checkedAt ? row.checkedAt.toISOString() : null,
    };
  }
}
