FROM node:24.22.0-bookworm-slim AS base
WORKDIR /app
RUN npm install --global pnpm@11.15.1

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build

# Production dependencies of the API, Worker and database scripts only: the web app and build tools stay out.
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/backend/package.json packages/backend/
COPY packages/contracts/package.json packages/contracts/
COPY packages/database/package.json packages/database/
RUN pnpm install --frozen-lockfile --prod --filter @yfp/api... --filter @yfp/worker...

# Root-owned and read-only to the service user; the services write nothing under /app.
FROM node:24.22.0-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app /app
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/worker/dist apps/worker/dist
COPY --from=build /app/packages/backend/dist packages/backend/dist
COPY --from=build /app/packages/contracts/dist packages/contracts/dist
COPY --from=build /app/packages/database/dist packages/database/dist
COPY --from=build /app/packages/database/migrations packages/database/migrations
USER node
CMD ["node", "apps/api/dist/main.js"]

FROM nginx:1.30.6-alpine AS web
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
