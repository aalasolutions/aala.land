import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, DeepPartial, EntityManager, Repository } from 'typeorm';
import { Company } from '../companies/entities/company.entity';
import { Asset } from '../properties/entities/asset.entity';
import { Unit } from '../properties/entities/unit.entity';
import {
  assetsCacheKey,
  companyPlacesCacheKey,
} from '../properties/properties.service';
import { City } from '../locations/entities/city.entity';
import { Locality } from '../locations/entities/locality.entity';
import {
  citiesCacheKey,
  localitiesCacheKey,
} from '../locations/locations.service';
import { RedisService } from '../redis/redis.service';
import { UnitImportRowDto } from '../properties/transfer/unit-import-row.dto';
import {
  UNIT_COLUMNS,
  UNIT_EXPORT_ONLY_HEADERS,
  UNIT_TEMPLATE_EXAMPLE,
} from '../properties/transfer/unit.columns';
import {
  REGION_HEADER,
  resolveUnitRegion,
} from '../properties/transfer/unit-region';
import { AuditService } from '../audit/audit.service';
import { AuditAction } from '../audit/dto/query-audit-logs.dto';
import { JwtUserPayload } from '@shared/interfaces/authenticated-request.interface';
import { getRegionByCode, resolveRegions } from '@shared/constants/regions';
import { withCompanyLock } from '@shared/utils/company-lock.util';
import { normalizePhone, phoneDigitsSql } from '@shared/utils/contact.util';
import {
  isDeadlock,
  isUniqueViolation,
} from '@shared/utils/name-normalization.util';
import { readRows } from '@shared/spreadsheet/spreadsheet-reader';
import {
  chunks,
  FIRST_DATA_ROW,
  IMPORT_CHUNK,
  IMPORT_MAX_ROWS,
  importIgnoredHeaders,
  summarize,
  toCommitResult,
  typeRows,
  unique,
  type ImportPlan,
  type PlannedRow,
  type TypedRow,
} from './import-validation';
import { placeKey, placeName } from './places/place-name';
import {
  NEW_PLACES_LISTED,
  PLACE_LEVELS,
  type GivenAnswer,
  type NewPlaceList,
  type PlaceLevel,
  type PlacePlan,
} from './places/place-plan';
import {
  placePath,
  resolvePlaces,
  type PlaceResolution,
} from './places/place-resolver';
import type { Place } from './places/suggestions';
import { IMPORT_NO_FILE_MESSAGE, sniffImportFile } from './upload.util';
import type {
  CommitNote,
  CommitResult,
  EntityImporter,
} from './entity-importer';

interface ImportContext {
  companyId: string;
  userId: string;
  regions: string[];
}

interface ParsedUpload {
  fileName: string;
  plan?: ImportPlan;
  typed: TypedRow<UnitImportRowDto>[];
}

interface Decided {
  typed: TypedRow<UnitImportRowDto>;
  planned: PlannedRow;
  region?: string;
  asset?: Place;
  ownerId?: string;
  unitId?: string;
}

// Parents whose cached child lists go stale once the transaction commits.
interface CreatedPlaces {
  regionCodes: string[];
  cityIds: string[];
  localityIds: string[];
}

interface OwnerKey {
  kind: 'phone' | 'email';
  value: string;
  text: string;
}

export const OWNER_NOT_FOUND_REASON =
  'Owner not found, unit imported without owner.';
export const SAMPLE_ROW_REASON =
  'This is the sample row. Replace it with your own data.';
export const PLACE_TAKEN_MESSAGE =
  'A city, locality or asset in this file was created by someone else while importing. Nothing was imported; check the file and try again.';
export const ANSWERS_STALE_MESSAGE =
  'The places changed since this file was checked. Nothing was imported; check the file again.';
export const ANSWERS_MISSING_MESSAGE =
  'Some place names still need an answer. Nothing was imported; answer every question and try again.';

@Injectable()
export class UnitsImportService implements EntityImporter {
  constructor(
    @InjectRepository(Company)
    private readonly companyRepository: Repository<Company>,
    private readonly dataSource: DataSource,
    private readonly auditService: AuditService,
    private readonly redis: RedisService,
  ) {}

  async preview(
    file: Express.Multer.File | undefined,
    user: JwtUserPayload,
    companyId: string,
    _regionCode?: string,
    answers?: GivenAnswer[],
  ): Promise<ImportPlan> {
    const context = await this.context(companyId, user);
    const upload = await this.parseUpload(file);
    if (upload.plan) return upload.plan;
    const { decided, resolution } = await this.decide(
      upload.typed,
      context,
      this.dataSource.manager,
      answers,
    );
    return summarize(
      upload.fileName,
      [],
      decided.map((entry) => entry.planned),
      placePlan(decided, resolution),
    );
  }

  // Validation runs again inside the company lock, so a parallel commit of the same file cannot double insert.
  async commit(
    file: Express.Multer.File | undefined,
    user: JwtUserPayload,
    companyId: string,
    _regionCode?: string,
    answers?: GivenAnswer[],
  ): Promise<CommitResult> {
    const context = await this.context(companyId, user);
    const upload = await this.parseUpload(file);
    if (upload.plan) {
      throw new BadRequestException(
        upload.plan.fileErrors[0]?.message ?? 'The file could not be read.',
      );
    }
    const { decided, created } = await this.commitLocked(
      upload.typed,
      context,
      answers,
    );
    await this.forgetPlaces(created);
    const result = toCommitResult(decided.map((entry) => entry.planned));
    if (result.added > 0) {
      await this.redis.forget(companyPlacesCacheKey(companyId));
    }
    result.notes = decided.filter(isNoted).map(toNote);
    await this.auditService.log({
      companyId,
      userId: context.userId,
      action: AuditAction.IMPORT,
      entityType: 'Unit',
      regionCode: auditRegion(decided, context),
      newValue: {
        added: result.added,
        skipped: result.skipped,
        failed: result.failed,
        notes: result.notes.length,
        fileName: upload.fileName,
      },
    });
    return result;
  }

  // The catalogue tables are global, so another company can take a name between the lookup and the insert; that, or a deadlock with its commit, aborts the whole commit.
  private async commitLocked(
    typed: TypedRow<UnitImportRowDto>[],
    context: ImportContext,
    answers: GivenAnswer[] | undefined,
  ): Promise<{ decided: Decided[]; created: CreatedPlaces }> {
    try {
      return await withCompanyLock(
        this.dataSource,
        context.companyId,
        async (manager) => {
          const { decided, resolution } = await this.decide(
            typed,
            context,
            manager,
            answers,
          );
          assertAnswered(resolution);
          const created = await this.createMissingPlaces(
            decided,
            context.companyId,
            manager,
          );
          await this.insert(decided, context, manager);
          return { decided, created };
        },
      );
    } catch (error) {
      if (isUniqueViolation(error) || isDeadlock(error)) {
        throw new ConflictException(PLACE_TAKEN_MESSAGE);
      }
      throw error;
    }
  }

  private async forgetPlaces(created: CreatedPlaces): Promise<void> {
    for (const regionCode of created.regionCodes) {
      await this.redis.forget(citiesCacheKey(regionCode));
    }
    for (const cityId of created.cityIds) {
      await this.redis.forget(localitiesCacheKey(cityId));
    }
    for (const localityId of created.localityIds) {
      await this.redis.forget(assetsCacheKey(localityId));
    }
  }

  private async context(
    companyId: string,
    user: JwtUserPayload,
  ): Promise<ImportContext> {
    const company = await this.companyRepository.findOne({
      where: { id: companyId },
      select: ['id', 'activeRegions'],
    });
    return {
      companyId,
      userId: user.userId,
      regions: company?.activeRegions ?? [],
    };
  }

  private async parseUpload(
    file: Express.Multer.File | undefined,
  ): Promise<ParsedUpload> {
    if (!file) throw new BadRequestException(IMPORT_NO_FILE_MESSAGE);
    const fileName = file.originalname;
    const mime = await sniffImportFile(file);
    const read = await readRows(file.path, mime, UNIT_COLUMNS, {
      maxRows: IMPORT_MAX_ROWS,
      ignoreHeaders: importIgnoredHeaders(UNIT_EXPORT_ONLY_HEADERS),
    });
    if (read.errors.length) {
      return {
        fileName,
        typed: [],
        plan: summarize(fileName, read.errors, []),
      };
    }
    const typed = await typeRows(read.rows, UNIT_COLUMNS, UnitImportRowDto);
    return { fileName, typed };
  }

  // Per row, the first problem wins: cell error, sample row, region, blank place name, in-file duplicate, database duplicate; the owner lookup only adds a note.
  private async decide(
    typed: TypedRow<UnitImportRowDto>[],
    context: ImportContext,
    manager: EntityManager,
    answers: GivenAnswer[] | undefined,
  ): Promise<{ decided: Decided[]; resolution: PlaceResolution }> {
    const { decided, candidates } = classifyRows(typed, context.regions);
    const resolution = await resolvePlaces(
      manager,
      candidates.map(({ region, typed: { dto } }) => ({
        region: region!,
        city: dto.city,
        locality: dto.locality,
        asset: dto.asset,
      })),
      answers,
    );
    candidates.forEach((entry, index) => {
      entry.asset = resolution.assets[index];
    });
    skipFileDuplicates(candidates);
    await this.markExisting(
      candidates.filter(isOpen),
      context.companyId,
      manager,
    );
    await this.resolveOwners(
      candidates.filter(isOpen),
      context.companyId,
      manager,
    );
    return { decided, resolution };
  }

  // Duplicate key is asset plus unit number; archived units count, so an import never shadows one.
  private async markExisting(
    candidates: Decided[],
    companyId: string,
    manager: EntityManager,
  ): Promise<void> {
    const housed = candidates.filter((entry) => entry.asset?.id);
    const assets = unique(housed.map((entry) => entry.asset!.id!));
    const numbers = unique(housed.map((entry) => unitKey(entry.typed.dto)));
    const existing = new Set<string>();
    for (const batch of chunks(numbers)) {
      const rows: { asset_id: string; key: string }[] = await manager.query(
        `SELECT "asset_id", LOWER(BTRIM("unit_number")) AS key
           FROM "units"
          WHERE "company_id" = $1
            AND "asset_id" = ANY($2::uuid[])
            AND LOWER(BTRIM("unit_number")) = ANY($3::text[])`,
        [companyId, assets, batch],
      );
      for (const row of rows) existing.add(`${row.asset_id}|${row.key}`);
    }
    for (const entry of housed) {
      if (existing.has(`${entry.asset!.id}|${unitKey(entry.typed.dto)}`)) {
        skip(entry, `Already exists in ${entry.asset!.name}`);
      }
    }
  }

  // Two batched lookups mirror ContactsService.findDuplicate: last nine phone digits, else lowercased email; a name alone is a miss.
  private async resolveOwners(
    candidates: Decided[],
    companyId: string,
    manager: EntityManager,
  ): Promise<void> {
    const keyed = candidates
      .map((entry) => ({ entry, key: ownerKey(entry.typed.dto) }))
      .filter((pair): pair is { entry: Decided; key: OwnerKey } => !!pair.key);
    const found = new Map<string, string>();
    const phones = unique(
      keyed.filter((p) => p.key.kind === 'phone').map((p) => p.key.value),
    );
    const emails = unique(
      keyed.filter((p) => p.key.kind === 'email').map((p) => p.key.value),
    );
    for (const batch of chunks(phones)) {
      const rows: { id: string; digits: string }[] = await manager.query(
        `SELECT "id", ${phoneDigitsSql('"phone"')} AS digits
           FROM "contacts"
          WHERE "company_id" = $1
            AND "phone" IS NOT NULL
            AND ${phoneDigitsSql('"phone"')} = ANY($2::text[])
          ORDER BY "created_at" ASC`,
        [companyId, batch],
      );
      for (const row of rows) {
        const key = `phone:${row.digits}`;
        if (!found.has(key)) found.set(key, row.id);
      }
    }
    for (const batch of chunks(emails)) {
      const rows: { id: string; email: string }[] = await manager.query(
        `SELECT "id", LOWER("email") AS email
           FROM "contacts"
          WHERE "company_id" = $1
            AND "email" IS NOT NULL
            AND LOWER("email") = ANY($2::text[])
          ORDER BY "created_at" ASC`,
        [companyId, batch],
      );
      for (const row of rows) {
        const key = `email:${row.email}`;
        if (!found.has(key)) found.set(key, row.id);
      }
    }
    for (const entry of candidates) {
      const key = ownerKey(entry.typed.dto);
      const ownerId = key ? found.get(key.text) : undefined;
      if (ownerId) {
        entry.ownerId = ownerId;
      } else if (key || hasOwnerCells(entry.typed.dto)) {
        entry.planned = {
          ...entry.planned,
          reason: OWNER_NOT_FOUND_REASON,
          values: entry.typed.raw,
        };
      }
    }
  }

  // Places resolved without an id are inserted once each on the same transaction, parents first.
  private async createMissingPlaces(
    rows: Decided[],
    companyId: string,
    manager: EntityManager,
  ): Promise<CreatedPlaces> {
    const assets = unique(rows.filter(isOpen).map((entry) => entry.asset!));
    const localities = unique(assets.map((asset) => asset.parent!));
    const cities = unique(localities.map((locality) => locality.parent!));
    const common = (place: Place) => ({
      name: place.name,
      createdByCompanyId: companyId,
    });
    const newCities = await createPlaces<City>(
      cities,
      manager.getRepository(City),
      (city) => ({
        ...common(city),
        regionCode: city.parent!.id!,
        country: getRegionByCode(city.parent!.id!)!.country,
      }),
    );
    const newLocalities = await createPlaces<Locality>(
      localities,
      manager.getRepository(Locality),
      (locality) => ({ ...common(locality), cityId: locality.parent!.id! }),
    );
    const newAssets = await createPlaces<Asset>(
      assets,
      manager.getRepository(Asset),
      (asset) => ({ ...common(asset), localityId: asset.parent!.id! }),
    );
    return {
      regionCodes: parentIds(newCities),
      cityIds: parentIds(newLocalities),
      localityIds: parentIds(newAssets),
    };
  }

  protected async insert(
    rows: Decided[],
    context: ImportContext,
    manager: EntityManager,
  ): Promise<Unit[]> {
    const repository = manager.getRepository(Unit);
    const adding = rows.filter(isOpen);
    const entities = adding.map((entry) => {
      const dto = entry.typed.dto;
      return repository.create({
        companyId: context.companyId,
        assetId: entry.asset!.id!,
        ownerId: entry.ownerId ?? null,
        unitNumber: dto.unitNumber,
        subType: dto.subType,
        status: dto.status,
        propertyType: dto.propertyType ?? null,
        price: dto.price ?? null,
        sqFt: dto.sqFt ?? null,
        bedrooms: dto.bedrooms ?? null,
        bathrooms: dto.bathrooms ?? null,
        floor: dto.floor ?? null,
        amenities: dto.amenities ?? [],
        description: dto.description ?? null,
      });
    });
    if (!entities.length) return [];
    const saved = await repository.save(entities, { chunk: IMPORT_CHUNK });
    saved.forEach((unit, index) => {
      adding[index].unitId = unit.id;
    });
    return saved;
  }
}

function isNoted(entry: Decided): boolean {
  return isOpen(entry) && Boolean(entry.planned.reason) && !!entry.unitId;
}

// The unit page route is locality, then unit.
function toNote(entry: Decided): CommitNote {
  return {
    id: entry.unitId!,
    row: entry.planned.row,
    values: entry.typed.raw,
    reason: entry.planned.reason!,
    parentIds: [entry.asset!.parent!.id!],
  };
}

// Sorted, so parallel commits insert shared places in the same order.
async function createPlaces<T extends { id: string }>(
  places: Place[],
  repository: Repository<T>,
  toEntity: (place: Place) => DeepPartial<T>,
): Promise<Place[]> {
  const missing = places
    .filter((place) => !place.id)
    .map((place) => ({ place, order: `${place.parent!.id}|${place.key}` }))
    .sort((a, b) => (a.order < b.order ? -1 : 1))
    .map(({ place }) => place);
  const saved = await repository.save(
    missing.map((place) => repository.create(toEntity(place))),
  );
  saved.forEach((entity, index) => {
    missing[index].id = entity.id;
  });
  return missing;
}

function parentIds(places: Place[]): string[] {
  return unique(places.map((place) => place.parent!.id!));
}

function assertAnswered({ questions, staleAnswers }: PlaceResolution): void {
  if (staleAnswers) throw new BadRequestException(ANSWERS_STALE_MESSAGE);
  if (questions.some(({ answer }) => !answer)) {
    throw new BadRequestException(ANSWERS_MISSING_MESSAGE);
  }
}

// A waiting row may still turn out a duplicate, so its places are not counted as new yet.
function placePlan(decided: Decided[], resolution: PlaceResolution): PlacePlan {
  const adding = decided.filter(isOpen).map((entry) => entry.asset!);
  const ready = adding.filter((asset) => !asset.waiting);
  const assets = unique(ready);
  const localities = unique(assets.map((asset) => asset.parent!));
  const cities = unique(localities.map((locality) => locality.parent!));
  return {
    questions: resolution.questions,
    waitingRows: adding.length - ready.length,
    newPlaces: {
      cities: newPlaceList(cities),
      localities: newPlaceList(localities),
      assets: newPlaceList(assets),
    },
  };
}

function newPlaceList(places: Place[]): NewPlaceList {
  const missing = places
    .filter((place) => !place.id)
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    total: missing.length,
    places: missing.slice(0, NEW_PLACES_LISTED).map((place) => ({
      name: place.name,
      parent: placePath(place.parent!),
    })),
  };
}

// Cell errors and regions need no database; the survivors come back as candidates.
function classifyRows(
  typed: TypedRow<UnitImportRowDto>[],
  regions: string[],
): { decided: Decided[]; candidates: Decided[] } {
  const active = resolveRegions(regions);
  const decided: Decided[] = [];
  const candidates: Decided[] = [];
  for (const row of typed) {
    const entry: Decided = {
      typed: row,
      planned: { row: row.index + FIRST_DATA_ROW, status: 'add' },
    };
    decided.push(entry);
    if (row.problem) {
      fail(entry, row.problem.column, row.problem.reason);
      continue;
    }
    if (isSampleRow(row.dto)) {
      fail(entry, undefined, SAMPLE_ROW_REASON);
      continue;
    }
    const region = resolveUnitRegion(row.dto, active);
    if ('reason' in region) {
      fail(entry, REGION_HEADER, region.reason);
      continue;
    }
    const blank = PLACE_LEVELS.find((level) => !placeName(row.dto[level]));
    if (blank) {
      fail(entry, placeHeader(blank), 'This cell is required.');
      continue;
    }
    entry.region = region.code;
    candidates.push(entry);
  }
  return { decided, candidates };
}

// Runs on resolved places, so two spellings of one asset are one asset here.
function skipFileDuplicates(candidates: Decided[]): void {
  const seen = new Map<string, number>();
  for (const entry of candidates) {
    const key = `${entry.asset!.identity}|${unitKey(entry.typed.dto)}`;
    const first = seen.get(key);
    if (first === undefined) seen.set(key, entry.planned.row);
    else skip(entry, `Duplicate of row ${first}`);
  }
}

// The place names decide, so a sample row with only its other cells changed still counts.
function isSampleRow(dto: UnitImportRowDto): boolean {
  return PLACE_LEVELS.every(
    (level) => placeKey(dto[level]) === placeKey(UNIT_TEMPLATE_EXAMPLE[level]),
  );
}

function placeHeader(level: PlaceLevel): string {
  return UNIT_COLUMNS.find((column) => column.key === level)!.header;
}

function hasOwnerCells(dto: UnitImportRowDto): boolean {
  return Boolean(
    dto.ownerFirstName || dto.ownerLastName || dto.ownerPhone || dto.ownerEmail,
  );
}

function ownerKey(dto: UnitImportRowDto): OwnerKey | null {
  const digits = normalizePhone(dto.ownerPhone);
  if (digits) return { kind: 'phone', value: digits, text: `phone:${digits}` };
  const email = dto.ownerEmail?.trim().toLowerCase();
  if (email) return { kind: 'email', value: email, text: `email:${email}` };
  return null;
}

function unitKey(dto: UnitImportRowDto): string {
  return dto.unitNumber.trim().toLowerCase();
}

// The one region the added rows went to, else the company's only region, else none.
function auditRegion(
  decided: Decided[],
  context: ImportContext,
): string | null {
  const added = unique(decided.filter(isOpen).map((entry) => entry.region!));
  const regions = added.length ? added : context.regions;
  return regions.length === 1 ? regions[0] : null;
}

function isOpen(entry: Decided): boolean {
  return entry.planned.status === 'add';
}

function fail(entry: Decided, column: string | undefined, reason: string) {
  entry.planned = {
    ...entry.planned,
    status: 'error',
    column,
    reason,
    values: entry.typed.raw,
  };
}

function skip(entry: Decided, reason: string) {
  entry.planned = {
    ...entry.planned,
    status: 'skip',
    reason,
    values: entry.typed.raw,
  };
}
