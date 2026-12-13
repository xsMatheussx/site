-- Analytics próprio de visitantes com consentimento (LGPD).
CREATE TYPE "VisitorEventType" AS ENUM ('PAGE_VIEW', 'PRODUCT_VIEW', 'CHECKOUT_START', 'PURCHASE');

CREATE TABLE "VisitorEvent" (
    "id" TEXT NOT NULL,
    "type" "VisitorEventType" NOT NULL,
    "path" TEXT NOT NULL,
    "productSlug" TEXT,
    "referrerHost" TEXT,
    "utmSource" TEXT,
    "utmMedium" TEXT,
    "utmCampaign" TEXT,
    "device" TEXT NOT NULL,
    "visitorHash" TEXT NOT NULL,
    "ipHash" TEXT,
    "consentVersion" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VisitorEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "VisitorEvent_createdAt_idx" ON "VisitorEvent"("createdAt");
CREATE INDEX "VisitorEvent_type_createdAt_idx" ON "VisitorEvent"("type", "createdAt");
CREATE INDEX "VisitorEvent_productSlug_createdAt_idx" ON "VisitorEvent"("productSlug", "createdAt");
