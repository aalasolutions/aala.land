import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UsersService } from './users.service';
import { UsersController } from './users.controller';
import { User } from './entities/user.entity';
import { Company } from '../companies/entities/company.entity';
import { EmailModule } from '../email/email.module';
import { BillingModule } from '../billing/billing.module';
import { UserReassignmentService } from './reassignment/user-reassignment.service';
import { StrandedWhatsappRowsCron } from './reassignment/stranded-whatsapp-rows.cron';
import { WhatsappModule } from '../whatsapp/whatsapp.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { RecordHistoryModule } from '../record-history/record-history.module';
import { RefreshToken } from '../auth/entities/refresh-token.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([User, Company, RefreshToken]),
    EmailModule,
    BillingModule,
    WhatsappModule,
    NotificationsModule,
    RecordHistoryModule,
  ],
  controllers: [UsersController],
  providers: [UsersService, UserReassignmentService, StrandedWhatsappRowsCron],
  exports: [UsersService],
})
export class UsersModule {}
