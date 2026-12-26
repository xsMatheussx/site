import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { FinanceModule } from './modules/finance/finance.module';
import { CardsModule } from './modules/cards/cards.module';
import { RedisModule } from './modules/redis/redis.module';
import { ObservabilityModule } from './modules/observability/observability.module';
import { AccountModule } from './modules/account/account.module';
import { WebhooksModule } from './modules/webhooks/webhooks.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { OrganizationsModule } from './modules/organizations/organizations.module';
import { BillingModule } from './modules/billing/billing.module';
import { KeysModule } from './modules/keys/keys.module';
import { JobsModule } from './modules/jobs/jobs.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { DashboardsModule } from './modules/dashboards/dashboards.module';
import { AuditContextInterceptor } from './common/audit-context.interceptor';
import { MailModule } from './modules/mail/mail.module';
import { SettingsModule } from './modules/settings/settings.module';
import { ObservabilityCoreModule } from './common/observability/observability-core.module';
import { RequestLoggerInterceptor } from './common/observability/request-logger.interceptor';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './modules/health/health.module';
import { ProductsModule } from './modules/products/products.module';
import { OffersModule } from './modules/offers/offers.module';
import { CouponsModule } from './modules/coupons/coupons.module';
import { ReportsModule } from './modules/reports/reports.module';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { AffiliatesModule } from './modules/affiliates/affiliates.module';
import { CheckoutModule } from './modules/checkout/checkout.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { DeliveryModule } from './modules/delivery/delivery.module';
import { StorageModule } from './modules/storage/storage.module';
import { AdminModule } from './modules/admin/admin.module';
import { ProducerPayoutsModule } from './modules/producer-payouts/producer-payouts.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { EngagementModule } from './modules/engagement/engagement.module';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { DistributedRateLimitGuard } from './common/guards/distributed-rate-limit.guard';
import { RolesGuard } from './common/guards/roles.guard';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true }), MailModule, SettingsModule, ObservabilityCoreModule, DatabaseModule, HealthModule, ProductsModule, OffersModule, CouponsModule, ReportsModule, UsersModule, AuthModule, AffiliatesModule, CheckoutModule, PaymentsModule, DeliveryModule, StorageModule, AdminModule, ProducerPayoutsModule, NotificationsModule, EngagementModule, FinanceModule, CardsModule, RedisModule, ObservabilityModule, AccountModule, WebhooksModule, AnalyticsModule, OrganizationsModule, BillingModule, KeysModule, JobsModule, IntegrationsModule, DashboardsModule],
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: DistributedRateLimitGuard },
    { provide: APP_INTERCEPTOR, useClass: RequestLoggerInterceptor },
    { provide: APP_INTERCEPTOR, useClass: AuditContextInterceptor },
  ],
})
export class AppModule {}
