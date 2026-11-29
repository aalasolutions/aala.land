import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Company } from '../companies/entities/company.entity';
import { User } from '../users/entities/user.entity';
import { EncryptionModule } from '../encryption/encryption.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { EmailModule } from '../email/email.module';
import { CompanyAiSettings } from './entities/company-ai-settings.entity';
import { AiService } from './ai.service';
import { AiSettingsService } from './ai-settings.service';
import { AiProviderController } from './ai-provider.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([CompanyAiSettings, Company, User]),
    EncryptionModule,
    NotificationsModule,
    EmailModule,
  ],
  controllers: [AiProviderController],
  providers: [AiService, AiSettingsService],
  exports: [AiService],
})
export class AiModule {}
