# 0008 — Vitest and the Nest decorators, without `unplugin-swc`

- Date: 3 November 2026
- Status: accepted, to be watched

## Context

The dependency injection of Nest relies on the metadata of decorators (`design:paramtypes`). Vitest
transforms the code with Vite 8 (Oxc), not with SWC.

## Decision

No `unplugin-swc`: Vite 8 emits the metadata Nest needs, and the e2e tests of the API pass without
it.

## Consequences

- One dependency and one configuration fewer.
- A counter-test showed that this behaviour does not depend on the tsconfig: the metadata is still
  emitted with `emitDecoratorMetadata: false`. It is a default setting of Vite/Oxc, to be checked
  again at each major update of Vite or Vitest. If the Nest tests start to fail on the injection,
  add `unplugin-swc` in `@repo/vitest-config`.
