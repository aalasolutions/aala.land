import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  assertCityReferenceFile,
  loadCityReference,
  SqlClient,
} from '../reference/city-reference.loader';

export class CreateCityReference1779700000038 implements MigrationInterface {
  name = 'CreateCityReference1779700000038';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await assertCityReferenceFile();
    await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "city_reference" (
                "geoname_id" integer NOT NULL,
                "name" varchar(200) NOT NULL,
                "ascii_name" varchar(200) NOT NULL,
                "other_names" text,
                "country" varchar(2) NOT NULL,
                "admin1_code" varchar(20),
                "region_code" varchar(50),
                "latitude" double precision NOT NULL,
                "longitude" double precision NOT NULL,
                "population" integer NOT NULL,
                CONSTRAINT "PK_city_reference" PRIMARY KEY ("geoname_id")
            )
        `);

    // The same connection as the query runner, so the rows join its transaction.
    const client = (await queryRunner.connect()) as SqlClient;
    await loadCityReference(client);

    // After the load: building the index once is cheaper than maintaining it per row.
    await queryRunner.query(`
            CREATE INDEX IF NOT EXISTS "IDX_city_reference_region_code"
            ON "city_reference" ("region_code") WHERE "region_code" IS NOT NULL
        `);
    await queryRunner.query(`ANALYZE "city_reference"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "city_reference"`);
  }
}
