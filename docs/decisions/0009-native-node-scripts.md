# 0009 — TypeScript scripts run by Node, without `tsx`

- Date: 3 November 2026
- Status: accepted

## Context

The stack document provides that a script run directly by Node goes through `tsx` or is bundled.
Node 26 natively runs "erasable" TypeScript (type stripping).

## Decision

`scripts/bootstrap.ts`, `rspack.config.ts`, `drizzle.config.ts` and the test configurations are
loaded directly by Node 26, without `tsx`. The code of the Nest apps is still bundled: decorators
and their metadata are not erasable TypeScript.

## Consequences

- One dependency fewer.
- These files keep to the erasable syntax (no `enum`, no `namespace`, no decorators).
