import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  OneToOne,
  JoinColumn,
} from 'typeorm';
import { Company } from '../../companies/entities/company.entity';
import type { AiKeyStatus, ByokProviderName } from '../ai-provider';

@Entity('company_ai_settings')
export class CompanyAiSettings {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'company_id', type: 'uuid', unique: true, nullable: false })
  companyId: string;

  @OneToOne(() => Company, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'company_id' })
  company: Company;

  @Column({ name: 'byok_enabled', type: 'boolean', default: false })
  byokEnabled: boolean;

  @Column({ type: 'varchar', length: 16, nullable: true })
  provider: ByokProviderName | null;

  // Gemini ids are stored without the models/ prefix.
  @Column({ type: 'varchar', length: 200, nullable: true })
  model: string | null;

  @Column({ name: 'key_ciphertext', type: 'text', nullable: true })
  keyCiphertext: string | null;

  @Column({ name: 'key_last4', type: 'varchar', length: 4, nullable: true })
  keyLast4: string | null;

  @Column({ type: 'varchar', length: 32, nullable: true })
  status: AiKeyStatus | null;

  @Column({ name: 'checked_at', type: 'timestamptz', nullable: true })
  checkedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
