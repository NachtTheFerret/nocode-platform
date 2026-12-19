# The tool in one image (ADR 0021): Caddy, the API, the executor, Postgres and Valkey, which a
# small supervisor starts. From the root of the repository:
#   docker build -t nocode .
#   docker run -d --name nocode --restart unless-stopped -p 80:80 -p 443:443 -v nocode-data:/data nocode
# The versions are those of the stack: Node, Valkey and Caddy come from their official images.
FROM node:26.13.0-slim AS node
FROM valkey/valkey:9.1.3 AS valkey
FROM caddy:2.11.7-alpine AS caddy
FROM ghcr.io/astral-sh/uv:0.14.0 AS uv

FROM node AS base
# Corepack no longer ships with Node 25+, so pnpm is installed explicitly.
RUN npm install --global pnpm@12.16.1 turbo@2.11.10
ENV TURBO_TELEMETRY_DISABLED=1

FROM base AS prune
WORKDIR /repo
COPY . .
RUN turbo prune @repo/api @repo/web @repo/executor --docker

FROM base AS build
WORKDIR /repo
COPY --from=prune /repo/out/json/ .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts --store-dir /pnpm/store
# The packages of the image need only the lockfile: a change of code builds them no more.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm deploy --filter=@repo/api --prod --ignore-scripts --store-dir /pnpm/store /prod/api \
    && pnpm deploy --filter=@repo/executor --prod --ignore-scripts --store-dir /pnpm/store /prod/executor
COPY --from=prune /repo/out/full/ .
RUN pnpm turbo run build --filter=@repo/api --filter=@repo/web --filter=@repo/executor

FROM postgres:18.6
# git runs every action on the repositories, its certificates let it reach https remotes; tini
# is process 1 and reaps the orphans; setcap lets Caddy bind ports 80 and 443 without root;
# Node needs libatomic. Python runs the applications of the kinds written in it (ADR 0032).
RUN apt-get update \
    && apt-get install --yes --no-install-recommends \
      git ca-certificates tini libcap2-bin libatomic1 python3 \
    && rm -rf /var/lib/apt/lists/*

# Node and npm, then pnpm, which installs and checks the projects at the version they ask for.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && npm install --global pnpm@12.16.1 \
    && npm cache clean --force
COPY --from=valkey /usr/local/bin/valkey-server /usr/local/bin/valkey-cli /usr/local/bin/
COPY --from=caddy /usr/bin/caddy /usr/bin/caddy
# uv installs and runs the Python projects. It takes the Python of the image, never one it would
# download as a project's user at each deploy.
COPY --from=uv /uv /uvx /usr/local/bin/
ENV UV_PYTHON_PREFERENCE=only-system UV_PYTHON_DOWNLOADS=never
RUN setcap cap_net_bind_service=+ep /usr/bin/caddy \
    && node --version && pnpm --version && valkey-server --version && caddy version \
    && python3 --version && uv --version

# The users of the services. Their numbers are fixed, out of the range of the projects' users
# (system users, below 1000): the files of the volume keep their owner from one image to the next.
RUN for entry in nocode:1100 caddy:1101 valkey:1102; do \
      name="${entry%%:*}"; id="${entry##*:}"; \
      groupadd --gid "$id" "$name" \
      && useradd --uid "$id" --gid "$id" --no-create-home --home-dir /nonexistent \
        --shell /usr/sbin/nologin "$name"; \
    done

# Owned by root: the services read their code, never write it.
COPY --from=build /prod/api/package.json /app/api/
COPY --from=build /prod/api/node_modules /app/api/node_modules
COPY --from=build /repo/apps/api/dist /app/api/dist
COPY --from=build /prod/executor/package.json /app/executor/
COPY --from=build /prod/executor/node_modules /app/executor/node_modules
COPY --from=build /repo/apps/executor/dist /app/executor/dist
COPY --from=build /repo/apps/web/dist /srv
COPY LICENSE LICENSING.md /app/
COPY apps/web/Caddyfile /etc/caddy/Caddyfile
# Node runs the supervisor as it is: it has no dependency.
COPY apps/supervisor/package.json /app/supervisor/
COPY apps/supervisor/src /app/supervisor/src

ENV NODE_ENV=production
# All the data: the database, Valkey, the repositories of the projects, the certificates and the
# secrets. The only thing to back up.
VOLUME /data
EXPOSE 80 443
# The API answers once it reached its database and Valkey; it migrates first, which may be long.
HEALTHCHECK --interval=10s --timeout=5s --start-period=5m --retries=5 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
STOPSIGNAL SIGTERM
ENTRYPOINT ["tini", "--"]
CMD ["node", "/app/supervisor/src/main.ts"]
