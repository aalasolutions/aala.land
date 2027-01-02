import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddUserPasswordChangedAt1779700000039 implements MigrationInterface {
  name = 'AddUserPasswordChangedAt1779700000039';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "password_changed_at" TIMESTAMPTZ`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "password_changed_at"`,
    );
  }
}
