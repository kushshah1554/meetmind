# One file for the two Node services: `--target api` or `--target worker`.
FROM node:22-slim AS build
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm turbo run build --filter=@meetmind/api --filter=@meetmind/worker
# Production dependencies and built output only, with the workspace packages copied in.
RUN pnpm --filter @meetmind/api deploy --prod --legacy /out/api \
 && pnpm --filter @meetmind/worker deploy --prod --legacy /out/worker

FROM node:22-slim AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/api .
USER node
EXPOSE 4000
# Migrations: `docker compose run --rm api node node_modules/@meetmind/db/dist/migrate.js`
CMD ["node", "dist/index.js"]

FROM node:22-slim AS worker
ENV NODE_ENV=production
# ffmpeg also provides ffprobe.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /out/worker .
USER node
CMD ["node", "dist/index.js"]
