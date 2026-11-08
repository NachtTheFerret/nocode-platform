# Build from the repository root: docker build -f apps/web/Dockerfile .
FROM node:26.13.0-slim AS base
# Corepack no longer ships with Node 25+, so pnpm is installed explicitly.
RUN npm install --global pnpm@12.16.1 turbo@2.11.10
ENV TURBO_TELEMETRY_DISABLED=1

FROM base AS prune
WORKDIR /repo
COPY . .
RUN turbo prune @repo/web --docker

FROM base AS build
WORKDIR /repo
COPY --from=prune /repo/out/json/ .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts --store-dir /pnpm/store
COPY --from=prune /repo/out/full/ .
RUN pnpm turbo run build --filter=@repo/web

FROM caddy:2.11.7-alpine
# The caddy binary can bind ports 80 and 443 without root.
RUN adduser -D -H caddy && chown -R caddy:caddy /data /config
COPY apps/web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /repo/apps/web/dist /srv
USER caddy
EXPOSE 8080
