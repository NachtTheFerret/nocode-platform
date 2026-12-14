# Build from the repository root: docker build -f apps/{{APP_NAME}}/Dockerfile .
FROM node:26.13.0-slim AS base
# Corepack no longer ships with Node 25+, so pnpm is installed explicitly.
RUN npm install --global pnpm@12.16.1 turbo@2.11.10
ENV TURBO_TELEMETRY_DISABLED=1

FROM base AS prune
WORKDIR /repo
COPY . .
RUN turbo prune {{APP_NAME}} --docker

FROM base AS build
WORKDIR /repo
COPY --from=prune /repo/out/json/ .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts --store-dir /pnpm/store
# The packages of the image need only the lockfile: a change of code builds them no more.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm deploy --filter={{APP_NAME}} --prod --ignore-scripts --store-dir /pnpm/store /prod/app
COPY --from=prune /repo/out/full/ .
RUN pnpm turbo run build --filter={{APP_NAME}}

FROM node:26.13.0-slim
ENV NODE_ENV=production
# The commit of the code, that the admin API says: docker build --build-arg APP_COMMIT=$(git rev-parse HEAD).
ARG APP_COMMIT=
ENV APP_COMMIT=${APP_COMMIT}
WORKDIR /app
# Owned by root: the app reads its code, never writes it.
COPY --from=build /prod/app/package.json ./
COPY --from=build /prod/app/node_modules ./node_modules
COPY --from=build /repo/apps/{{APP_NAME}}/dist ./dist
USER node
EXPOSE 3000
# The source maps next to the bundle: a stack trace names the files of the project.
CMD ["node", "--enable-source-maps", "dist/main.js"]
