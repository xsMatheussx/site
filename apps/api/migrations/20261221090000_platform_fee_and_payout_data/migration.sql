-- Taxa de plataforma na venda + dados de recebimento no perfil
-- (CPF/CNPJ, endereço e chave Pix obrigatórios para sacar).
-- Migração apenas aditiva: vendas antigas ficam com taxa 0.

-- AlterTable
ALTER TABLE "Profile" ADD COLUMN "legalName" TEXT,
ADD COLUMN "document" TEXT,
ADD COLUMN "birthDate" TIMESTAMP(3),
ADD COLUMN "zipCode" TEXT,
ADD COLUMN "street" TEXT,
ADD COLUMN "addressNumber" TEXT,
ADD COLUMN "complement" TEXT,
ADD COLUMN "neighborhood" TEXT,
ADD COLUMN "city" TEXT,
ADD COLUMN "state" TEXT,
ADD COLUMN "pixKey" TEXT;

-- CreateIndex
CREATE INDEX "Profile_document_idx" ON "Profile"("document");

-- AlterTable
ALTER TABLE "Sale" ADD COLUMN "platformFee" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "producerNet" INTEGER NOT NULL DEFAULT 0;
