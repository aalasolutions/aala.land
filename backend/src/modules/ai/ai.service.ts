import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import { EncryptionService } from '../encryption/encryption.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../notifications/entities/notification.entity';
import { SystemEmailService } from '../email/system-email.service';
import { User } from '../users/entities/user.entity';
import { SubscriptionTier } from '../companies/entities/company.entity';
import { Role } from '@shared/enums/roles.enum';
import { errorMessage } from '@shared/utils/error.util';
import { envString } from '@shared/utils/env.util';
import { isValidEncryptionKey } from '@shared/utils/encryption-key.util';
import type { ChatCompletion } from './ai-types';
import {
  AiCallTrace,
  AiKeyFailure,
  AiProvider,
  CallLimits,
  CompletionRequest,
  buildHostedConfig,
  hostedSettingsFromEnv,
} from './ai-provider';
import { createByokProvider, HostedAiProvider } from './providers';
import { CompanyAiSettings } from './entities/company-ai-settings.entity';
import {
  AI_KEY_ENV,
  BYOK_TIERS,
  FAILURE_LOG_OUTCOMES,
  USABLE_KEY_STATUSES,
  failureAlert,
  PROVIDER_NAMES,
  isUsableKeyStatus,
} from './ai.constants';

const ALERT_ROLES = [Role.ADMIN, Role.COMPANY_ADMIN];

type KeyIdentity = Pick<
  AiProvider,
  'companyId' | 'keyCiphertext' | 'model' | 'kind'
>;

// One provider per turn: the company's own key on a paid plan, otherwise the hosted model.
@Injectable()
export class AiService implements OnModuleInit {
  private readonly logger = new Logger(AiService.name);
  private readonly SETTINGS_TTL_MS = 5 * 60 * 1000;
  // Process memory per company row; cleared on every settings write from this module.
  private readonly settingsCache = new Map<
    string,
    { row: CompanyAiSettings | null; cachedAt: number }
  >();

  constructor(
    @InjectRepository(CompanyAiSettings)
    private readonly settingsRepo: Repository<CompanyAiSettings>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly encryption: EncryptionService,
    private readonly notifications: NotificationsService,
    private readonly systemEmail: SystemEmailService,
  ) {}

  onModuleInit(): void {
    if (!isValidEncryptionKey(envString(AI_KEY_ENV))) {
      this.logger.warn(
        `${AI_KEY_ENV} is missing or does not decode to 32 bytes; companies cannot save or use their own AI key`,
      );
    }
  }

  hostedProvider(companyId = ''): AiProvider {
    return new HostedAiProvider(
      companyId,
      buildHostedConfig(hostedSettingsFromEnv()),
    );
  }

  // BYOK on with a key that cannot be used gives an unconfigured provider, never the hosted model.
  async resolve(
    companyId: string,
    tier: SubscriptionTier | null | undefined,
  ): Promise<AiProvider> {
    if (!tier || !BYOK_TIERS.includes(tier)) {
      return this.hostedProvider(companyId);
    }
    const row = await this.getSettings(companyId);
    if (!row?.byokEnabled || !row.provider) {
      return this.hostedProvider(companyId);
    }
    const apiKey =
      isUsableKeyStatus(row.status) && row.model
        ? this.encryption.decrypt(row.keyCiphertext, AI_KEY_ENV)
        : null;
    return createByokProvider(row.provider, {
      companyId,
      apiKey: apiKey ?? '',
      model: row.model ?? '',
      keyCiphertext: row.keyCiphertext,
    });
  }

  // Every model call goes through here so a key fault is recorded and alerted once.
  async complete(
    provider: AiProvider,
    request: CompletionRequest,
    trace: AiCallTrace,
    deadline: number,
    limits?: CallLimits,
  ): Promise<ChatCompletion | null> {
    const raw = await provider.complete(request, trace, deadline, limits);
    if (!provider.byok) return raw;
    if (!raw && trace.failure) await this.markFailed(provider, trace.failure);
    else if (raw) await this.markRecovered(provider);
    return raw;
  }

  async getSettings(companyId: string): Promise<CompanyAiSettings | null> {
    const cached = this.settingsCache.get(companyId);
    if (cached && Date.now() - cached.cachedAt < this.SETTINGS_TTL_MS) {
      return cached.row;
    }
    const row = await this.settingsRepo.findOne({ where: { companyId } });
    this.settingsCache.set(companyId, { row, cachedAt: Date.now() });
    return row;
  }

  clearCache(companyId: string): void {
    this.settingsCache.delete(companyId);
  }

  // Claims the status change only while the failing key and model are still the stored ones and still usable, so one alert goes out per new status.
  async markFailed(
    provider: KeyIdentity,
    failure: AiKeyFailure,
  ): Promise<boolean> {
    if (provider.kind === 'hosted' || !provider.keyCiphertext) return false;
    let claimed: { id: string } | undefined;
    try {
      const [rows]: [{ id: string }[], number] = await this.settingsRepo.query(
        `UPDATE "company_ai_settings"
            SET "status" = $3, "checked_at" = now(), "updated_at" = now()
          WHERE "company_id" = $1 AND "key_ciphertext" = $2 AND "model" = $4
            AND "status" = ANY($5) AND "status" <> $3
         RETURNING "id"`,
        [
          provider.companyId,
          provider.keyCiphertext,
          failure,
          provider.model,
          USABLE_KEY_STATUSES,
        ],
      );
      claimed = rows[0];
    } catch (err) {
      this.logger.error(
        `Failed to record the AI key status for company ${provider.companyId}: ${errorMessage(err)}`,
      );
      return false;
    }
    this.clearCache(provider.companyId);
    if (!claimed) return false;
    this.logger.warn(
      `Company ${provider.companyId} AI key marked ${failure}; ${FAILURE_LOG_OUTCOMES[failure]}`,
    );
    void this.alertAdmins(
      provider.companyId,
      claimed.id,
      failure,
      PROVIDER_NAMES[provider.kind],
    ).catch((err: unknown) =>
      this.logger.error(
        `AI key alert failed for company ${provider.companyId}: ${errorMessage(err)}`,
      ),
    );
    return true;
  }

  // A success after a quota failure puts the key back to valid without an alert; cached rows skip the query.
  async markRecovered(provider: KeyIdentity): Promise<boolean> {
    if (!provider.keyCiphertext) return false;
    let restored: { id: string }[];
    try {
      const row = await this.getSettings(provider.companyId);
      if (row?.status !== 'quota_exhausted') return false;
      [restored] = await this.settingsRepo.query(
        `UPDATE "company_ai_settings"
            SET "status" = 'valid', "checked_at" = now(), "updated_at" = now()
          WHERE "company_id" = $1 AND "status" = 'quota_exhausted'
            AND "key_ciphertext" = $2 AND "model" = $3
         RETURNING "id"`,
        [provider.companyId, provider.keyCiphertext, provider.model],
      );
    } catch (err) {
      this.logger.error(
        `Failed to restore the AI key status for company ${provider.companyId}: ${errorMessage(err)}`,
      );
      return false;
    }
    this.clearCache(provider.companyId);
    if (!restored[0]) return false;
    this.logger.log(
      `Company ${provider.companyId} AI key quota is back; status restored to valid`,
    );
    return true;
  }

  private async alertAdmins(
    companyId: string,
    settingsId: string,
    failure: AiKeyFailure,
    providerName: string,
  ): Promise<void> {
    let admins: Pick<User, 'id' | 'email' | 'name' | 'role'>[];
    try {
      admins = await this.userRepo.find({
        where: {
          companyId,
          role: In(ALERT_ROLES),
          isActive: true,
          deletedAt: IsNull(),
        },
        select: { id: true, email: true, name: true, role: true },
      });
    } catch (err) {
      this.logger.error(
        `Failed to load admins for the AI key alert of company ${companyId}: ${errorMessage(err)}`,
      );
      return;
    }
    await Promise.allSettled(
      admins.map(async (admin) => {
        const canManageKey = admin.role === Role.COMPANY_ADMIN;
        const detail = failureAlert(failure, providerName, canManageKey);
        const [notified, emailed] = await Promise.allSettled([
          this.notifications.create(companyId, {
            userId: admin.id,
            type: NotificationType.AI_KEY_FAILED,
            title: 'Your AI key stopped working',
            message: detail,
            entityType: 'CompanyAiSettings',
            entityId: settingsId,
          }),
          this.systemEmail.sendAiKeyFailed(
            { email: admin.email, name: admin.name },
            detail,
            canManageKey,
          ),
        ]);
        if (notified.status === 'rejected') {
          this.logger.error(
            `AI key notification failed for user ${admin.id}: ${errorMessage(notified.reason)}`,
          );
        }
        if (emailed.status === 'rejected') {
          this.logger.error(
            `AI key email failed for user ${admin.id}: ${errorMessage(emailed.reason)}`,
          );
        }
      }),
    );
  }
}
