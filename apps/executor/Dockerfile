# Build from the repository root: docker build -f apps/executor/Dockerfile .
FROM node:26.13.0-slim AS base
# Corepack no longer ships with Node 25+, so pnpm is installed explicitly.
RUN npm install --global pnpm@12.16.1 turbo@2.11.10
ENV TURBO_TELEMETRY_DISABLED=1

FROM base AS prune
WORKDIR /repo
COPY . .
RUN turbo prune @repo/executor --docker

FROM base AS build
WORKDIR /repo
COPY --from=prune /repo/out/json/ .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts --store-dir /pnpm/store
# The packages of the image need only the lockfile: a change of code builds them no more.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm deploy --filter=@repo/executor --prod --ignore-scripts --store-dir /pnpm/store /prod/app
COPY --from=prune /repo/out/full/ .
RUN pnpm turbo run build --filter=@repo/executor

FROM node:26.13.0-slim
# git runs every action on the repositories; its certificates let it reach https remotes.
RUN apt-get update \
    && apt-get install --yes --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*
# pnpm installs and checks the projects, at the version their packageManager asks for.
RUN npm install --global pnpm@12.16.1
# Every interface of the container: the API reaches it over the network of the stack, which
# publishes no port of the executor. Outside a container it listens on 127.0.0.1.
ENV NODE_ENV=production HOST=0.0.0.0 WORKSPACES_DIR=/workspaces
WORKDIR /app
# Owned by root: the app reads its code, never writes it.
COPY --from=build /prod/app/package.json ./
COPY --from=build /prod/app/node_modules ./node_modules
COPY --from=build /repo/apps/executor/dist ./dist
# As root, with only the capabilities the stack grants it: it makes a system user for each
# project, and runs the commands of a project as that user, in a folder only that user reads.
EXPOSE 3200
CMD ["node", "dist/main.js"]
