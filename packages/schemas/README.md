# @repo/schemas

Zod schemas shared between the browser and Node: they validate the requests of the API, the forms that
send them (`apps/web` depends on this package as soon as it has one) and, with `queue`, the jobs. The
`.meta({ id })` of a schema gives its name to the OpenAPI component. No `node` types: this package must
stay usable in the browser.

One file per subject, exported again by `src/index.ts`.
