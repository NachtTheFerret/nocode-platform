# 0004 — Dependencies of the apps bundled by Rspack

- Date: 3 November 2026
- Status: accepted

## Context

The Nest apps are bundled by Rspack: the code of the `@repo/*` packages goes into the bundle, and
the rest of `node_modules` stays external. With pnpm, once it is in the bundle, the code of
`@repo/queue` resolves its imports (`bullmq`, `ioredis`) from the folder of the app, where they are
visible only if the app declares them itself.

## Decision

- A bundled app declares, besides its own dependencies, each external dependency of the `@repo/*`
  packages it imports.
- `@repo/rspack-config` fails the build if an external import is not a dependency of the app, with a
  message that names the package.

## Consequences

- A few dependencies are duplicated between packages and apps; the catalog guarantees a single
  version.
- A missing dependency breaks the build instead of breaking the start in production.
