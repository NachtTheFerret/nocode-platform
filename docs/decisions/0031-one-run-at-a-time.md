# 0031. A workflow that runs one run at a time

Date: 15 December 2026. Status: accepted on 15 December 2026 ("Yes, all six", on point K19 of the
third gardening test). Completes ADR 0016, which left the concurrency limits out of scope.

## Context

A booking workflow first reads whether the equipment is free, decides, then writes the booking. Two
requests sent together both read "free", and both write (K19). Nothing says so to the person who
builds the workflow, and no try by hand shows it.

A transactional step changes nothing here: each request reads before the other has written. A
`unique` constraint is enough when the rule fits in a column, not when it is "these dates overlap no
others".

## Decision

### A setting of the workflow

```ts
@Workflow({ slug: "book-equipment", oneAtATime: "equipmentId", … })
```

- The path of a field of the input: one run at a time for each value of that field.
- `true`: one run at a time for the whole workflow.
- Absent: the runs go together, as before.

The editor writes it from the settings of the workflow ("One at a time").

### What "at a time" means

- **A run keeps its turn until its end**, its pauses, its waits, its pause by an operator and its
  "blocked" state included: what it has read is still true when it writes. The next ones go in the
  order of their creation.
- **An input without this field** shares the queue of the other inputs without this field: nothing
  says they can go together.
- **The queue is that of a workflow**, recognised by its slug, all versions together.

### In the engine

- `wf.turns` has one row per value, in the name of the run that has the turn. A run whose turn it is
  not is given back as `pending`, without a wake-up: it takes up neither a worker nor a connection.
  The one that ends wakes the next, and the catch-up does it if that wake-up was lost.
- A workflow started in the request has no run. It holds its turn for a time that it extends (15
  seconds), and writes nothing more if it has lost it. A request waits for its turn for 30 seconds,
  then is refused: 409, "Another request is already in progress: try again in a moment."
- Revision 18 of the admin API (`runs.turn`) says that a run is waiting for its turn, and behind
  which run. The console shows it on the page of the run.

### A warning when the setting is missing

The index of the elements warns when an HTTP workflow reads a table, decides from what it read, then
writes the same table, without `oneAtATime`. It is a warning: two requests together may be harmless,
and the code alone does not say so.

It stays silent in four cases:

- "read, 404 if the row does not exist, update it", by far the most common form: a row that exists
  still exists a second later;
- the row is looked up by a unique column: the database refuses the second one;
- the update looks again at what decided (`where status = 'free'`);
- an event starts the workflow: two events of the same order at the same instant are rare, and a
  warning on every workflow that marks an order would no longer be read. The setting is there too.

## Options set aside

- **A `serializable` transaction** around the workflow: a durable run spreads over several
  transactions, and a request would keep its own open during its HTTP calls.
- **A Postgres lock** (`pg_advisory_lock`): it holds to a connection, which a sleeping run cannot
  keep, and which a request would take up while it waits.
- **The concurrency of BullMQ**: the wake-ups can be lost or repeated, Valkey carries no state (ADR
  0016).
- **A limit of several runs at a time** ("five at most"): nobody has asked for it. The name of the
  setting leaves room for another.

## Consequences

- The project has one more table, `wf.turns`, and `wf.runs` one more column and one more index,
  without changing its rows. An existing project receives them through the update of the code of the
  tool (ADR 0030), with their migration.
- Two workflows that write the same table do not wait for each other: the warning does not see it
  either.
- A run that sleeps for three days holds back for three days those that follow it. That is the
  meaning of the setting, and the page of a run that waits says so.
- The engine of the platform (`packages/workflow`) does not have this setting: it evolves apart.
