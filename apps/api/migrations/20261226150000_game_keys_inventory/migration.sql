-- Inventário e entrega de keys de jogos.
-- Key em claro nunca é gravada: ciphertext AES-256-GCM + hash HMAC p/ dedupe.
ALTER TYPE "ProductType" ADD VALUE 'GAME_KEY';

CREATE TYPE "GamePlatform" AS ENUM ('STEAM', 'MICROSOFT_PC');
CREATE TYPE "KeyUnitStatus" AS ENUM ('AVAILABLE', 'RESERVED', 'DELIVERED', 'REVOKED', 'CHARGEBACK');
CREATE TYPE "KeyReservationStatus" AS ENUM ('ACTIVE', 'RELEASED', 'EXPIRED', 'DELIVERED');

ALTER TABLE "Product" ADD COLUMN "platform" "GamePlatform";
ALTER TABLE "Product" ADD COLUMN "lowStockThreshold" INTEGER NOT NULL DEFAULT 5;

CREATE TABLE "KeyUnit" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "platform" "GamePlatform" NOT NULL,
    "keyHash" TEXT NOT NULL,
    "keyCiphertext" TEXT NOT NULL,
    "keyLast4" TEXT NOT NULL,
    "status" "KeyUnitStatus" NOT NULL DEFAULT 'AVAILABLE',
    "batchRef" TEXT,
    "supplierRef" TEXT,
    "reservedOrderId" TEXT,
    "reservedUntil" TIMESTAMP(3),
    "deliveredOrderId" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "KeyUnit_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "KeyReservation" (
    "id" TEXT NOT NULL,
    "keyUnitId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "status" "KeyReservationStatus" NOT NULL DEFAULT 'ACTIVE',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "releasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "KeyReservation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "KeyDelivery" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "saleId" TEXT,
    "keyUnitId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "platform" "GamePlatform" NOT NULL,
    "deliveredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revealedAt" TIMESTAMP(3),
    "revealCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "KeyDelivery_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "KeyUnit_keyHash_key" ON "KeyUnit"("keyHash");
CREATE INDEX "KeyUnit_productId_status_idx" ON "KeyUnit"("productId", "status");
CREATE INDEX "KeyUnit_organizationId_status_idx" ON "KeyUnit"("organizationId", "status");
CREATE INDEX "KeyUnit_status_reservedUntil_idx" ON "KeyUnit"("status", "reservedUntil");
CREATE UNIQUE INDEX "KeyReservation_orderId_key" ON "KeyReservation"("orderId");
CREATE INDEX "KeyReservation_keyUnitId_status_idx" ON "KeyReservation"("keyUnitId", "status");
CREATE INDEX "KeyReservation_status_expiresAt_idx" ON "KeyReservation"("status", "expiresAt");
CREATE UNIQUE INDEX "KeyDelivery_orderId_key" ON "KeyDelivery"("orderId");
CREATE UNIQUE INDEX "KeyDelivery_saleId_key" ON "KeyDelivery"("saleId");
CREATE UNIQUE INDEX "KeyDelivery_keyUnitId_key" ON "KeyDelivery"("keyUnitId");
CREATE INDEX "KeyDelivery_customerId_deliveredAt_idx" ON "KeyDelivery"("customerId", "deliveredAt");
CREATE INDEX "KeyDelivery_productId_deliveredAt_idx" ON "KeyDelivery"("productId", "deliveredAt");

ALTER TABLE "KeyUnit" ADD CONSTRAINT "KeyUnit_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "KeyUnit" ADD CONSTRAINT "KeyUnit_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "KeyReservation" ADD CONSTRAINT "KeyReservation_keyUnitId_fkey" FOREIGN KEY ("keyUnitId") REFERENCES "KeyUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "KeyReservation" ADD CONSTRAINT "KeyReservation_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "KeyDelivery" ADD CONSTRAINT "KeyDelivery_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "KeyDelivery" ADD CONSTRAINT "KeyDelivery_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "KeyDelivery" ADD CONSTRAINT "KeyDelivery_keyUnitId_fkey" FOREIGN KEY ("keyUnitId") REFERENCES "KeyUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "KeyDelivery" ADD CONSTRAINT "KeyDelivery_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "KeyDelivery" ADD CONSTRAINT "KeyDelivery_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
