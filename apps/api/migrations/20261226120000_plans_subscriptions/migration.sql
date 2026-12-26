-- SaaS Fase 1: planos configuráveis, assinatura por organização e
-- faturas. Preços/limites do seed abaixo são valores iniciais
-- editáveis pelo admin (CRUD /admin/plans), não constantes do código.
CREATE TYPE "BillingInterval" AS ENUM ('MONTHLY', 'YEARLY');
CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELED', 'EXPIRED');
CREATE TYPE "SubscriptionInvoiceStatus" AS ENUM ('PENDING', 'PAID', 'FAILED', 'VOID');
CREATE TYPE "SubscriptionInvoiceKind" AS ENUM ('INITIAL', 'RENEWAL', 'PRORATION');

CREATE TABLE "Plan" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "priceMonthlyCents" INTEGER NOT NULL DEFAULT 0,
    "priceYearlyCents" INTEGER,
    "currency" TEXT NOT NULL DEFAULT 'BRL',
    "maxProducts" INTEGER,
    "maxAffiliates" INTEGER,
    "maxSalesPerMonth" INTEGER,
    "reportsAccess" BOOLEAN NOT NULL DEFAULT true,
    "advancedReports" BOOLEAN NOT NULL DEFAULT false,
    "feePixPercent" DOUBLE PRECISION,
    "feePixFixedCents" INTEGER,
    "feeCardPercent" DOUBLE PRECISION,
    "feeCardFixedCents" INTEGER,
    "trialDays" INTEGER NOT NULL DEFAULT 0,
    "isFree" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "isPublic" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Plan_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Subscription" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "pendingPlanId" TEXT,
    "billingInterval" "BillingInterval" NOT NULL DEFAULT 'MONTHLY',
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'ACTIVE',
    "currentPeriodStart" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "currentPeriodEnd" TIMESTAMP(3) NOT NULL,
    "trialEndsAt" TIMESTAMP(3),
    "trialUsedAt" TIMESTAMP(3),
    "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
    "canceledAt" TIMESTAMP(3),
    "graceEndsAt" TIMESTAMP(3),
    "provider" TEXT,
    "providerCustomerId" TEXT,
    "providerSubscriptionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SubscriptionInvoice" (
    "id" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "kind" "SubscriptionInvoiceKind" NOT NULL DEFAULT 'RENEWAL',
    "status" "SubscriptionInvoiceStatus" NOT NULL DEFAULT 'PENDING',
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'BRL',
    "description" TEXT,
    "periodStart" TIMESTAMP(3),
    "periodEnd" TIMESTAMP(3),
    "dueAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paidAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "dedupeKey" TEXT,
    "provider" TEXT,
    "providerInvoiceId" TEXT,
    "providerPaymentId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SubscriptionInvoice_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Plan_slug_key" ON "Plan"("slug");
CREATE INDEX "Plan_active_isPublic_sortOrder_idx" ON "Plan"("active", "isPublic", "sortOrder");
CREATE UNIQUE INDEX "Subscription_organizationId_key" ON "Subscription"("organizationId");
CREATE INDEX "Subscription_status_currentPeriodEnd_idx" ON "Subscription"("status", "currentPeriodEnd");
CREATE INDEX "Subscription_status_trialEndsAt_idx" ON "Subscription"("status", "trialEndsAt");
CREATE INDEX "Subscription_status_graceEndsAt_idx" ON "Subscription"("status", "graceEndsAt");
CREATE UNIQUE INDEX "SubscriptionInvoice_dedupeKey_key" ON "SubscriptionInvoice"("dedupeKey");
CREATE INDEX "SubscriptionInvoice_organizationId_createdAt_idx" ON "SubscriptionInvoice"("organizationId", "createdAt");
CREATE INDEX "SubscriptionInvoice_subscriptionId_status_idx" ON "SubscriptionInvoice"("subscriptionId", "status");
CREATE INDEX "SubscriptionInvoice_status_dueAt_idx" ON "SubscriptionInvoice"("status", "dueAt");

ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_pendingPlanId_fkey" FOREIGN KEY ("pendingPlanId") REFERENCES "Plan"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "SubscriptionInvoice" ADD CONSTRAINT "SubscriptionInvoice_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SubscriptionInvoice" ADD CONSTRAINT "SubscriptionInvoice_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SubscriptionInvoice" ADD CONSTRAINT "SubscriptionInvoice_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Seed inicial de planos (ids fixos = idempotente). Valores de
-- partida para o admin ajustar antes de vender; nada aqui é
-- promessa comercial até o dono validar preço/custo.
INSERT INTO "Plan" ("id","name","slug","description","priceMonthlyCents","priceYearlyCents","currency","maxProducts","maxAffiliates","maxSalesPerMonth","reportsAccess","advancedReports","feePixPercent","feePixFixedCents","feeCardPercent","feeCardFixedCents","trialDays","isFree","active","isPublic","sortOrder","createdAt","updatedAt") VALUES
('plan_free','Gratuito','gratuito','Para começar a vender na TZ Store.',0,0,'BRL',10,25,500,true,false,NULL,NULL,NULL,NULL,0,true,true,true,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('plan_basic','Básico','basico','Para quem já vende com regularidade.',2990,29900,'BRL',50,200,5000,true,false,3.9,149,7.9,149,14,false,true,true,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('plan_pro','Profissional','profissional','Para operações em crescimento, com relatórios avançados e taxa menor.',7990,79900,'BRL',200,1000,25000,true,true,2.9,99,6.9,99,14,false,true,true,2,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
('plan_premium','Premium','premium','Limites liberados e a menor taxa da plataforma.',19990,199900,'BRL',NULL,NULL,NULL,true,true,1.9,99,5.9,99,14,false,true,true,3,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
ON CONFLICT ("slug") DO NOTHING;
