# 0016 — Durable workflows

- Date: 9 November 2026
- Status: accepted

## Context

Some processes last a long time or chain several effects: waiting for a payment, trying a failed
call again, reminding a customer three days later. A queue of jobs is not enough: a job that fails
starts again from the beginning, and nothing remembers where it was.

We want to write these processes as a simple function, and have them survive crashes and restarts.

## Decision

An engine written for the template, `@repo/workflow`, delivered as the optional feature `workflow`
([ADR 0012](0012-optional-features.md)). It depends on `queue`.

How to use it is in `packages/workflow/README.md`.

### Execution

- **Replay with memoisation.** Each time a run resumes, the function of the workflow starts again
  from the beginning. The completed steps return their stored result instead of running again.
- **Postgres is the source of truth.** BullMQ, on Valkey, only serves to wake the runs and carries
  no state. If Valkey is emptied, the catch-up task takes everything up again from Postgres.
- **Step keys are paths** (`notify[3].send-mail`), thanks to a `ctx` of its own for each turn of a
  loop and each branch.

### Guarantees

- **At least once** for external effects: each step receives an idempotency key to pass to external
  calls.
- **Exactly once** for database steps: the write, the record of the step and the events emitted go
  in the same transaction.
- **One lease per run**, extended while the worker works. Each write checks in its transaction that
  the lease is still held; otherwise it is given up.
- **A single clock.** The lease, the wake-ups and the delays are compared with `clock_timestamp()`
  on the Postgres side, never with the clock of the worker. `now()` does not suit: it stays fixed at
  the start of the transaction, which may be older than a lease for a long step.

### Events

`waitFor` also sees the events that have arrived since the start of the run, and each event unblocks
only one wait per run. The dispatcher creates the subscribed runs, unblocks the waits and marks the
event as dispatched in one transaction. It is woken by `LISTEN`/`NOTIFY`, with a periodic sweep as a
fallback, because a notification can be lost.

### The tables

The six tables, in the Postgres schema `wf`, live with the engine (`packages/workflow/src/tables`)
and not in `packages/db/src/tables`. `@repo/db` exports them for drizzle-kit: they share the
migrations of the project, and `@repo/db` depends on the engine, never the reverse. The manifest
says so (`ownsTables`), so that `pnpm features delete workflow` asks for confirmation before
dropping them.

### Handling failures

Everything is optional: without settings, a step that fails for good stops the run, and nothing is
undone.

- `onFailure` says what to do with a step that has just failed: stop, or go on with a fallback
  value, memoised, under the status `skipped`.
- `undo` says how to undo a step that succeeded. The `undo`s are memoised steps: a crash in the
  middle of a rollback resumes without undoing anything twice. An `undo` that fails does not stop
  the next ones, and stays visible in the journal.
- `ctx.try` brings `catch` and `finally`, and `ctx.rollback` is used in a `catch`.

A JavaScript `try`/`finally` does not suit: the internal stop of a pause would go through it, and
`finally` would run at each `sleep`. `ctx.try` tells a pause from a failure. A crash never triggers
a rollback: the run resumes.

### In the API

The same code runs in two ways. Triggered by an event or by `engine.trigger`, it is durable. Started
by `engine.runSync`, it runs in the request, without recording anything: `sleep` and `waitFor` are
refused there, and an `undo` in progress is lost if the process dies. `WorkflowError` carries the
HTTP status of a refusal.

`apps/api/src/workflows` provides the engine to the API. `main.ts` starts its roles after the
migrations, and a filter turns `WorkflowError` into an HTTP response. The tests of the API run after
those of the engine, which empty the `wf` tables.

### Out of scope

Parallel branches, sub-workflows, concurrency limits, cancellation, an error handler, cron (BullMQ
already does it), versioning tools and the purge of finished runs.

_On 15 December 2026: the engine of the generated projects runs one run at a time per value when its
workflow asks for it ([ADR 0031](0031-one-run-at-a-time.md))._

## Options set aside

- **DBOS Transact.** A mature library, on Postgres alone. Set aside to keep control of the model of
  the runs and of what we show of it.
- **TanStack Workflow.** A very close API, but still in v0.
- **Temporal, Hatchet, Restate, Inngest, Trigger.dev.** They require a separate server, too heavy
  for each project made from the template.

## Consequences

- The code of a workflow outside its steps runs again each time the run resumes: any effect, date or
  random number must be in a step.
- A step that is not transactional may run several times: its external calls must accept the
  idempotency key.
- A run stays bound to the version of the code that created it. A worker that does not have that
  code leaves it to another: the code of a version must be kept while it has runs.
- Without a purge, the `steps` and `event_occurrences` tables grow indefinitely.
- The torture tests run against a real Postgres and a real Valkey, whose test data they empty
  (`docs/plan-de-tests.md`).
