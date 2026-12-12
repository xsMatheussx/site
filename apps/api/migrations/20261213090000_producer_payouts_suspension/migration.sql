-- Payout de produtor (mesma fila manual do afiliado), saque parcial
-- de afiliado e suspensão de usuário pelo admin.
ALTER TABLE "User" ADD COLUMN "suspendedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "suspensionReason" TEXT;

ALTER TABLE "Commission" ADD COLUMN "reservedAmount" INTEGER;

ALTER TABLE "PayoutRequest" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'AFFILIATE';
ALTER TABLE "PayoutRequest" ADD COLUMN "producerId" TEXT;
ALTER TABLE "PayoutRequest" ALTER COLUMN "affiliateId" DROP NOT NULL;

CREATE INDEX "PayoutRequest_producerId_status_idx" ON "PayoutRequest"("producerId", "status");

ALTER TABLE "PayoutRequest" ADD CONSTRAINT "PayoutRequest_producerId_fkey" FOREIGN KEY ("producerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
