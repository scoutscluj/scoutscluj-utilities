import { Module } from '@nestjs/common';
import { ActivitiesModule } from '../activities/activities.module';
import { RegistrationModule } from '../activity-registrations/registration.module';
import { AdultDocumentsModule } from '../adult-documents/adult-documents.module';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { CalendarsModule } from '../calendars/calendars.module';
import { FinanceModule } from '../finance/finance.module';
import { InventoryModule } from '../inventory/inventory.module';
import { KitchenModule } from '../kitchen/kitchen.module';
import { MembersModule } from '../members/members.module';
import { MembershipModule } from '../membership/membership.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ParentalConsentModule } from '../parental-consent/parental-consent.module';
import { PersonalObjectivesModule } from '../personal-objectives/personal-objectives.module';
import { UsersModule } from '../users/users.module';
import { McpController } from './mcp.controller';
import { McpAccess } from './mcp-access';
import { McpOAuth } from './mcp-oauth';
import { McpOperations } from './mcp-operations';
import { FinanceTools } from './finance-tools';
import { MemberTools } from './member-tools';
import { ActivityTools } from './activity-tools';
import { LogisticsTools } from './logistics-tools';

@Module({
  imports: [
    AuthModule,
    UsersModule,
    AuditModule,
    ActivitiesModule,
    RegistrationModule,
    AdultDocumentsModule,
    CalendarsModule,
    FinanceModule,
    InventoryModule,
    KitchenModule,
    MembersModule,
    MembershipModule,
    NotificationsModule,
    ParentalConsentModule,
    PersonalObjectivesModule,
  ],
  controllers: [McpController],
  providers: [
    McpAccess,
    McpOAuth,
    McpOperations,
    FinanceTools,
    MemberTools,
    ActivityTools,
    LogisticsTools,
  ],
})
export class McpModule {}
