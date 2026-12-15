# 0001 — `skipLibCheck` in the base preset

- Date: 3 November 2026
- Status: accepted

## Context

The declarations of Drizzle 1.0 RC import the types of all its drivers, including optional
dependencies never installed here (`mysql2`, `@electric-sql/pglite`). `tsc` then fails in every
package that imports `drizzle-orm`. The same kind of error had appeared with `thread-stream` (a
dependency of pino) against `@types/node` 26.

## Decision

`skipLibCheck: true` in `tooling/tsconfig/base.json`, as `tsc --init` does.

## Consequences

- Our code is still checked in full; only the inconsistencies inside the `.d.ts` files of the
  dependencies are ignored.
- A broken third-party `.d.ts` no longer blocks the typecheck, but it is no longer reported either.
