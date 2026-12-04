import { DataSource, EntityManager } from 'typeorm';
import { connectTestDatabase } from './test-data-source';
import { seeded } from './harness';
import { CreateCityReference1779700000038 } from '../../src/database/migrations/1779700000038-CreateCityReference';
import { forEachCityBatch } from '../../src/database/reference/city-reference.loader';

describe('city reference, against a real database', () => {
  const migration = new CreateCityReference1779700000038();
  let dataSource: DataSource;
  let expected = 0;

  beforeAll(async () => {
    dataSource = await connectTestDatabase();
    expected = await forEachCityBatch(() => Promise.resolve());
  });

  afterAll(async () => {
    await dataSource?.destroy();
  });

  const rows = async (
    manager: EntityManager,
    sql: string,
    parameters: unknown[] = [],
  ): Promise<Record<string, any>[]> => manager.query(sql, parameters);

  const count = async (manager: EntityManager): Promise<number> =>
    Number(
      (await rows(manager, `SELECT count(*) AS n FROM "city_reference"`))[0].n,
    );

  const indexes = async (manager: EntityManager): Promise<string[]> =>
    (
      await rows(
        manager,
        `SELECT indexname FROM pg_indexes WHERE tablename = 'city_reference' ORDER BY 1`,
      )
    ).map((r) => r.indexname);

  it('holds every row of the data file', async () => {
    expect(expected).toBeGreaterThan(200000);
    expect(await count(dataSource.manager)).toBe(expected);
  });

  it('goes down and up again with its rows and index', async () => {
    await seeded(dataSource, async (manager) => {
      const runner = manager.queryRunner!;
      await migration.down(runner);
      const [{ gone }] = await rows(
        manager,
        `SELECT to_regclass('public.city_reference') IS NULL AS gone`,
      );
      expect(gone).toBe(true);

      await migration.up(runner);
      expect(await count(manager)).toBe(expected);
      expect(await indexes(manager)).toEqual([
        'IDX_city_reference_region_code',
        'PK_city_reference',
      ]);
    });
  });

  it('runs again without duplicates and repairs a changed or missing row', async () => {
    await seeded(dataSource, async (manager) => {
      await rows(
        manager,
        `UPDATE "city_reference" SET "name" = 'x', "region_code" = NULL WHERE "geoname_id" = 1172451`,
      );
      await rows(
        manager,
        `DELETE FROM "city_reference" WHERE "country" = 'AE'`,
      );

      await migration.up(manager.queryRunner!);

      expect(await count(manager)).toBe(expected);
      const [lahore] = await rows(
        manager,
        `SELECT "name", "region_code" FROM "city_reference" WHERE "geoname_id" = 1172451`,
      );
      expect(lahore).toEqual({ name: 'Lahore', region_code: 'punjab' });
    });
  });

  it('keeps other scripts, unknown units and unserved countries as they are', async () => {
    const manager = dataSource.manager;
    const [lahore] = await rows(
      manager,
      `SELECT "other_names" FROM "city_reference" WHERE "geoname_id" = 1172451`,
    );
    expect(lahore.other_names.split(',')).toEqual(
      expect.arrayContaining(['Lahor', '\u0644\u0627\u06c1\u0648\u0631']),
    );
    const [unserved] = await rows(
      manager,
      `SELECT count(*)::int AS n, count("region_code")::int AS regions
       FROM "city_reference" WHERE "country" = 'FR'`,
    );
    expect(unserved.n).toBeGreaterThan(0);
    expect(unserved.regions).toBe(0);
    const [empty] = await rows(
      manager,
      `SELECT count(*)::int AS n FROM "city_reference"
       WHERE "admin1_code" = '' OR "other_names" = ''`,
    );
    expect(empty.n).toBe(0);
  });
});
