# syntax=docker/dockerfile:1.7
FROM oven/bun:1 AS base
WORKDIR /app

FROM base AS development-dependencies-env
COPY package.json bun.lock bunfig.toml ./
RUN --mount=type=secret,id=npmrc,target=/root/.npmrc,required=false \
    bun install --frozen-lockfile

FROM base AS production-dependencies-env
COPY package.json bun.lock bunfig.toml ./
RUN --mount=type=secret,id=npmrc,target=/root/.npmrc,required=false \
    bun install --production --frozen-lockfile

FROM base AS build-env
COPY . .
COPY --from=development-dependencies-env /app/node_modules ./node_modules
RUN bun run build

FROM base
COPY . .
COPY --from=production-dependencies-env /app/node_modules ./node_modules
COPY --from=build-env /app/build ./build
HEALTHCHECK --interval=10s --timeout=4s --retries=3 --start-period=15s \
  CMD bun -e "fetch('http://127.0.0.1:'+(process.env.PORT||'3000')+'/healthcheck',{signal:AbortSignal.timeout(3000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["sh", "scripts/start.sh"]
