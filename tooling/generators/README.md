# @repo/generators

`turbo gen` generators, defined in `turbo/generators/config.ts` with Handlebars templates:

- `package`: a Just-in-Time package in `packages/`, for Node or universal.
- `nest-app`: a NestJS app in `apps/` (Rspack, Vitest, env, Pino, `/health`, Dockerfile).
- `vite-app`: a React SPA in `apps/` (TanStack Router and Query, Tailwind, Browser Mode, Caddy).

For example `pnpm turbo gen nest-app`, or without questions:
`pnpm turbo gen nest-app --args my-service 3002`, then `pnpm install` and `pnpm bootstrap` (which
writes the `.env` of an app that has one).

The config must import no ESM dependency (a limit of `turbo gen`): only types. The templates are
excluded from oxfmt, which would take them for Handlebars HTML.
