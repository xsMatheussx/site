-- Notificações internas: link do painel + metadata do evento e índice
-- para listar não-lidas do usuário em ordem cronológica.
ALTER TABLE "Notification" ADD COLUMN "link" TEXT;
ALTER TABLE "Notification" ADD COLUMN "metadata" JSONB;

DROP INDEX IF EXISTS "Notification_userId_idx";
CREATE INDEX "Notification_userId_readAt_createdAt_idx" ON "Notification"("userId", "readAt", "createdAt");
