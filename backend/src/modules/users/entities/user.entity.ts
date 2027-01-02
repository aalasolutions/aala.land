import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { Company } from '../../companies/entities/company.entity';
import { Role } from '../../../shared/enums/roles.enum';

export enum AuthProvider {
  LOCAL = 'local',
  GOOGLE = 'google',
}

/** Suppressible email categories. Transactional/account emails ignore these. */
export interface EmailPreferences {
  billing: boolean;
  productUpdates: boolean;
  statsDigest: boolean;
}

export const DEFAULT_EMAIL_PREFERENCES: EmailPreferences = {
  billing: true,
  productUpdates: true,
  statsDigest: true,
};

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 255 })
  name: string;

  @Index('UQ_users_email_not_deleted', {
    unique: true,
    where: '"deleted_at" IS NULL',
  })
  @Column({ type: 'varchar', length: 255 })
  email: string;

  @Column({ type: 'varchar', length: 255, nullable: true, select: false })
  password: string | null;

  @Index('IDX_users_google_id', {
    unique: true,
    where: '"google_id" IS NOT NULL',
  })
  @Column({ name: 'google_id', type: 'varchar', length: 255, nullable: true })
  googleId: string | null;

  @Column({
    name: 'auth_provider',
    type: 'enum',
    enum: AuthProvider,
    default: AuthProvider.LOCAL,
  })
  authProvider: AuthProvider;

  @Column({
    type: 'enum',
    enum: Role,
    default: Role.AGENT,
  })
  role: Role;

  @Index('IDX_USERS_COMPANY_ID')
  @Column({ name: 'company_id', type: 'uuid', nullable: true })
  companyId: string | null;

  @ManyToOne(() => Company)
  @JoinColumn({ name: 'company_id' })
  company: Company;

  // Regions this user may work in. jsonb to match companies.active_regions.
  @Column({ name: 'region_codes', type: 'jsonb', default: [] })
  regionCodes: string[];

  @Column({ type: 'varchar', length: 50, nullable: true })
  phone: string | null;

  @Column({
    name: 'preferred_language',
    type: 'varchar',
    length: 5,
    default: 'en',
  })
  preferredLanguage: string;

  @Column({
    name: 'date_format',
    type: 'varchar',
    length: 20,
    default: 'DD/MM/YYYY',
  })
  dateFormat: string;

  @Column({ type: 'varchar', length: 50, default: 'Asia/Dubai' })
  timezone: string;

  @Column({ name: 'last_login_at', type: 'timestamptz', nullable: true })
  lastLoginAt: Date | null;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive: boolean;

  @Column({ name: 'deleted_at', type: 'timestamptz', nullable: true })
  deletedAt: Date | null;

  @Column({ name: 'must_change_password', type: 'boolean', default: false })
  mustChangePassword: boolean;

  // Access tokens issued before this moment are rejected.
  @Column({
    name: 'password_changed_at',
    type: 'timestamptz',
    nullable: true,
    select: false,
  })
  passwordChangedAt: Date | null;

  @Column({
    name: 'email_preferences',
    type: 'jsonb',
    default: DEFAULT_EMAIL_PREFERENCES,
  })
  emailPreferences: EmailPreferences;

  @Column({
    name: 'reset_password_token',
    type: 'varchar',
    length: 255,
    nullable: true,
    select: false,
  })
  resetPasswordToken: string | null;

  @Column({
    name: 'reset_password_expires',
    type: 'timestamptz',
    nullable: true,
    select: false,
  })
  resetPasswordExpires: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
