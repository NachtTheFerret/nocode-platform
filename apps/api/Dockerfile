# Build from the repository root: docker build -f apps/api/Dockerfile .
FROM node:26.13.0-slim AS base
# Corepack no longer ships with Node 25+, so pnpm is installed explicitly.
RUN npm install --global pnpm@12.16.1 turbo@2.11.10
ENV TURBO_TELEMETRY_DISABLED=1

FROM base AS prune
WORKDIR /repo
COPY . .
RUN turbo prune @repo/api --docker

FROM base AS build
WORKDIR /repo
COPY --from=prune /repo/out/json/ .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts --store-dir /pnpm/store
# The packages of the image need only the lockfile: a change of code builds them no more.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm deploy --filter=@repo/api --prod --ignore-scripts --store-dir /pnpm/store /prod/app
COPY --from=prune /repo/out/full/ .
RUN pnpm turbo run build --filter=@repo/api

FROM node:26.13.0-slim
# Every interface of the container: Caddy reaches it over the network of the stack, which
# publishes no port of the API. Outside a container the API listens on 127.0.0.1.
ENV NODE_ENV=production HOST=0.0.0.0
WORKDIR /app
# Owned by root: the app reads its code, never writes it.
COPY --from=build /prod/app/package.json ./
COPY --from=build /prod/app/node_modules ./node_modules
COPY --from=build /repo/apps/api/dist ./dist
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
