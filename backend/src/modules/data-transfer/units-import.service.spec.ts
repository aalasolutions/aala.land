import { BadRequestException, ConflictException } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileTypeFromFile } from 'file-type';
import { DataTransferService } from './data-transfer.service';
import type { GivenAnswer } from './places/place-plan';
import {
  ANSWERS_MISSING_MESSAGE,
  ANSWERS_STALE_MESSAGE,
  OWNER_NOT_FOUND_REASON,
  PLACE_TAKEN_MESSAGE,
  SAMPLE_ROW_REASON,
  UnitsImportService,
} from './units-import.service';
import { Asset } from '../properties/entities/asset.entity';
import { City } from '../locations/entities/city.entity';
import { Locality } from '../locations/entities/locality.entity';
import { Unit } from '../properties/entities/unit.entity';
import {
  UNIT_COLUMNS,
  UNIT_TEMPLATE_EXAMPLE,
} from '../properties/transfer/unit.columns';

const HEADERS = UNIT_COLUMNS.map((column) => column.header).join(',');

const USER = {
  userId: 'user-uuid-1',
  email: 'admin@example.com',
  companyId: 'company-uuid-1',
  role: 'company_admin',
  regionCodes: ['makkah'],
};

const CITY = '11111111-1111-4111-8111-111111111111';
const LOCALITY = '22222222-2222-4222-8222-222222222222';
const ASSET = '33333333-3333-4333-8333-333333333333';
const OWNER = '44444444-4444-4444-8444-444444444444';

interface Cells {
  country?: string;
  region?: string;
  city?: string;
  locality?: string;
  asset?: string;
  unitNumber?: string;
  subType?: string;
  status?: string;
  propertyType?: string;
  price?: string;
  sqFt?: string;
  bedrooms?: string;
  bathrooms?: string;
  floor?: string;
  amenities?: string;
  description?: string;
  ownerFirstName?: string;
  ownerLastName?: string;
  ownerPhone?: string;
  ownerEmail?: string;
}

// One CSV line in template column order; blanks stay blank.
function row(cells: Cells): string {
  const values: Cells = {
    country: 'SA',
    region: 'Makkah',
    city: 'Riyadh',
    locality: 'Al Olaya',
    asset: 'Olaya Towers',
    unitNumber: '1204',
    subType: 'APARTMENT',
    ...cells,
  };
  return UNIT_COLUMNS.map((column) => {
    const value = values[column.key as keyof Cells] ?? '';
    return /[",;]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
  }).join(',');
}

describe('UnitsImportService', () => {
  let dir: string;
  let service: UnitsImportService;
  let regions: string[];
  let cities: { id: string; parent: string; name: string }[];
  let localities: { id: string; parent: string; name: string }[];
  let assets: { id: string; parent: string; name: string }[];
  let units: { asset_id: string; key: string }[];
  let phones: { id: string; digits: string }[];
  let emails: { id: string; email: string }[];
  const query = jest.fn();
  const save = jest.fn();
  const saveCities = jest.fn();
  const saveLocalities = jest.fn();
  const saveAssets = jest.fn();
  const log = jest.fn();
  const forget = jest.fn();

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'units-import-'));
  });

  beforeEach(() => {
    regions = ['makkah'];
    cities = [{ id: CITY, parent: 'makkah', name: 'Riyadh' }];
    localities = [{ id: LOCALITY, parent: CITY, name: 'Al Olaya' }];
    assets = [{ id: ASSET, parent: LOCALITY, name: 'Olaya Towers' }];
    units = [];
    phones = [];
    emails = [];
    query.mockReset();
    const saved = (places: typeof cities) =>
      Promise.resolve(
        places.map((place) => ({
          ...place,
          normalized: place.name.toLowerCase(),
        })),
      );
    query.mockImplementation((sql: string, parameters: string[][]) => {
      if (sql.includes('pg_advisory_xact_lock')) return Promise.resolve([]);
      if (sql.includes('unnest')) {
        return Promise.resolve(
          parameters[0].map((name) => ({ normalized: name.toLowerCase() })),
        );
      }
      if (sql.includes('FROM "cities"')) return saved(cities);
      if (sql.includes('FROM "localities"')) return saved(localities);
      if (sql.includes('FROM "assets"')) return saved(assets);
      if (sql.includes('FROM "units"')) return Promise.resolve(units);
      if (sql.includes('"phone"')) return Promise.resolve(phones);
      if (sql.includes('"email"')) return Promise.resolve(emails);
      return Promise.resolve([]);
    });
    save.mockReset();
    save.mockImplementation((entities: Record<string, unknown>[]) =>
      Promise.resolve(
        entities.map((entity, index) => ({
          ...entity,
          id: `unit-${index + 1}`,
        })),
      ),
    );
    saveCities.mockReset();
    saveCities.mockImplementation((entities: { regionCode: string }[]) =>
      Promise.resolve(
        entities.map((entity) => ({
          ...entity,
          id: `new-city:${entity.regionCode}`,
        })),
      ),
    );
    saveLocalities.mockReset();
    saveLocalities.mockImplementation((entities: { name: string }[]) =>
      Promise.resolve(
        entities.map((entity) => ({
          ...entity,
          id: `new-locality:${entity.name}`,
        })),
      ),
    );
    saveAssets.mockReset();
    saveAssets.mockImplementation((entities: { name: string }[]) =>
      Promise.resolve(
        entities.map((entity) => ({
          ...entity,
          id: `new-asset:${entity.name}`,
        })),
      ),
    );
    log.mockReset();
    forget.mockReset();
    (fileTypeFromFile as jest.Mock).mockResolvedValue(undefined);
    const companyRepository = {
      findOne: jest
        .fn()
        .mockImplementation(() =>
          Promise.resolve({ id: 'company-uuid-1', activeRegions: regions }),
        ),
    };
    const repositories = new Map<unknown, jest.Mock>([
      [Unit, save],
      [City, saveCities],
      [Locality, saveLocalities],
      [Asset, saveAssets],
    ]);
    const manager = {
      query,
      getRepository: (entity: unknown) => ({
        create: (plain: unknown) => plain,
        save: repositories.get(entity),
      }),
    };
    const dataSource = {
      manager,
      transaction: (work: (m: typeof manager) => Promise<unknown>) =>
        work(manager),
    };
    service = new UnitsImportService(
      companyRepository as never,
      dataSource as never,
      { log } as never,
      { forget } as never,
    );
  });

  async function upload(name: string, lines: string[], headers = HEADERS) {
    const path = join(dir, `${Date.now()}-${Math.random()}-${name}`);
    await writeFile(path, [headers, ...lines].join('\r\n'), 'utf8');
    return {
      path,
      originalname: name,
      mimetype: 'text/csv',
    } as Express.Multer.File;
  }

  function preview(file: Express.Multer.File, answers?: GivenAnswer[]) {
    return service.preview(file, USER, 'company-uuid-1', undefined, answers);
  }

  function commit(file: Express.Multer.File, answers?: GivenAnswer[]) {
    return service.commit(file, USER, 'company-uuid-1', undefined, answers);
  }

  describe('cells', () => {
    it('adds a full row, reading enums in any case and numbers as numbers', async () => {
      const plan = await preview(
        await upload('ok.csv', [
          row({
            subType: 'apartment',
            status: 'Rented',
            propertyType: 'for sale',
            price: '85,000',
            sqFt: '1450.5',
            bedrooms: '2',
            bathrooms: '2.5',
            floor: '12',
            amenities: 'gym; Covered_Parking;',
            description: 'Corner unit',
          }),
        ]),
      );
      expect(plan).toMatchObject({ willAdd: 1, willSkip: 0, failed: 0 });
      expect(plan.rows).toEqual([{ row: 2, status: 'add' }]);
    });

    it('names the required column when a cell is blank', async () => {
      const plan = await preview(
        await upload('required.csv', [
          row({ subType: '' }),
          row({ unitNumber: '' }),
          row({ locality: '' }),
          row({ country: '' }),
          row({ region: '' }),
        ]),
      );
      expect(plan.failed).toBe(5);
      expect(plan.rows.map((r) => [r.column, r.reason])).toEqual([
        ['Sub Type', 'This cell is required.'],
        ['Unit Number', 'This cell is required.'],
        ['Locality', 'This cell is required.'],
        ['Country', 'This cell is required.'],
        ['Region', 'This cell is required.'],
      ]);
    });

    it('turns bad enums, numbers, amenities and limits into row errors with plain words', async () => {
      const plan = await preview(
        await upload('cells.csv', [
          row({ subType: 'FLAT' }),
          row({ status: 'open' }),
          row({ propertyType: 'LEASE' }),
          row({ price: 'cheap' }),
          row({ bedrooms: '2.5' }),
          row({ bathrooms: '2.3' }),
          row({ bathrooms: '100' }),
          row({ amenities: 'gym;helipad' }),
          row({ floor: 'x'.repeat(21) }),
          row({ ownerEmail: 'not-an-email' }),
        ]),
      );
      expect(plan.failed).toBe(10);
      expect(plan.rows.map((r) => [r.column, r.reason])).toEqual([
        [
          'Sub Type',
          'Use one of: APARTMENT, VILLA, TOWNHOUSE, PENTHOUSE, OFFICE_SPACE, RETAIL_STORE, WAREHOUSE, LAND_PLOT.',
        ],
        ['Status', 'Use one of: available, rented, sold, maintenance.'],
        ['Listing Type', 'Use one of: RENTAL, FOR_SALE.'],
        ['Price', 'Enter a number.'],
        ['Bedrooms', 'Enter a whole number.'],
        ['Bathrooms', 'Use a whole or half number, such as 2 or 2.5.'],
        ['Bathrooms', 'Enter 99 or less.'],
        ['Amenities', 'Unknown amenity "helipad".'],
        ['Floor', 'Use at most 20 characters.'],
        ['Owner Email', 'Enter a valid email address.'],
      ]);
      expect(plan.rows[0].values).toMatchObject({ subType: 'FLAT' });
    });

    it.each([['Makkah'], ['MAKKAH'], ['makkah']])(
      'accepts a lower case country code with the region "%s"',
      async (region) => {
        const plan = await preview(
          await upload('lower.csv', [row({ country: ' sa ', region })]),
        );
        expect(plan.rows).toEqual([{ row: 2, status: 'add' }]);
      },
    );

    it('refuses anything but a supported 2-letter code in Country', async () => {
      const plan = await preview(
        await upload('country.csv', [
          row({ country: 'UAE' }),
          row({ country: 'KSA' }),
          row({ country: 'USA' }),
          row({ country: 'Saudi Arabia' }),
          row({ country: 'ZZ' }),
        ]),
      );
      const code = ['Country', 'Use a 2-letter country code.'];
      expect(plan.rows.map((r) => [r.column, r.reason])).toEqual([
        code,
        code,
        code,
        code,
        ['Country', 'This country code is not supported.'],
      ]);
      expect(plan.rows[0].values).toMatchObject({ country: 'UAE' });
    });

    it('refuses a file without the Country and Region columns, even for one region', async () => {
      const plan = await preview(
        await upload(
          'old.csv',
          ['Riyadh,Al Olaya,Olaya Towers,1204,APARTMENT'],
          'City,Locality,Asset,Unit Number,Sub Type',
        ),
      );
      expect(plan.rows).toEqual([]);
      expect(plan.fileErrors).toEqual([
        {
          code: 'MISSING_HEADER',
          header: 'Country',
          message: 'Required column "Country" is missing.',
        },
        {
          code: 'MISSING_HEADER',
          header: 'Region',
          message: 'Required column "Region" is missing.',
        },
      ]);
    });

    it('refuses every row of a company without regions', async () => {
      regions = [];
      const plan = await preview(await upload('no-regions.csv', [row({})]));
      expect(plan.rows.map((r) => [r.column, r.reason])).toEqual([
        ['Region', 'This region is not active for your company.'],
      ]);
    });

    it('reports an unknown header as a file error and ignores Created At', async () => {
      const bad = await preview(
        await upload('bad-header.csv', ['Riyadh,x'], 'City,Tower'),
      );
      expect(bad.rows).toEqual([]);
      expect(bad.fileErrors[0]).toMatchObject({
        code: 'UNKNOWN_HEADER',
        header: 'Tower',
      });
      const exported = await preview(
        await upload(
          'exported.csv',
          [
            'SA,Makkah,Riyadh,Al Olaya,Olaya Towers,1204,APARTMENT,2026-01-01 10:00',
          ],
          'Country,Region,City,Locality,Asset,Unit Number,Sub Type,Created At',
        ),
      );
      expect(exported.fileErrors).toEqual([]);
      expect(exported.rows[0]).toMatchObject({ row: 2, status: 'add' });
    });

    it('refuses the sample row, whatever its case, spacing and other cells', async () => {
      const sample = { ...UNIT_TEMPLATE_EXAMPLE, country: 'SA' };
      const lines = [
        row({ ...sample, region: 'Makkah' }),
        row({
          city: ' EXAMPLE  city ',
          locality: 'example\u00a0Locality',
          asset: 'Example\u200b Building',
          unitNumber: '7',
        }),
        row({ ...sample, region: 'Dubai', country: 'AE' }),
        row({ ...sample, region: 'Makkah', asset: 'Own Building' }),
      ];
      const plan = await preview(await upload('sample.csv', lines));
      expect(plan).toMatchObject({ willAdd: 1, failed: 3 });
      expect(plan.newPlaces.assets.places).toEqual([
        expect.objectContaining({ name: 'Own Building' }),
      ]);
      const result = await commit(await upload('sample.csv', lines));
      expect(result.added).toBe(1);
      expect(result.failedRows.map((r) => [r.row, r.column, r.reason])).toEqual(
        [
          [2, undefined, SAMPLE_ROW_REASON],
          [3, undefined, SAMPLE_ROW_REASON],
          [4, undefined, SAMPLE_ROW_REASON],
        ],
      );
      expect(result.failedRows[0].values).toMatchObject({
        city: 'Example City',
        asset: 'Example Building',
      });
    });

    it('treats an owner with a name but no phone or email as not found, never as an error', async () => {
      const plan = await preview(
        await upload('owner-name-only.csv', [row({ ownerFirstName: 'Sara' })]),
      );
      expect(plan).toMatchObject({ willAdd: 1, willSkip: 0, failed: 0 });
      expect(plan.rows[0]).toMatchObject({
        status: 'add',
        reason: OWNER_NOT_FOUND_REASON,
      });
      expect(plan.rows[0].column).toBeUndefined();
    });
  });

  describe('duplicates and places', () => {
    it('skips an in-file duplicate of asset plus unit number, any case, first occurrence wins', async () => {
      const plan = await preview(
        await upload('dup.csv', [
          row({ unitNumber: '1204' }),
          row({ asset: 'olaya  towers', unitNumber: ' 1204 ' }),
          row({ asset: 'Other Tower', unitNumber: '1204' }),
        ]),
      );
      expect(plan).toMatchObject({ willAdd: 2, willSkip: 1 });
      expect(plan.rows[1]).toMatchObject({
        row: 3,
        status: 'skip',
        reason: 'Duplicate of row 2',
      });
    });

    it('round-trips an unchanged export: every row skips, whatever its owner cells hold', async () => {
      units = [
        { asset_id: ASSET, key: '1204' },
        { asset_id: ASSET, key: '1205' },
        { asset_id: ASSET, key: '1206' },
      ];
      const plan = await preview(
        await upload('export.csv', [
          row({ unitNumber: '1204', ownerFirstName: 'Sara' }),
          row({ unitNumber: '1205', ownerLastName: 'Al Mansoori' }),
          row({ unitNumber: '1206' }),
        ]),
      );
      expect(plan).toMatchObject({ willAdd: 0, willSkip: 3, failed: 0 });
      expect(plan.rows.map((planned) => planned.status)).toEqual([
        'skip',
        'skip',
        'skip',
      ]);
      expect(
        query.mock.calls.some(([sql]) =>
          (sql as string).includes('FROM "contacts"'),
        ),
      ).toBe(false);
    });

    it('skips a unit that already exists on the asset and names the asset', async () => {
      units = [{ asset_id: ASSET, key: '1204' }];
      const plan = await preview(
        await upload('db-dup.csv', [
          row({ unitNumber: '1204' }),
          row({ unitNumber: '1205' }),
        ]),
      );
      expect(plan).toMatchObject({ willAdd: 1, willSkip: 1 });
      expect(plan.rows[0]).toMatchObject({
        status: 'skip',
        reason: 'Already exists in Olaya Towers',
      });
      const unitsCall = query.mock.calls.find(([sql]) =>
        (sql as string).includes('FROM "units"'),
      );
      expect(unitsCall?.[1]).toEqual([
        'company-uuid-1',
        [ASSET],
        ['1204', '1205'],
      ]);
    });

    it('keeps the same place names in two regions apart', async () => {
      regions = ['punjab', 'punjab-in'];
      cities = [];
      const plan = await preview(
        await upload('two-regions.csv', [
          row({ country: 'PK', region: 'Punjab', city: 'Lahore' }),
          row({ country: 'IN', region: 'Punjab', city: 'Lahore' }),
          row({ country: 'in', region: 'punjab-in', city: 'LAHORE' }),
        ]),
      );
      expect(plan).toMatchObject({ willAdd: 2, willSkip: 1, failed: 0 });
      expect(plan.rows[2]).toMatchObject({
        status: 'skip',
        reason: 'Duplicate of row 3',
      });
    });

    it('reads a region name and its code as the same duplicate key', async () => {
      const plan = await preview(
        await upload('region-code.csv', [
          row({}),
          row({ region: 'MAKKAH' }),
          row({ country: 'sa', region: 'makkah' }),
        ]),
      );
      expect(plan).toMatchObject({ willAdd: 1, willSkip: 2, failed: 0 });
      expect(plan.rows[2].reason).toBe('Duplicate of row 2');
    });

    it('never lets a row with a region error claim the duplicate key', async () => {
      regions = ['makkah', 'punjab'];
      const plan = await preview(
        await upload('region-error.csv', [
          row({ region: 'Punjab' }),
          row({}),
          row({ country: 'AE', region: 'Dubai' }),
        ]),
      );
      expect(plan.rows.map((r) => [r.status, r.column, r.reason])).toEqual([
        [
          'error',
          'Region',
          'Region not found in this country. Check both cells.',
        ],
        ['add', undefined, undefined],
        ['error', 'Region', 'This region is not active for your company.'],
      ]);
      expect(plan.rows[2].values).toMatchObject({ region: 'Dubai' });
    });

    it('looks a city up in the region of its own row', async () => {
      regions = ['makkah', 'riyadh'];
      cities = [{ id: CITY, parent: 'riyadh', name: 'Riyadh' }];
      units = [{ asset_id: ASSET, key: '1204' }];
      const plan = await preview(
        await upload('city-region.csv', [
          row({ region: 'Riyadh' }),
          row({ region: 'Makkah' }),
        ]),
      );
      expect(plan.rows.map((r) => r.status)).toEqual(['skip', 'add']);
      const citiesCall = query.mock.calls.find(([sql]) =>
        (sql as string).includes('FROM "cities"'),
      );
      expect(citiesCall?.[0]).toContain('"region_code" = ANY($1::varchar[])');
      expect(citiesCall?.[1]).toEqual([['riyadh', 'makkah']]);
    });

    it('plans a city that is not on file as an add and creates nothing', async () => {
      const plan = await preview(
        await upload('new-city.csv', [row({ city: 'Jeddah' })]),
      );
      expect(plan).toMatchObject({ willAdd: 1, willSkip: 0, failed: 0 });
      expect(saveCities).not.toHaveBeenCalled();
      expect(saveLocalities).not.toHaveBeenCalled();
      expect(forget).not.toHaveBeenCalled();
    });

    it('plans a new locality and a new asset as adds without a database duplicate check', async () => {
      const plan = await preview(
        await upload('new-places.csv', [
          row({ locality: 'Al Malqa', asset: 'Malqa Residence' }),
          row({ asset: 'New Tower' }),
        ]),
      );
      expect(plan).toMatchObject({ willAdd: 2, willSkip: 0, failed: 0 });
      expect(
        query.mock.calls.some(([sql]) =>
          (sql as string).includes('FROM "units"'),
        ),
      ).toBe(false);
    });
  });

  describe('look-alike places', () => {
    const lines = () => [
      row({ unitNumber: '1' }),
      row({ asset: 'Olaya Tower', unitNumber: '1' }),
      row({ asset: 'Olaya Tower', unitNumber: '2' }),
      row({ city: 'Jeddah', unitNumber: '3' }),
    ];

    it('lists questions, waiting rows and new places without changing the row status', async () => {
      const plan = await preview(await upload('ask.csv', lines()));
      expect(plan).toMatchObject({ willAdd: 4, waitingRows: 2 });
      expect(plan.questions).toEqual([
        {
          id: expect.stringMatching(/^[0-9a-f]{32}$/),
          level: 'asset',
          name: 'Olaya Tower',
          parent: 'Al Olaya, Riyadh, Makkah, SA',
          rows: 2,
          suggestions: [
            { id: `saved:${ASSET}`, kind: 'saved', name: 'Olaya Towers' },
          ],
          answer: null,
        },
      ]);
      expect(plan.newPlaces).toEqual({
        cities: {
          total: 1,
          places: [{ name: 'Jeddah', parent: 'Makkah, SA' }],
        },
        localities: {
          total: 1,
          places: [{ name: 'Al Olaya', parent: 'Jeddah, Makkah, SA' }],
        },
        assets: {
          total: 1,
          places: [
            { name: 'Olaya Towers', parent: 'Al Olaya, Jeddah, Makkah, SA' },
          ],
        },
      });
    });

    it('finds in-file and saved duplicates on the place an answer points to', async () => {
      units = [{ asset_id: ASSET, key: '2' }];
      const [question] = (await preview(await upload('a.csv', lines())))
        .questions;
      const plan = await preview(await upload('b.csv', lines()), [
        { questionId: question.id, use: `saved:${ASSET}` },
      ]);
      expect(plan.rows.map((r) => [r.status, r.reason])).toEqual([
        ['add', undefined],
        ['skip', 'Duplicate of row 2'],
        ['skip', 'Already exists in Olaya Towers'],
        ['add', undefined],
      ]);
      expect(plan.waitingRows).toBe(0);
    });

    it('refuses a commit with an unanswered question and writes nothing', async () => {
      await expect(
        commit(await upload('open.csv', lines())),
      ).rejects.toMatchObject(new BadRequestException(ANSWERS_MISSING_MESSAGE));
      for (const write of [saveCities, saveLocalities, saveAssets, save, log]) {
        expect(write).not.toHaveBeenCalled();
      }
      expect(forget).not.toHaveBeenCalled();
    });

    it('ignores unknown and stale answers on preview and refuses them on commit', async () => {
      const [question] = (await preview(await upload('a.csv', lines())))
        .questions;
      for (const answers of [
        [{ questionId: question.id, use: `saved:${OWNER}` }],
        [
          { questionId: question.id, addAsNew: true as const },
          { questionId: 'unknown', addAsNew: true as const },
        ],
      ]) {
        const plan = await preview(await upload('b.csv', lines()), answers);
        expect(plan.questions).toHaveLength(1);
        await expect(
          commit(await upload('c.csv', lines()), answers),
        ).rejects.toMatchObject(new BadRequestException(ANSWERS_STALE_MESSAGE));
      }
      expect(save).not.toHaveBeenCalled();
    });

    it('commits answered questions onto the chosen or the new place', async () => {
      const [question] = (await preview(await upload('a.csv', lines())))
        .questions;
      const used = await commit(await upload('b.csv', lines()), [
        { questionId: question.id, use: `saved:${ASSET}` },
      ]);
      expect(used).toMatchObject({ added: 3, skipped: 1 });
      const added = await commit(await upload('c.csv', lines()), [
        { questionId: question.id, addAsNew: true },
      ]);
      expect(added).toMatchObject({ added: 4, skipped: 0 });
      expect(
        saveAssets.mock.calls.map(([entities]) =>
          entities.map((asset: { name: string }) => asset.name),
        ),
      ).toEqual([['Olaya Towers'], ['Olaya Tower', 'Olaya Towers']]);
    });

    it('refuses a place name of invisible characters only', async () => {
      const plan = await preview(
        await upload('blank.csv', [row({ locality: '\u200b' })]),
      );
      expect(plan.rows[0]).toMatchObject({
        status: 'error',
        column: 'Locality',
        reason: 'This cell is required.',
      });
    });

    it('caps the listed new places and keeps the total', async () => {
      const plan = await preview(
        await upload(
          'many.csv',
          Array.from({ length: 60 }, (_, i) => row({ asset: `Plot ${i}` })),
        ),
      );
      expect(plan.newPlaces.assets.total).toBe(60);
      expect(plan.newPlaces.assets.places).toHaveLength(50);
    });
  });

  describe('owners', () => {
    it('matches an owner by the last nine phone digits, then by lowercased email', async () => {
      phones = [{ id: OWNER, digits: '501234567' }];
      emails = [{ id: 'owner-by-email', email: 'omar@example.com' }];
      const plan = await preview(
        await upload('owners.csv', [
          row({ unitNumber: '1', ownerPhone: '0501234567' }),
          row({ unitNumber: '2', ownerEmail: 'Omar@Example.com' }),
          row({
            unitNumber: '3',
            ownerPhone: '+966501234567',
            ownerEmail: 'other@example.com',
          }),
        ]),
      );
      expect(plan.rows).toEqual([
        { row: 2, status: 'add' },
        { row: 3, status: 'add' },
        { row: 4, status: 'add' },
      ]);
      const phoneCall = query.mock.calls.find(([sql]) =>
        (sql as string).includes('"phone"'),
      );
      expect(phoneCall?.[1]).toEqual(['company-uuid-1', ['501234567']]);
      const emailCall = query.mock.calls.find(([sql]) =>
        (sql as string).includes('"email"'),
      );
      expect(emailCall?.[1]).toEqual(['company-uuid-1', ['omar@example.com']]);
    });

    it('keeps a row whose owner is not found as an add with a reason', async () => {
      const plan = await preview(
        await upload('no-owner.csv', [
          row({ ownerFirstName: 'Sara', ownerPhone: '+966501234567' }),
        ]),
      );
      expect(plan).toMatchObject({ willAdd: 1, willSkip: 0, failed: 0 });
      expect(plan.rows[0]).toMatchObject({
        row: 2,
        status: 'add',
        reason: OWNER_NOT_FOUND_REASON,
      });
      expect(plan.rows[0].values).toMatchObject({ ownerFirstName: 'Sara' });
    });
  });

  describe('commit', () => {
    it('creates missing localities and assets once each, inserts units and logs counts only', async () => {
      phones = [{ id: OWNER, digits: '501234567' }];
      const result = await commit(
        await upload('commit.csv', [
          row({ unitNumber: '1', ownerPhone: '+966501234567' }),
          row({
            locality: 'Al Malqa',
            asset: 'Malqa Residence',
            unitNumber: '2',
          }),
          row({
            locality: 'Al Malqa',
            asset: 'Malqa Residence',
            unitNumber: '3',
          }),
          row({
            asset: 'New Tower',
            unitNumber: '4',
            ownerEmail: 'x@example.com',
          }),
          row({ unitNumber: '1' }),
        ]),
      );
      expect(result).toMatchObject({ added: 4, skipped: 1, failed: 0 });
      expect(result.failedRows).toEqual([]);
      expect(saveLocalities).toHaveBeenCalledTimes(1);
      expect(saveLocalities).toHaveBeenCalledWith([
        {
          name: 'Al Malqa',
          cityId: CITY,
          createdByCompanyId: 'company-uuid-1',
        },
      ]);
      expect(saveAssets).toHaveBeenCalledTimes(1);
      expect(saveAssets).toHaveBeenCalledWith([
        {
          name: 'New Tower',
          localityId: LOCALITY,
          createdByCompanyId: 'company-uuid-1',
        },
        {
          name: 'Malqa Residence',
          localityId: 'new-locality:Al Malqa',
          createdByCompanyId: 'company-uuid-1',
        },
      ]);
      expect(forget.mock.calls.map(([key]) => key)).toEqual([
        expect.stringContaining(CITY),
        expect.stringContaining(LOCALITY),
        expect.stringContaining('new-locality:Al Malqa'),
        'ref:company-places:company-uuid-1',
      ]);
      const saved = save.mock.calls[0][0] as Record<string, unknown>[];
      expect(saved.map((u) => [u.unitNumber, u.assetId, u.ownerId])).toEqual([
        ['1', ASSET, OWNER],
        ['2', 'new-asset:Malqa Residence', null],
        ['3', 'new-asset:Malqa Residence', null],
        ['4', 'new-asset:New Tower', null],
      ]);
      expect(saved[0]).toMatchObject({
        companyId: 'company-uuid-1',
        subType: 'APARTMENT',
        amenities: [],
        price: null,
      });
      expect(log).toHaveBeenCalledTimes(1);
      expect(log.mock.calls[0][0]).toMatchObject({
        companyId: 'company-uuid-1',
        userId: 'user-uuid-1',
        action: 'IMPORT',
        entityType: 'Unit',
        regionCode: 'makkah',
        newValue: {
          added: 4,
          skipped: 1,
          failed: 0,
          notes: 1,
          fileName: 'commit.csv',
        },
      });
      expect(Object.keys(log.mock.calls[0][0].newValue)).toEqual([
        'added',
        'skipped',
        'failed',
        'notes',
        'fileName',
      ]);
    });

    it('lists each unit imported without an owner with its id and locality, never a failed row', async () => {
      units = [{ asset_id: ASSET, key: '3' }];
      const result = await commit(
        await upload('notes.csv', [
          row({
            unitNumber: '1',
            ownerFirstName: 'Only',
            ownerLastName: 'Name',
          }),
          row({ unitNumber: '2' }),
          row({ unitNumber: '3', ownerPhone: '+966500000000' }),
          row({ unitNumber: '', ownerEmail: 'x@example.com' }),
        ]),
      );
      expect(result).toMatchObject({ added: 2, skipped: 1, failed: 1 });
      expect(result.notes).toEqual([
        {
          id: 'unit-1',
          row: 2,
          values: expect.objectContaining({
            unitNumber: '1',
            ownerFirstName: 'Only',
          }),
          reason: OWNER_NOT_FOUND_REASON,
          parentIds: [LOCALITY],
        },
      ]);
      expect(result.failedRows.map((failed) => failed.row)).toEqual([5]);
      expect(forget.mock.calls).toEqual([
        ['ref:company-places:company-uuid-1'],
      ]);
    });

    it('creates a missing city once per name and region, with its places, and clears the caches', async () => {
      regions = ['punjab', 'punjab-in'];
      cities = [];
      saveLocalities.mockImplementation((entities: { cityId: string }[]) =>
        Promise.resolve(
          entities.map((entity) => ({
            ...entity,
            id: `locality:${entity.cityId}`,
          })),
        ),
      );
      const result = await commit(
        await upload('cities.csv', [
          row({ country: 'PK', region: 'Punjab', city: 'New  City' }),
          row({
            country: 'PK',
            region: 'Punjab',
            city: 'new city',
            unitNumber: '2',
          }),
          row({ country: 'IN', region: 'Punjab', city: 'New City' }),
        ]),
      );
      expect(result).toMatchObject({ added: 3, skipped: 0, failed: 0 });
      expect(saveCities).toHaveBeenCalledTimes(1);
      expect(saveCities).toHaveBeenCalledWith([
        {
          name: 'New City',
          regionCode: 'punjab-in',
          country: 'IN',
          createdByCompanyId: 'company-uuid-1',
        },
        {
          name: 'New City',
          regionCode: 'punjab',
          country: 'PK',
          createdByCompanyId: 'company-uuid-1',
        },
      ]);
      expect(
        saveLocalities.mock.calls[0][0].map(
          (l: { cityId: string }) => l.cityId,
        ),
      ).toEqual(['new-city:punjab-in', 'new-city:punjab']);
      expect(saveAssets.mock.calls[0][0]).toHaveLength(2);
      expect(forget.mock.calls.map(([key]) => key)).toEqual(
        expect.arrayContaining([
          'ref:cities:punjab',
          'ref:cities:punjab-in',
          'ref:company-places:company-uuid-1',
        ]),
      );
      expect(log.mock.calls[0][0].regionCode).toBeNull();
    });

    it('logs the one region the added rows went to', async () => {
      regions = ['makkah', 'punjab'];
      await commit(
        await upload('one-region.csv', [
          row({ country: 'PK', region: 'Punjab' }),
          row({ country: 'AE', region: 'Dubai' }),
        ]),
      );
      expect(log.mock.calls[0][0].regionCode).toBe('punjab');
    });

    it('creates no city for failing or skipped rows', async () => {
      units = [{ asset_id: ASSET, key: '1204' }];
      const result = await commit(
        await upload('no-city.csv', [
          row({ city: 'Ghost One', subType: 'FLAT' }),
          row({ city: 'Ghost Two', country: 'AE', region: 'Dubai' }),
          row({}),
        ]),
      );
      expect(result).toMatchObject({ added: 0, skipped: 1, failed: 2 });
      expect(saveCities).toHaveBeenCalledWith([]);
      expect(forget).not.toHaveBeenCalled();
      expect(result.failedRows.map((r) => [r.column, r.reason])).toEqual([
        ['Sub Type', expect.any(String)],
        ['Region', 'This region is not active for your company.'],
      ]);
    });

    it('fails the whole commit when a later insert fails, clearing and logging nothing', async () => {
      save.mockRejectedValue(new Error('insert failed on purpose'));
      await expect(
        commit(await upload('failed.csv', [row({ city: 'Jeddah' })])),
      ).rejects.toThrow('insert failed on purpose');
      expect(forget).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    });

    it('turns a city another company created meanwhile into a plain conflict', async () => {
      saveCities.mockRejectedValue(
        new QueryFailedError('INSERT', [], { code: '23505' } as never),
      );
      await expect(
        commit(await upload('city-taken.csv', [row({ city: 'Jeddah' })])),
      ).rejects.toMatchObject(new ConflictException(PLACE_TAKEN_MESSAGE));
      expect(saveLocalities).not.toHaveBeenCalled();
      expect(forget).not.toHaveBeenCalled();
    });

    it('turns a unique violation on a catalogue insert into a plain conflict', async () => {
      saveLocalities.mockRejectedValue(
        new QueryFailedError('INSERT', [], { code: '23505' } as never),
      );
      await expect(
        commit(await upload('taken.csv', [row({ locality: 'Al Malqa' })])),
      ).rejects.toMatchObject(new ConflictException(PLACE_TAKEN_MESSAGE));
      expect(save).not.toHaveBeenCalled();
      expect(forget).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    });

    it('turns a deadlock with another commit into the same plain conflict', async () => {
      saveCities.mockRejectedValue(
        new QueryFailedError('INSERT', [], { code: '40P01' } as never),
      );
      await expect(
        commit(await upload('deadlock.csv', [row({ city: 'Jeddah' })])),
      ).rejects.toMatchObject(new ConflictException(PLACE_TAKEN_MESSAGE));
      expect(forget).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    });

    it('lets any other database error through', async () => {
      const error = new QueryFailedError('INSERT', [], {
        code: '23503',
      } as never);
      saveCities.mockRejectedValue(error);
      await expect(
        commit(await upload('other.csv', [row({ city: 'Jeddah' })])),
      ).rejects.toBe(error);
    });

    it('inserts new places in the same order whatever the order of the rows', async () => {
      const lines = ['Zeta', 'alpha', 'Mid'].map((city, index) =>
        row({ city, unitNumber: String(index) }),
      );
      const names = () =>
        saveCities.mock.calls.map(([entities]) =>
          entities.map((city: { name: string }) => city.name),
        );
      await commit(await upload('order-a.csv', lines));
      await commit(await upload('order-b.csv', [...lines].reverse()));
      expect(names()).toEqual([
        ['alpha', 'Mid', 'Zeta'],
        ['alpha', 'Mid', 'Zeta'],
      ]);
      for (const places of [saveLocalities, saveAssets]) {
        expect(places).toHaveBeenCalledTimes(2);
      }
    });

    it('refuses to commit a file with a file-level error', async () => {
      await expect(
        commit(await upload('bad.csv', ['Riyadh,x'], 'City,Tower')),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(save).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    });
  });

  it.each(['csv', 'xlsx'] as const)(
    're-uploads the downloaded failed rows as they are in %s',
    async (format) => {
      const transfer = new DataTransferService(
        {
          findOne: () => Promise.resolve({ subscriptionTier: 'ENTERPRISE' }),
        } as never,
        {},
      );
      const values = {
        country: 'SA',
        region: 'Makkah',
        city: 'New, "City"',
        locality: 'L',
        asset: 'A',
        unitNumber: '007',
        subType: 'apartment',
        amenities: 'gym;wifi',
        ownerPhone: '+966501234567',
      };
      const download = await transfer.failedFile(
        'units',
        'company-uuid-1',
        [
          {
            values,
            reason: 'Fix this; then "retry", please.',
            column: 'Region',
          },
        ],
        format,
      );
      const path = join(dir, download.fileName);
      await writeFile(path, download.buffer);
      if (format === 'xlsx') {
        (fileTypeFromFile as jest.Mock).mockResolvedValue({
          mime: download.contentType,
          ext: 'xlsx',
        });
      }
      const plan = await service.preview(
        {
          path,
          originalname: download.fileName,
          mimetype: download.contentType,
        } as Express.Multer.File,
        USER,
        'company-uuid-1',
      );
      expect(plan.fileErrors).toEqual([]);
      expect(plan.rows).toEqual([
        {
          row: 2,
          status: 'add',
          reason: OWNER_NOT_FOUND_REASON,
          values: expect.objectContaining(values),
        },
      ]);
    },
  );

  it('rejects a file whose bytes are not text or a workbook', async () => {
    (fileTypeFromFile as jest.Mock).mockResolvedValue({
      mime: 'application/pdf',
      ext: 'pdf',
    });
    await expect(
      preview(await upload('fake.csv', [row({})])),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('requires a file', async () => {
    await expect(
      service.preview(undefined, USER, 'company-uuid-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
