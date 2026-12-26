-- Fase 2: cobrança recorrente no gateway (Pagar.me).
ALTER TABLE "Plan" ADD COLUMN "providerPlanMonthlyId" TEXT;
ALTER TABLE "Plan" ADD COLUMN "providerPlanYearlyId" TEXT;
ALTER TABLE "Subscription" ADD COLUMN "providerStatus" TEXT;
ALTER TABLE "Subscription" ADD COLUMN "paymentMethod" TEXT;
ALTER TABLE "SubscriptionInvoice" ADD COLUMN "providerStatus" TEXT;
ALTER TABLE "SubscriptionInvoice" ADD COLUMN "checkoutUrl" TEXT;
CREATE INDEX "Subscription_providerSubscriptionId_idx" ON "Subscription"("providerSubscriptionId");
CREATE INDEX "SubscriptionInvoice_providerInvoiceId_idx" ON "SubscriptionInvoice"("providerInvoiceId");
CREATE INDEX "SubscriptionInvoice_providerPaymentId_idx" ON "SubscriptionInvoice"("providerPaymentId");
