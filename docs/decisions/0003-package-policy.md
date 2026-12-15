# 0003 — Security policy for packages (pnpm 12)

- Date: 3 November 2026
- Status: accepted

## Context

By default, pnpm 12 applies a minimum release age (a version less than 24 hours old is refused),
blocks the install scripts of dependencies, and asks for an approval for the "agent skills" that
some packages provide. It may also add exceptions to `pnpm-workspace.yaml` by itself when a
requested version is too recent.

## Decision

- The minimum age is respected: we take the most recent version that is more than 24 hours old,
  without a permanent `minimumReleaseAgeExclude`. Renovate applies the same delay.
- Every install script is refused (lefthook, msgpackr-extract, esbuild, necord, @scarf/scarf). The
  Git hooks are installed by the `prepare` script of the root.
- The agent skills of the dependencies are refused (drizzle-kit, TanStack Router): no third-party
  instructions in the context of the agents. What is useful to know goes in `AGENTS.md`.
- All these decisions are in the `permissions` block of `pnpm-workspace.yaml`.

## Consequences

- Read the diff of `pnpm-workspace.yaml` again after each `pnpm install`.
- A new dependency with a script or skills fails the install until an explicit decision
  (`pnpm approve-builds`, `pnpm permissions approve`).
