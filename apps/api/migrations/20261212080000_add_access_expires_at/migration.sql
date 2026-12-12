-- Expiração opcional de acesso (null = vitalício).
ALTER TABLE "Access" ADD COLUMN "expiresAt" TIMESTAMP(3);
