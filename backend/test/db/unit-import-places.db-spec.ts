import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectTestDatabase } from './test-data-source';
import { seedCompany } from './harness';
import { Company } from '../../src/modules/companies/entities/company.entity';
import { Unit } from '../../src/modules/properties/entities/unit.entity';
import { UNIT_COLUMNS } from '../../src/modules/properties/transfer/unit.columns';
import type { GivenAnswer } from '../../src/modules/data-transfer/places/place-plan';
import {
  ANSWERS_MISSING_MESSAGE,
  ANSWERS_STALE_MESSAGE,
  PLACE_TAKEN_MESSAGE,
  UnitsImportService,
} from '../../src/modules/data-transfer/units-import.service';

jest.mock('file-type', () => ({
  fileTypeFromFile: jest.fn().mockResolvedValue(undefined),
}));

const HEADERS = UNIT_COLUMNS.map((column) => column.header).join(',');

class FailingInsert extends UnitsImportService {
  protected async insert(
    ...args: Parameters<UnitsImportService['insert']>
  ): Promise<Unit[]> {
    await super.insert(...args);
    throw new Error('insert failed on purpose');
  }
}

// The reference cities, the lowercase rules and the unique indexes only prove themselves against a real database.
describe('units import place matching against a real database', () => {
  let dataSource: DataSource;
  let dir: string;
  let companies: string[];
  const redis = { forget: jest.fn().mockResolvedValue(undefined) };

  beforeAll(async () => {
    dataSource = await connectTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'unit-places-db-'));
    companies = [];
    for (const label of ['Places One', 'Places Two']) {
      const { id } = await seedCompany(dataSource.manager, label, [
        'punjab',
        'punjab-in',
      ]);
      companies.push(id);
    }
  });

  afterEach(async () => {
    for (const table of ['units', 'assets', 'contacts']) {
      await dataSource.manager.query(
        `DELETE FROM "${table}" WHERE "company_id" = ANY($1::uuid[])`,
        [companies],
      );
    }
    for (const table of ['localities', 'cities']) {
      await dataSource.manager.query(
        `DELETE FROM "${table}" WHERE "created_by_company_id" = ANY($1::uuid[])`,
        [companies],
      );
    }
  });

  afterAll(async () => {
    await dataSource?.manager.delete(Company, companies);
    await dataSource?.destroy();
  });

  function service(Klass = UnitsImportService) {
    return new Klass(
      dataSource.getRepository(Company),
      dataSource,
      { log: jest.fn() } as never,
      redis as never,
    );
  }

  const user = (companyId: string) => ({
    userId: randomUUID(),
    email: 'admin@example.com',
    companyId,
    role: 'company_admin',
    regionCodes: ['punjab'],
  });

  type Cells = Record<string, string>;

  async function file(rows: Cells[]) {
    const lines = rows.map((cells, index) => {
      const values: Cells = {
        country: 'PK',
        region: 'Punjab',
        city: 'Lahore',
        locality: 'Zarnab Colony',
        asset: 'Zarnab House',
        unitNumber: String(index + 1),
        subType: 'APARTMENT',
        ...cells,
      };
      return UNIT_COLUMNS.map((column) => values[column.key] ?? '').join(',');
    });
    const path = join(dir, `${randomUUID()}.csv`);
    await writeFile(path, [HEADERS, ...lines].join('\r\n'), 'utf8');
    return {
      path,
      originalname: 'units.csv',
      mimetype: 'text/csv',
    } as Express.Multer.File;
  }

  async function preview(
    rows: Cells[],
    answers?: GivenAnswer[],
    company = companies[0],
  ) {
    return service().preview(
      await file(rows),
      user(company),
      company,
      undefined,
      answers,
    );
  }

  async function commit(
    rows: Cells[],
    answers?: GivenAnswer[],
    company = companies[0],
    Klass = UnitsImportService,
  ) {
    return service(Klass).commit(
      await file(rows),
      user(company),
      company,
      undefined,
      answers,
    );
  }

  async function names(table: string): Promise<string[]> {
    const owner = table === 'assets' ? 'company_id' : 'created_by_company_id';
    const rows: { name: string }[] = await dataSource.manager.query(
      `SELECT "name" FROM "${table}" WHERE "${owner}" = ANY($1::uuid[]) ORDER BY "name"`,
      [companies],
    );
    return rows.map(({ name }) => name);
  }

  it('creates a listed city silently, then uses it', async () => {
    expect((await preview([{ city: 'lahore' }])).questions).toEqual([]);
    await commit([{ city: 'lahore' }]);
    expect(await names('cities')).toEqual(['Lahore']);
    expect(await commit([{ city: 'LAHORE' }])).toMatchObject({ skipped: 1 });
  });

  it('asks about another spelling before and after the city is saved', async () => {
    const before = await preview([{ city: 'Lahor' }]);
    expect(before.questions[0].suggestions[0]).toMatchObject({
      id: 'reference:1172451',
      kind: 'reference',
      name: 'Lahore',
      population: expect.any(Number),
    });
    await commit([{}]);
    const after = await preview([{ city: 'Lahor' }]);
    expect(after.questions[0].suggestions[0]).toMatchObject({
      kind: 'saved',
      name: 'Lahore',
    });
    expect(
      after.questions[0].suggestions.some((s) => s.id === 'reference:1172451'),
    ).toBe(false);
  });

  it('keeps Lahore of one region away from the other', async () => {
    await commit([{}]);
    const plan = await preview([{ country: 'IN', city: 'Lahor' }]);
    expect(
      plan.questions.flatMap((q) => q.suggestions.map((s) => s.name)),
    ).not.toContain('Lahore');
  });

  it('does not suggest a nickname or a far name, and never mixes numbered villages', async () => {
    const plan = await preview([
      { city: 'Chak 12' },
      { city: 'Chak 112' },
      { locality: 'Gulberg 3' },
      { locality: 'Gulberg III' },
      { locality: 'Block A' },
      { locality: 'Block B' },
    ]);
    expect(plan.questions.map((q) => [q.level, q.name])).toEqual([
      ['locality', 'Gulberg III'],
    ]);
  });

  it('resolves children after a city answer and skips what becomes a duplicate', async () => {
    await commit([{ unitNumber: '1' }]);
    const rows: Cells[] = [
      { city: 'Lahor', unitNumber: '1' },
      { city: 'Lahor', locality: 'Zarnab Colonny', unitNumber: '1' },
      { city: 'Lahor', unitNumber: '2' },
      { city: 'Lahore', unitNumber: '2' },
    ];
    const first = await preview(rows);
    expect(first).toMatchObject({ willAdd: 4, waitingRows: 3 });
    const answers: GivenAnswer[] = [
      {
        questionId: first.questions[0].id,
        use: first.questions[0].suggestions[0].id,
      },
    ];
    const second = await preview(rows, answers);
    expect(second.questions.map((q) => [q.name, Boolean(q.answer)])).toEqual([
      ['Lahor', true],
      ['Zarnab Colonny', false],
    ]);
    answers.push({
      questionId: second.questions[1].id,
      use: second.questions[1].suggestions[0].id,
    });
    expect(
      (await preview(rows, answers)).rows.map((r) => [r.status, r.reason]),
    ).toEqual([
      ['skip', 'Already exists in Zarnab House'],
      ['skip', 'Duplicate of row 2'],
      ['add', undefined],
      ['skip', 'Duplicate of row 4'],
    ]);
    expect(await commit(rows, answers)).toMatchObject({ added: 1, skipped: 3 });
    expect(await names('localities')).toEqual(['Zarnab Colony']);
  });

  it('refuses unanswered, forged and stale answers and writes nothing', async () => {
    await commit([{}]);
    const before = await names('cities');
    const rows: Cells[] = [
      { city: 'Lahor' },
      { city: 'Qasr Test', unitNumber: '9' },
    ];
    const [question] = (await preview(rows)).questions;
    const other = await dataSource.manager.query(
      `INSERT INTO "cities" ("name", "region_code", "country", "created_by_company_id")
       VALUES ('Elsewhere', 'punjab-in', 'IN', $1) RETURNING id`,
      [companies[1]],
    );
    await expect(commit(rows)).rejects.toThrow(ANSWERS_MISSING_MESSAGE);
    for (const answer of [
      { questionId: question.id, use: `saved:${other[0].id}` },
      { questionId: question.id, use: 'reference:999999999' },
      { questionId: randomUUID(), addAsNew: true as const },
    ]) {
      await expect(commit(rows, [answer])).rejects.toThrow(
        ANSWERS_STALE_MESSAGE,
      );
    }
    expect(await names('cities')).toEqual(['Elsewhere', ...before]);
    expect(
      await dataSource.manager.count(Unit, {
        where: { companyId: companies[0] },
      }),
    ).toBe(1);
  });

  it('leaves nothing behind when an answered commit fails later', async () => {
    const rows: Cells[] = [{ city: 'Lahor', locality: 'L', asset: 'A' }];
    const [question] = (await preview(rows)).questions;
    await expect(
      commit(
        rows,
        [{ questionId: question.id, use: 'reference:1172451' }],
        companies[0],
        FailingInsert,
      ),
    ).rejects.toThrow('insert failed on purpose');
    for (const table of ['cities', 'localities']) {
      expect(await names(table)).toEqual([]);
    }
  });

  it('imports names that only Postgres or only JavaScript reads as equal, and imports them again', async () => {
    const rows: Cells[] = [
      { locality: 'İzmir', asset: 'Café' },
      { locality: 'izmir', asset: 'Café' },
      { locality: 'Al​ Zarnab', asset: 'Za’s' },
      { locality: 'Al Zarnab', asset: "Za's" },
      { locality: 'النور', asset: 'گھر ۳' },
    ];
    expect((await preview(rows)).questions).toEqual([]);
    expect(await commit(rows)).toMatchObject({ added: 5, failed: 0 });
    expect(await names('localities')).toHaveLength(3);
    expect(await commit(rows)).toMatchObject({ added: 0, skipped: 5 });
    expect(
      await commit([
        { locality: 'IZMIR', asset: 'café', unitNumber: '1' },
        { locality: 'al zarnab', asset: 'za‘s', unitNumber: '3' },
      ]),
    ).toMatchObject({ added: 0, skipped: 2 });
  });

  it('lets two companies create one new city at once, and the loser succeeds on a retry', async () => {
    const rows: Cells[] = [{ city: 'Qwzx Nagar Test' }];
    const results = await Promise.allSettled(
      companies.map((company) => commit(rows, undefined, company)),
    );
    for (const [index, result] of results.entries()) {
      if (result.status === 'fulfilled') continue;
      expect((result.reason as Error).message).toBe(PLACE_TAKEN_MESSAGE);
      await commit(rows, undefined, companies[index]);
    }
    expect(await names('cities')).toEqual(['Qwzx Nagar Test']);
    expect(await names('assets')).toEqual(['Zarnab House']);
    for (const companyId of companies) {
      expect(
        await dataSource.manager.count(Unit, { where: { companyId } }),
      ).toBe(1);
    }
  });

  it('suggests a place another company saved and never counts its units as existing', async () => {
    await commit([{ asset: 'Zarnab Square' }], undefined, companies[1]);
    const rows: Cells[] = [{ asset: 'Zarnab Squar' }];
    const [question] = (await preview(rows)).questions;
    expect(Object.keys(question.suggestions[0])).toEqual([
      'id',
      'kind',
      'name',
    ]);
    expect(
      await commit(rows, [
        { questionId: question.id, use: question.suggestions[0].id },
      ]),
    ).toMatchObject({ added: 1, skipped: 0 });
    expect(await names('assets')).toEqual(['Zarnab Square']);
  });

  it('previews 5,000 rows with 500 cities, 500 localities and 2,000 assets in a few seconds', async () => {
    const letters = (n: number) =>
      n
        .toString(6)
        .replace(/\d/g, (d) => 'bdfkmz'[Number(d)] + 'aeiouy'[Number(d)]);
    const rows: Cells[] = Array.from({ length: 5000 }, (_, i) => ({
      city: `Q${letters((i % 500) * 37)}`,
      locality: `W${letters((i % 500) * 91)}`,
      asset: `X${letters((i % 2000) * 53)} Residence`,
      unitNumber: String(i),
    }));
    const start = Date.now();
    const plan = await preview(rows);
    expect(Date.now() - start).toBeLessThan(5000);
    expect(plan.rows).toHaveLength(5000);
  });
});
