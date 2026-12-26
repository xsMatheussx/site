import { Global, Module } from '@nestjs/common';
import {
  AdminBillingController,
  BillingWebhookController,
  OrganizationBillingController,
  PlansController,
} from './billing.controller';
import { BillingService } from './billing.service';
import { PagarmeRecurringProvider } from './pagarme-recurring.provider';

// Global como Organizations/Mail: limites e taxa por plano são
// consultados por produtos, afiliados, checkout, pagamentos e
// relatórios sem wiring repetido.
@Global()
@Module({
  controllers: [PlansController, OrganizationBillingController, AdminBillingController, BillingWebhookController],
  providers: [BillingService, PagarmeRecurringProvider],
  exports: [BillingService, PagarmeRecurringProvider],
})
export class BillingModule {}
