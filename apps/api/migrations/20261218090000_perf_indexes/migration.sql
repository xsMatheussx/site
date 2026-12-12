-- Índices compostos das consultas quentes (revisão de performance):
-- marketplace ordena por publishedAt e filtra por categoria sempre
-- com status = PUBLISHED; menor oferta ativa por produto é buscada
-- em toda listagem; extrato/pedidos do produtor filtram Sale por
-- produtor e período; avaliação procura pedido pago do produto.
CREATE INDEX "Product_status_publishedAt_idx" ON "Product"("status", "publishedAt");
CREATE INDEX "Product_status_category_idx" ON "Product"("status", "category");
CREATE INDEX "Offer_productId_status_price_idx" ON "Offer"("productId", "status", "price");
CREATE INDEX "Order_productId_status_createdAt_idx" ON "Order"("productId", "status", "createdAt");
CREATE INDEX "Sale_producerId_createdAt_idx" ON "Sale"("producerId", "createdAt");
CREATE INDEX "Sale_productId_createdAt_idx" ON "Sale"("productId", "createdAt");
