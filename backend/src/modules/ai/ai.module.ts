import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Company } from '../companies/entities/company.entity';
import { User } from '../users/entities/user.entity';
import { EncryptionModule } from '../encryption/encryption.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { EmailModule } from '../email/email.module';
import { CompanyAiSettings } from './entities/company-ai-settings.entity';
import { AiChatSummary } from './entities/ai-chat-summary.entity';
import { AiService } from './ai.service';
import { AiSettingsService } from './ai-settings.service';
import { AiChatSummaryService } from './ai-chat-summary.service';
import { AiProviderController } from './ai-provider.controller';

// Channel-neutral AI state shared by every messaging channel.
@Module({
  imports: [
    TypeOrmModule.forFeature([CompanyAiSettings, Company, User, AiChatSummary]),
    EncryptionModule,
    NotificationsModule,
    EmailModule,
  ],
  controllers: [AiProviderController],
  providers: [AiService, AiSettingsService, AiChatSummaryService],
  exports: [AiService, AiChatSummaryService],
})
export class AiModule {}
