# TZ Store API — imagem de produção (contexto: raiz do monorepo)
FROM node:22-alpine AS build
RUN corepack enable && corepack prepare pnpm@10.15.0 --activate
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/config/package.json packages/config/
COPY packages/ui/package.json packages/ui/
RUN pnpm install --frozen-lockfile --filter @tz/api...
COPY apps/api apps/api
RUN pnpm --filter @tz/api prisma:generate && pnpm --filter @tz/api build

FROM node:22-alpine AS runtime
RUN corepack enable && corepack prepare pnpm@10.15.0 --activate
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/schema.prisma ./apps/api/schema.prisma
COPY --from=build /app/apps/api/migrations ./apps/api/migrations
COPY --from=build /app/apps/api/package.json ./apps/api/package.json
COPY package.json pnpm-workspace.yaml ./
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3001/api/v1/observability/ready || exit 1
# Migrations rodam no deploy (ver docker-compose.prod.yml / DEPLOY.md),
# não a cada subida de réplica.
CMD ["node", "apps/api/dist/main.js"]
