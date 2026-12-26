-- Pedido multi-item + order bump.
-- Order vira cabeçalho (um pagamento); OrderItem carrega produto,
-- produtor/organização, afiliado e cupom por item (carrinho
-- multi-produtor). Backfill: um item por pedido existente, ligando
-- Sale/Commission/Access/KeyReservation/KeyDelivery ao item.

ALTER TYPE "OrderStatus" ADD VALUE 'PARTIALLY_REFUNDED';
CREATE TYPE "OrderItemStatus" AS ENUM ('PENDING', 'PAID', 'REFUNDED', 'CANCELED');

ALTER TABLE "Order" ADD COLUMN "idempotencyKey" TEXT;
CREATE UNIQUE INDEX "Order_idempotencyKey_key" ON "Order"("idempotencyKey");

CREATE TABLE "OrderItem" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "offerId" TEXT,
    "producerId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "affiliateLinkId" TEXT,
    "couponId" TEXT,
    "couponCode" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unitPrice" INTEGER NOT NULL,
    "subtotal" INTEGER NOT NULL,
    "discount" INTEGER NOT NULL DEFAULT 0,
    "total" INTEGER NOT NULL,
    "isBump" BOOLEAN NOT NULL DEFAULT false,
    "bumpForItemId" TEXT,
    "status" "OrderItemStatus" NOT NULL DEFAULT 'PENDING',
    "refundedAmount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OrderItem_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OrderBump" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "bumpProductId" TEXT NOT NULL,
    "discountPercent" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OrderBump_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OrderBump_productId_key" ON "OrderBump"("productId");
CREATE INDEX "OrderBump_bumpProductId_idx" ON "OrderBump"("bumpProductId");

ALTER TABLE "Sale" ADD COLUMN "orderItemId" TEXT;
ALTER TABLE "Commission" ADD COLUMN "orderItemId" TEXT;
ALTER TABLE "Access" ADD COLUMN "orderItemId" TEXT;
ALTER TABLE "Refund" ADD COLUMN "orderItemId" TEXT;
ALTER TABLE "KeyReservation" ADD COLUMN "orderItemId" TEXT;
ALTER TABLE "KeyDelivery" ADD COLUMN "orderItemId" TEXT;

-- Backfill: um item por pedido existente (quantidade 1, valores do pedido).
INSERT INTO "OrderItem" (
  "id", "orderId", "productId", "offerId", "producerId", "organizationId",
  "affiliateLinkId", "couponId", "couponCode", "quantity", "unitPrice",
  "subtotal", "discount", "total", "isBump", "status", "createdAt", "updatedAt"
)
SELECT
  'item_' || md5(o."id"), o."id", o."productId", o."offerId",
  p."producerId", p."organizationId",
  o."affiliateLinkId", o."couponId", o."couponCode", 1,
  CASE WHEN o."subtotal" > 0 THEN o."subtotal" ELSE o."total" END,
  CASE WHEN o."subtotal" > 0 THEN o."subtotal" ELSE o."total" END,
  o."discount", o."total", false,
  CASE o."status"
    WHEN 'PAID' THEN 'PAID'::"OrderItemStatus"
    WHEN 'REFUNDED' THEN 'REFUNDED'::"OrderItemStatus"
    WHEN 'CANCELED' THEN 'CANCELED'::"OrderItemStatus"
    ELSE 'PENDING'::"OrderItemStatus"
  END,
  o."createdAt", o."updatedAt"
FROM "Order" o
JOIN "Product" p ON p."id" = o."productId";

UPDATE "Sale" s SET "orderItemId" = i."id"
FROM "OrderItem" i WHERE i."orderId" = s."orderId";
UPDATE "Commission" c SET "orderItemId" = i."id"
FROM "OrderItem" i WHERE i."orderId" = c."orderId";
UPDATE "Access" a SET "orderItemId" = i."id"
FROM "OrderItem" i WHERE i."orderId" = a."orderId";
UPDATE "KeyReservation" r SET "orderItemId" = i."id"
FROM "OrderItem" i WHERE i."orderId" = r."orderId";
UPDATE "KeyDelivery" d SET "orderItemId" = i."id"
FROM "OrderItem" i WHERE i."orderId" = d."orderId";

-- Unicidades antigas (um por pedido) viram unicidade por item.
DROP INDEX IF EXISTS "Sale_orderId_key";
DROP INDEX IF EXISTS "Commission_orderId_key";
DROP INDEX IF EXISTS "Access_orderId_key";
DROP INDEX IF EXISTS "KeyReservation_orderId_key";
DROP INDEX IF EXISTS "KeyDelivery_orderId_key";
DROP INDEX IF EXISTS "KeyDelivery_saleId_key";
CREATE UNIQUE INDEX "Sale_orderItemId_key" ON "Sale"("orderItemId");
CREATE UNIQUE INDEX "Commission_orderItemId_key" ON "Commission"("orderItemId");
CREATE UNIQUE INDEX "Access_orderItemId_key" ON "Access"("orderItemId");
CREATE INDEX "Sale_orderId_idx" ON "Sale"("orderId");
CREATE INDEX "Commission_orderId_idx" ON "Commission"("orderId");
CREATE INDEX "Access_orderId_idx" ON "Access"("orderId");
CREATE INDEX "KeyReservation_orderId_status_idx" ON "KeyReservation"("orderId", "status");
CREATE INDEX "KeyReservation_orderItemId_status_idx" ON "KeyReservation"("orderItemId", "status");
CREATE INDEX "KeyDelivery_orderId_idx" ON "KeyDelivery"("orderId");
CREATE INDEX "KeyDelivery_orderItemId_idx" ON "KeyDelivery"("orderItemId");
CREATE INDEX "Refund_orderItemId_idx" ON "Refund"("orderItemId");

CREATE INDEX "OrderItem_orderId_idx" ON "OrderItem"("orderId");
CREATE INDEX "OrderItem_productId_status_createdAt_idx" ON "OrderItem"("productId", "status", "createdAt");
CREATE INDEX "OrderItem_organizationId_createdAt_idx" ON "OrderItem"("organizationId", "createdAt");
CREATE INDEX "OrderItem_producerId_createdAt_idx" ON "OrderItem"("producerId", "createdAt");

ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_orderId_fkey"
  FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_productId_fkey"
  FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_offerId_fkey"
  FOREIGN KEY ("offerId") REFERENCES "Offer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_affiliateLinkId_fkey"
  FOREIGN KEY ("affiliateLinkId") REFERENCES "AffiliateLink"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_couponId_fkey"
  FOREIGN KEY ("couponId") REFERENCES "Coupon"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_bumpForItemId_fkey"
  FOREIGN KEY ("bumpForItemId") REFERENCES "OrderItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "OrderBump" ADD CONSTRAINT "OrderBump_productId_fkey"
  FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrderBump" ADD CONSTRAINT "OrderBump_bumpProductId_fkey"
  FOREIGN KEY ("bumpProductId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Sale" ADD CONSTRAINT "Sale_orderItemId_fkey"
  FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Commission" ADD CONSTRAINT "Commission_orderItemId_fkey"
  FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Access" ADD CONSTRAINT "Access_orderItemId_fkey"
  FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_orderItemId_fkey"
  FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "KeyReservation" ADD CONSTRAINT "KeyReservation_orderItemId_fkey"
  FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "KeyDelivery" ADD CONSTRAINT "KeyDelivery_orderItemId_fkey"
  FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
