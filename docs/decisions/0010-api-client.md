# 0010 — Contract between the API and the front end

- Date: 3 November 2026
- Status: accepted

## Context

The front end generates its client with orval from the OpenAPI document of the API, so that a
changed route breaks its compilation.

## Decision

- The `openapi` task of the API produces `apps/api/openapi.json` by starting Nest in `preview` mode
  (without a database or Valkey). The file is not versioned.
- `@repo/api` is a devDependency of `@repo/web`. The `generate` task of the front end depends on
  `^openapi`, and its lint, typecheck, test and build depend on `generate`. In Docker, `turbo prune`
  thus takes the API into the build of the front end.
- The `operationId`s are the names of the controllers' methods: they must be unique in the whole
  API, and they name the hooks (`checkHealth` → `useCheckHealth`).
- The base URL comes from `VITE_API_URL` (t3-env) through the `baseUrl.runtime` option of orval;
  `/api` by default, relayed by Caddy in production and by the Vite proxy in development.
- The client throws an error on any response other than 2xx (`forceSuccessResponse`), and its hooks
  return the body directly. Without that, a 500 error arrives as data whose failure TanStack Query
  does not see, and an API that cannot be reached shows as an empty list (a bug seen in the
  demonstration shop). 4xx errors are not retried.

## Consequences

- The client and the MSW handlers always match the API.
- Building the front end also builds the API.
