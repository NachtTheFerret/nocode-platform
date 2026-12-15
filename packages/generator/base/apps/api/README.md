# {{APP_NAME}}

An API of the project, in NestJS. Its workflows, functions and events are TypeScript files known by
their suffix (`.workflow.ts`, `.function.ts`, `.event.ts`), in the modules of `src/` that provide
them; the tables are in `packages/db`. The APIs of the project share the database, and each one runs
its own workflows.

To start it, after `pnpm bootstrap` (see the README of the project):

```bash
pnpm turbo run dev --filter={{APP_NAME}}
```

It listens on the `PORT` of its `.env`. As it starts, it applies the pending migrations, then starts
the workflow engine. `/health` checks Postgres and Valkey; `/docs` shows its OpenAPI documentation,
which `pnpm turbo run openapi --filter={{APP_NAME}}` writes to `openapi.json`.

`/admin/v1` is the admin API the no-code tool reads, behind the key `ADMIN_API_KEY` of the `.env`:
its routes are described in `/docs`, under "admin".
