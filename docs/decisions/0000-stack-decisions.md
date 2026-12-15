# Monorepo template — stack decisions

Nov 2, 2026

The starting document. The ADRs that follow specify or replace some of its points (scripts without
`tsx`, infrastructure in CI, services of the features, updates through `pnpm features`): where they
differ, they prevail.

## Overview

The template is a pnpm + Turborepo monorepo, duplicated for each new project. It delivers a NestJS
API, a React SPA and a Discord bot, connected by PostgreSQL and a Valkey + BullMQ bus.

| Area              | Choice                                                                               |
| ----------------- | ------------------------------------------------------------------------------------ |
| Format            | Template duplicated per project (GitHub template repository)                         |
| Runtime           | Node.js 26 (LTS)                                                                     |
| Packages          | pnpm 12 + catalogs                                                                   |
| Orchestration     | Turborepo 2                                                                          |
| Language          | TypeScript 7 + a TypeScript 6 alias for the tools                                    |
| Build             | Just-in-Time packages · Nest CLI + Rspack · Vite 8                                   |
| Lint / format     | type-aware oxlint · oxfmt                                                            |
| Tests             | Vitest 5 · Vitest Browser Mode · Playwright                                          |
| API               | NestJS 12 (Express) · Zod through Standard Schema · OpenAPI                          |
| Front end         | React SPA · TanStack Router, Query, Form · orval · Tailwind v4 + shadcn/ui (Base UI) |
| Bot               | Necord 7 · discord.js v14                                                            |
| Data              | PostgreSQL 18 · Drizzle 1.0 RC · Valkey + BullMQ                                     |
| Settings and logs | t3-env · nestjs-pino v5 · @nestjs/terminus                                           |
| Delivery          | Docker (turbo prune) · GitHub Actions · prod compose + Caddy                         |
| Tooling           | turbo gen · Renovate · ADR + AGENTS.md                                               |

The browser goes through Caddy to reach the API; the bot reads Postgres with a read-only role and
exchanges jobs with the API through Valkey.

## Foundations

Node and pnpm are pinned in the repository: each duplicated project automatically gets the same
versions.

- **Node.js 26**: LTS since 28 October 2026, supported until 30 April 2029. Pinned through
  `devEngines.runtime`; pnpm downloads the version and records it in the lockfile with its checksum.
- **pnpm 12**: rewritten in Rust, same lockfile as pnpm 11. `packageManager` pinned, catalogs for a
  single version per dependency. An unknown key in `pnpm-workspace.yaml` becomes an error.
- **Turborepo 2**: orchestration and cache of the tasks. No remote cache to start with.
- **TypeScript 7 + TS 6 alias**: `tsc` is the native TS 7 compiler and is authoritative. The tools
  that import the compiler API (the Nest CLI…) bring their own TS 6; the alias gives `tsc6` at the
  root.

```json
"devDependencies": {
  "@typescript/native": "npm:typescript@^7.0.2",
  "typescript": "npm:@typescript/typescript6@^6.0.2"
}
```

The alias will go when the tools concerned have adopted TypeScript 7.1 (stable API).

## Build and TypeScript configuration

All the code is bundled: the internal packages expose their TypeScript source, and each app compiles
it with its own bundler.

| Target                 | Build tool                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------------- |
| `apps/web`             | Vite 8 (Rolldown), React plugin v6 based on Oxc                                                      |
| `apps/api`, `apps/bot` | Nest CLI 12, Rspack builder (SWC): bundles the `@repo/*`, leaves the rest of `node_modules` external |
| `packages/*`           | Just-in-Time: `exports` points at `src/*.ts`, no build step                                          |

- Presets in `tooling/tsconfig` (`@repo/tsconfig`): `base`, `nest`, `react-vite`, `library`.
- `module: "preserve"` + `moduleResolution: "bundler"`: imports without an extension. A script run
  directly by Node goes through `tsx` or is bundled.
- `strict` + `noUncheckedIndexedAccess` + `noImplicitOverride` + `noFallthroughCasesInSwitch`.
- Aliases internal to an app: subpath imports `#src/*` declared in the `imports` field of
  `package.json`.
- Required by the choices above: `isolatedModules`, decorators (`experimentalDecorators`,
  `emitDecoratorMetadata`) in the `nest` preset only, explicit `types` and `rootDir` (TS 7
  defaults), `noEmit` everywhere.

## Quality: lint, format, tests

The quality tooling relies on the Oxc ecosystem and Vitest, with Playwright for the browser.

- **oxlint** in type-aware mode, configured at the root. Missing ESLint plugins go through its JS
  plugins if needed.
- **oxfmt**: sorting of imports and Tailwind classes built in. Prettier stays the fallback. A single
  VS Code extension (Oxc) covers both.
- **Vitest 5**: unit and integration tests everywhere, HTTP e2e of the API with supertest.
- **Vitest Browser Mode** (Playwright provider) for the React components.
- **Playwright** in `apps/e2e`, with a smoke test: the page loads and calls the API.
- Type checking in CI: `tsc --noEmit` (TS 7) stays the reference.

## Structure of the repository

Three folders: `apps/` for what is deployed, `packages/` for shared code, `tooling/` for the
configuration and the generators.

```
.
├── apps/
│   ├── api/          NestJS 12
│   ├── web/          React + Vite 8
│   ├── bot/          Necord
│   └── e2e/          Playwright
├── packages/
│   ├── schemas/      shared Zod schemas (browser + Node)
│   ├── env/          common t3-env blocks
│   ├── logger/       shared Pino configuration
│   ├── db/           Drizzle: schema, client, migrations
│   └── queue/        BullMQ jobs typed by their Zod schema
├── tooling/
│   ├── tsconfig/     TypeScript presets
│   └── generators/   turbo gen (package, nest-app, vite-app)
├── docker/           dev compose (Postgres, Valkey)
├── docs/decisions/   ADRs
├── AGENTS.md · README.md
├── oxlint.config.ts · .oxfmtrc.json · turbo.json
├── pnpm-workspace.yaml   workspaces + catalogs
└── package.json          devEngines Node 26, packageManager pnpm 12
```

- Scope `@repo/*` for every internal package: nothing to rename when duplicating.
- One package per responsibility: the code reserved to Node (`env`, `logger`, `db`, `queue`) is
  separate from the code usable in the browser (`schemas`).
- The shared base configurations (Vitest, Rspack) also live in `tooling/`.

## HTTP API

NestJS 12 in ESM on Express, with shared Zod schemas that validate the requests and feed the OpenAPI
documentation.

- **Express adapter** (native graceful shutdown in Nest 12). Moving to Fastify takes one line in
  `main.ts`.
- **Validation**: `@Body({ schema })`, `@Query()`, `@Param()` with the Zod schemas of
  `@repo/schemas`; `StandardSchemaSerializerInterceptor` for the responses.
- **OpenAPI**: `@nestjs/swagger` 12 with `standardSchemaConverter` + `zod-openapi`. A Turbo task
  produces `openapi.json`, then the front end generates its client again: a changed route breaks the
  compilation of the front end.
- **Security included** (Nest 12.1): cookies, CSRF protection, security headers.
- **Health**: `@nestjs/terminus` endpoints (Postgres, Valkey).

## Front end

A React SPA (no server rendering), built on the TanStack family and served statically by Caddy.

- **TanStack Router**: file-based routes through the Vite plugin, typed parameters and search
  params.
- **orval** in `fetch` mode: TanStack Query hooks and MSW handlers generated from `openapi.json`.
- **Tailwind v4 + shadcn/ui** on Base UI (the current default of shadcn).
- **TanStack Form** with Zod schemas through Standard Schema: those of `@repo/schemas` for the data
  the API checks too (`apps/web` depends on it from the first form of that kind; those of Better
  Auth stay in their page).
- No global state library by default: TanStack Query carries the server data, the URL the navigation
  state. Zustand case by case.

## Discord bot and event bus

The bot is a Nest app like the API, and the two communicate through a BullMQ bus on Valkey.

- **Necord 7** (ESM) on **discord.js v14**; v15 is still a pre-release. The `development` option
  limits the commands to one server during development.
- The bot reuses the tooling of the API (Nest CLI + Rspack, `nest` preset, Vitest) and can share
  business Nest modules.
- **`@repo/queue`**: `defineJob(name, schema)` gives each kind of job its queue and its Zod schema,
  so that the API and the bot speak the same language.
- **Flow**: every write the bot asks for becomes a job handled by the API; the notifications from
  the API to the bot (a setting changed from the front end, for example) are jobs consumed by the
  bot.

## Data

PostgreSQL 18 with Drizzle, Valkey for the bus, and a single app that writes to the database: the
API.

- **PostgreSQL 18**. Version 19 is due on 19 November 2026; we will move to it by changing the tag
  of the Docker image once it has proved itself.
- **Drizzle 1.0 RC** (`@rc` channel, ORM and kit together), exact version pinned in the catalog.
  Relations through `defineRelations()`. Move to the final 1.0 as soon as it is out.
- **Valkey** (BSD 3-Clause licence) for BullMQ.

| Postgres role | Used by    | Rights                     |
| ------------- | ---------- | -------------------------- |
| `app_rw`      | `apps/api` | Read and write, migrations |
| `app_ro`      | `apps/bot` | Read only                  |

The bot reads the database directly to answer commands quickly; every write goes through a job
handled by the API. The names of the roles are indicative.

## Environment, logs, health

Each app validates its variables as it starts, and only sees its own secrets.

- **t3-env** (`@t3-oss/env-core`): each package exports its block of variables (`@repo/db`,
  `@repo/queue`…), each app composes them with `extends`. Prefix `VITE_` on the front end. On the
  Nest side, a small provider exposes the validated object for injection and tests.
- **One `.env` per app** + a versioned `.env.example` beside it. Loaded natively by Node
  (`--env-file`), without dotenv.
- The variables each task uses are declared in `turbo.json`, so that the cache stays reliable.
- **Logs**: Pino through `nestjs-pino` v5 (Nest 12.0.2+, pino 10, pino-http 11), shared
  configuration in `@repo/logger`.
- **Health**: `@nestjs/terminus` for Postgres, Valkey and the Discord connection of the bot.
  OpenTelemetry will be added per project, when the traffic justifies it.

## Docker, CI, deployment

Docker serves the infrastructure in development and each app in production; GitHub Actions checks
everything on each PR.

- **Dev**: Docker Compose for Postgres and Valkey only; the apps run natively with `turbo dev`.
- **Images**: one Dockerfile per app, multi-stage, `turbo prune --docker` then `pnpm deploy`, base
  `node:26-slim`, non-root user. The front end is served by Caddy.
- pnpm is installed explicitly: Corepack has not shipped with Node since version 25.
- **GitHub Actions CI**: install with a cache, then
  `turbo run lint typecheck test build --affected`, then Playwright with Postgres and Valkey as
  services.
- No remote Turbo cache to start with; the procedure for plugging in a self-hosted one will be
  documented.
- **Deployment**: an example `docker-compose.prod.yml` + Caddy as a reverse proxy (automatic HTTPS).
  Reusable as is by a tool like Coolify or Dokploy.

## Generators, duplication, maintenance

A new project starts in two commands, and each project can later get the improvements of the
template.

- **`turbo gen` generators** in `tooling/generators`: `package` (Just-in-Time), `nest-app` (Rspack,
  Vitest, env, Pino, health, Dockerfile), `vite-app` (React SPA + TanStack). Their configuration has
  no ESM dependency, which `turbo gen` does not support.
- **New project**: the "Use this template" button on GitHub, then `pnpm bootstrap`. The script
  renames the project (root, Docker project, database), creates the `.env` files with generated
  secrets, starts Postgres and Valkey and runs the migrations.
- **Improvements of the template**: each project keeps a Git remote `template`; an improvement is
  taken case by case (cherry-pick or merge). Documented procedure.
- **Dependencies**: Renovate, with a "toolchain" group (oxlint, oxfmt, TypeScript, Vite) and the
  major versions in separate PRs.
- **Documentation**: a README at the root (quick start) and per app/package, `docs/decisions/`
  filled in with the decisions of this document, `AGENTS.md` at the root and a `CLAUDE.md` link to
  it.

## Open points

Five technical checks to do during the scaffold, and two subjects never settled.

**To validate during the scaffold**

- [ ] Required dependencies (peer deps) of Necord 7 with Nest 12.
- [ ] Vitest tests of the Nest modules: is the native support of decorator metadata in Vite 8
      enough, or is `unplugin-swc` needed?
- [ ] Rspack configuration: bundle the `@repo/*`, leave the rest external.
- [ ] Read-only Postgres role for the bot.
- [ ] Drizzle: pin the exact RC of the ORM and the kit.

**Not settled**

- Git hooks: lefthook proposed at the start, never discussed.
- Shared VS Code settings: `.vscode/settings.json` and recommended extensions.

**To watch**

- TypeScript 7.1 (stable API): remove the TS 6 alias.
- Final Drizzle 1.0.
- PostgreSQL 19.
- Vite+: reconsider the all-in-one approach when it has matured.

## Build plan

Eight phases, each ended by a green CI and a clean commit before moving on to the next.

1. **Root base**: pnpm 12, catalogs, `devEngines` Node 26, Turborepo, TS 7 + alias, oxlint, oxfmt.
2. **Base configurations and packages**: `tooling/tsconfig`, `@repo/schemas`, `@repo/env`,
   `@repo/logger`.
3. **Dev infrastructure and data**: Postgres + Valkey compose, `@repo/db` (Drizzle, roles),
   `@repo/queue`.
4. **`apps/api`**: health, a shared schema, OpenAPI, a test, Dockerfile.
5. **`apps/web`**: router, orval client, shadcn/ui, a form, a Browser Mode test, Dockerfile.
6. **`apps/bot`**: Necord, a read command, a write through a job, Dockerfile.
7. **End to end and delivery**: `apps/e2e`, GitHub Actions CI, `docker-compose.prod.yml` + Caddy.
8. **Tooling of the template**: generators, `pnpm bootstrap`, Renovate, README, ADRs, `AGENTS.md`.

## Sources

- [Node.js: support schedule](https://ecorpit.com/nodejs-development-company/)
- [pnpm 12](https://ecosistemastartup.com/pnpm-12-0-reescrito-en-rust-installs-2-3x-mas-rapidas/) ·
  [pnpm: catalogs](https://pnpm.io/11.x/catalogs)
- [TypeScript 7 (Visual Studio Magazine)](https://visualstudiomagazine.com/articles/2026/07/08/typescript-7-arrives-to-rock-vs-code-with-go-powered-speed.aspx)
  ·
  [TypeScript 7.1 Beta](https://www.digitalapplied.com/blog/typescript-7-1-beta-whats-new-what-to-test)
- [Vite 8](https://vite.dev/blog/announcing-vite8.html) ·
  [Vite+ 1.0](https://github.com/voidzero-dev/vite-plus/releases/tag/v1.0.0)
- [Oxlint: type-aware linting](https://oxc.rs/docs/guide/usage/linter/type-aware.html) ·
  [Oxfmt Beta](https://oxc.rs/blog/2026-02-24-oxfmt-beta)
- [NestJS 12](https://github.com/nestjs/nest/releases/tag/v12.0.0) ·
  [@nestjs/swagger 12](https://github.com/nestjs/swagger/releases/tag/12.0.0) ·
  [Nest CLI 12](https://github.com/nestjs/nest-cli/releases/tag/12.0.0)
- [Turborepo: Internal Packages](https://turborepo.dev/docs/core-concepts/internal-packages) ·
  [Turborepo: generators](https://turborepo.dev/docs/guides/generating-code)
- [Necord: releases](https://github.com/necordjs/necord/releases) ·
  [discord.js: v15](https://discordjs.guide/v15)
- [Drizzle: upgrade to v1](https://orm.drizzle.team/docs/upgrade-v1) ·
  [PostgreSQL 19 RC 1](https://www.postgresql.org/about/news/postgresql-19-rc-1-released-3409/)
- [Valkey vs Redis](https://oneuptime.com/blog/post/2026-03-31-redis-redis-vs-valkey-understanding-the-fork/view)
- [t3-env: Standard Schema](https://env.t3.gg/docs/standard-schema) ·
  [nestjs-pino](https://www.npmjs.com/package/nestjs-pino)
- [Corepack removed from Node 25](https://nodejs.org/dist/latest/docs/api/corepack.html) ·
  [Docker with turbo prune](https://computingforgeeks.com/turborepo-docker-builds-turbo-prune/)
- [Renovate vs Dependabot and pnpm catalogs](https://github.com/kin0992/dev-toolkit/pull/44) ·
  [AGENTS.md](https://www.tembo.io/blog/agents-md)
