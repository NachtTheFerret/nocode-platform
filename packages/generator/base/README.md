# {{PROJECT_TITLE}}

A TypeScript monorepo: NestJS APIs on PostgreSQL, with their durable workflows.

## Start

You need Node 26, pnpm 12 and Docker.

```bash
pnpm install
pnpm bootstrap
pnpm dev
```

`pnpm bootstrap` writes the `.env` files, with passwords of their own, starts Postgres and Valkey
in Docker, writes the first migration if there is none, then applies the migrations. Run again, it
keeps what exists. The passwords are those of `docker/.env` or, if only that file was deleted, the
ones the applications use to connect to the Postgres in Docker: the roles `app_rw` and `app_ro` of
the database take them again (`docker/postgres/init/03-role-passwords.sh`), and so do the addresses
in the `.env` files that lead to it (`localhost` or `127.0.0.1`). An address that leads to another
Postgres keeps its password.

Each API listens on the `PORT` of its `.env` and serves its OpenAPI documentation on `/docs`. On the
following days, `pnpm infra:up` starts Postgres and Valkey again before `pnpm dev`. They take ports
5432 and 6379: run one project at a time, after `pnpm infra:down` in the other.

## Check

```bash
pnpm format:check
pnpm turbo run lint typecheck test build
```

Once on GitHub, the repository does the same at each push (`.github/workflows/ci.yml`).

## Logs and traces

Each API writes one JSON line per event to its standard output (pino): `level` as a number, `time`
in ISO 8601 UTC, `msg`. Each request opens an OpenTelemetry trace (W3C Trace Context: a
`traceparent` received is continued, and outgoing calls pass it on), and each line written during a
request carries `trace_id`, `span_id` and `trace_flags`. `/health` and the admin API open no trace.

Nothing leaves the API until an `OTEL_*` variable says so. To send traces and logs to an OTLP
collector, in the `.env` of an API:

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
```

`OTEL_SERVICE_NAME` (the id of the application by default), `OTEL_RESOURCE_ATTRIBUTES`,
`OTEL_TRACES_EXPORTER`, `OTEL_LOGS_EXPORTER`, `OTEL_METRICS_EXPORTER` and `OTEL_SDK_DISABLED` follow
the specification. `src/telemetry.ts` starts the SDK before the rest of the API: `src/main.ts`
imports it first, then `src/server.ts`.

The admin API also gives what each API has measured of itself since it started (`/admin/v1/metrics`)
and the end of its logs (`/admin/v1/logs`), in memory.

It also serves the actions of the console on runs (`/admin/v1/runs/:id/cancel`, `pause`, `resume`,
`retry`, `relaunch`) and on workflows (`PUT /admin/v1/workflows/:slug/enabled`, which turns a
workflow off or on). A run in progress finishes its step, then stops before the next one.

## Layout

| Folder                   | Contents                                                                                                  |
| ------------------------ | --------------------------------------------------------------------------------------------------------- |
| `apps/<app>`             | The APIs: one folder per module, with its controller and its workflows                                    |
| `packages/<module>`      | What several APIs use from a module: its events (`src/events`), its blocks written by hand (`src/blocks`) |
| `packages/db`            | The tables (`src/tables`), their migrations and the database client                                       |
| `packages/workflow`      | The engine of the durable workflows: steps, retries, waits, events                                        |
| `packages/queue`         | The connection to Valkey, which wakes the workflows up                                                    |
| `packages/env`, `logger` | The configuration and the logs                                                                            |
| `tooling/`               | The shared configurations of TypeScript, Vitest and Rspack                                                |

The package of a submodule joins its path with hyphens (`orders/shipping` →
`packages/orders-shipping`); what several APIs use from the root goes in `packages/shared`.

To add a table: a file in `packages/db/src/tables`, exported by `schema.ts`, then
`pnpm --filter @repo/db db:generate`. The sample data is in `packages/db/src/seed.ts`: the test mode
of the no-code tool writes it to the development database, or to that of Dev, when it resets it.
