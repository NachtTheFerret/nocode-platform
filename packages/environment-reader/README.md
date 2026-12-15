# @repo/environment-reader

A Just-in-Time package: its `exports` point to `src/index.ts`, with no build step. It works in the
browser as in Node (lib `dom`, no `node` types).

What the tool reads from the admin API of an environment (ADR 0017): `AdminReader` (its calls, its
caches, its size limits, the problems of an environment), `EnvironmentReader` (the API that reads the
runs of an environment, its health, what each API describes), `routesOf` (the routes that the OpenAPI
of an API describes). An OpenAPI that refers to one schema many times grows at each level: `routesOf`
resolves at most 200,000 nodes for the whole document, and what is beyond becomes an empty schema
(`{}`), while the route keeps its parameters and its responses.

The caller provides the network: a transport that makes the request `requestOf` describes, and
translates a connection that fails with `connectionError`. The API provides it with undici and its
agents (`apps/api/src/projects/admin-client.ts`), which refuse some addresses. The console provides
it with the `fetch` of the browser for Local, which it reads on the developer's machine with the key
it keeps (`apps/web/src/lib/local/relay.ts`, ADR 0020).

To use it elsewhere: `"@repo/environment-reader": "workspace:*"` in the dependencies. An app bundled
by Rspack must also declare the external dependencies of this package, here `zod` (see
`docs/decisions/0004-dependances-des-apps-bundlees.md`).
