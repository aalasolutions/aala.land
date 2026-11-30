import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddCompanyAiSettings1779700000036 implements MigrationInterface {
  name = 'AddCompanyAiSettings1779700000036';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "company_ai_settings" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "company_id" uuid NOT NULL,
                "byok_enabled" boolean NOT NULL DEFAULT false,
                "provider" varchar(16),
                "model" varchar(200),
                "key_ciphertext" text,
                "key_last4" varchar(4),
                "status" varchar(32),
                "checked_at" TIMESTAMPTZ,
                "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
                CONSTRAINT "PK_company_ai_settings" PRIMARY KEY ("id"),
                CONSTRAINT "UQ_company_ai_settings_company" UNIQUE ("company_id"),
                CONSTRAINT "FK_company_ai_settings_company" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE NO ACTION
            )
        `);
    // Existing windows were all charged; uncharged ones come only from turns on a company's own key.
    await queryRunner.query(
      `ALTER TABLE "whatsapp_ai_conversations" ADD COLUMN IF NOT EXISTS "charged" boolean NOT NULL DEFAULT true`,
    );
    await queryRunner.query(
      `ALTER TYPE "notifications_type_enum" ADD VALUE IF NOT EXISTS 'AI_KEY_FAILED'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Enum values cannot be dropped; AI_KEY_FAILED stays.
    await queryRunner.query(
      `ALTER TABLE "whatsapp_ai_conversations" DROP COLUMN IF EXISTS "charged"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "company_ai_settings"`);
  }
}
