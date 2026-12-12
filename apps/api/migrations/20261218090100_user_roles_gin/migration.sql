-- Busca de produtores filtra por papel (array de enum).
CREATE INDEX "User_roles_idx" ON "User" USING GIN ("roles");
