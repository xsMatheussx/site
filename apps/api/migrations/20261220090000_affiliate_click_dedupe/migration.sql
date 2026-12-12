-- Dedupe antifraude de clique de afiliado: hash com sal de IP+UA,
-- sem guardar IP cru. Cliques antigos ficam com visitorHash nulo.
ALTER TABLE "AffiliateClick" ADD COLUMN "visitorHash" TEXT;
CREATE INDEX "AffiliateClick_linkId_visitorHash_createdAt_idx" ON "AffiliateClick"("linkId", "visitorHash", "createdAt");
