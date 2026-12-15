# 0023. Steps as methods: a workflow written in ordinary code

Date: 22 November 2026. Status: accepted. Changes two points of ADR 0016 (the JavaScript
`try`/`finally`, the keys taken from `ctx`) and specifies the functions of ADR 0020. The full
analysis, with its examples and the problems expected, is in `docs/nocode/steps-as-methods.md`.

## Context

Today a workflow is written with `ctx` on every line:
`ctx.step("reserve", async () => …, { transactional: true })`, `ctx.scope`, `ctx.try`, `ctx.db`,
`ctx.emit`. The owner would like to remove all that, write ordinary code, and have the flowchart
built on that code.

The steps cannot be removed: they are what makes a workflow durable (ADR 0016).

- **The replay** does not do a completed step again, it returns its recorded result.
- **A pause** gives the run back without keeping anything in memory, then replays it.
- **The settings** (attempts, transaction, what undoes the step, what to do with a failure) attach
  to a step.

One step per `await`, made automatically, would have keys taken from its position in the code, which
the slightest change would break. And a node per expression would make the flowchart unreadable.

What can change is the way a step is written.

## Decision

### A step is a method

- **A method decorated with `@Step` is a step.** Its name is its key, its settings go in the
  decorator, and its arguments are what it works on:

  ```ts
  @Step({ attempts: 3, backoff: "2s", undo: "refund" })
  async charge(order: Order) {
    return httpRequest({ method: "POST", url: "https://payments.example/charges", body: { order: order.id } });
  }
  ```

- **The settings are those of today**: `attempts`, `backoff`, `transactional`, `onFailure`, `undo`,
  `input`, plus `key`.
- **`undo` names the method that undoes the step.** It receives the result of the step, then its
  arguments. It is a step too, and its keys stay under `undo:<key of the step>`.
- **How the call behaves depends on where it is made:**
  - during a run, the call becomes a step of the current runner;
  - inside another step, the method runs as ordinary code, which is part of that step;
  - outside a run, it is an ordinary method, tested as such.
- **The wrapper is bound to its instance**: `items.map(this.pick)` keeps its `this`.
- **A small step is written in place** with `step(key, function, settings)`, imported:
  `const now = await step("now", () => new Date())`.

### `run(input)` is ordinary code

- **The `@Workflow` class keeps its decorator, its module and the injection of Nest.** Its method
  becomes `run(input)`, without `ctx`.
- **Ordinary code is written in it**: variables, computations, `if`, `for`, `try`, `catch`,
  `finally`, and calls of steps.
- **The rule of the replay does not change**: every effect goes through a step. A date, a random
  number, a read of the database or an external call outside a step are errors that the index
  reports.
- **A workflow class keeps no state on `this`.** It is a Nest provider, shared by all the runs: the
  data goes through the arguments and the results.

### The other primitives are imported

`sleep`, `waitFor`, `emit`, `rollback`, `group`, `step` and `stepInfo` come from `@repo/workflow`.

- **They find the current run** in an `AsyncLocalStorage`, which the runner sets before calling
  `run(input)`.
- **`waitFor` and `emit` take the definition of the event**: its payload is typed.
- **`stepInfo()` returns the idempotency key and the number of the attempt** of the current step.
  `httpRequest` reads it by itself.

### The keys

1. **The name of the method, or `key`.** `key` is a string, or a function of the arguments:
   `@Step({ key: (item: Item) => item.product_id })`.
2. **Prefixed by the current `group`**: `pick[sku-1].reserveSlot`.
3. **Prefixed by the slug of a function**: `invoices.send`.
4. **A key that comes back in the same group is numbered**: `log#2`, `log#3`. This is the last
   resort, as for the emissions today.

The keys of `sleep` and `waitFor` are `sleep` and `wait:<event>`, numbered likewise; a name is given
with `key`. Two calls cannot have the same key, as today.

### Ordinary `try`, `catch` and `finally`

- **A pause is no longer an exception.** `sleep` and `waitFor` return a promise that never resolves:
  the runner records the pause, gives the run back, and drops the suspended function.
- **`catch` therefore only sees real failures**, and **`finally` only runs at the real end**, never
  at a pause or a crash. `ctx.try` disappears.
- **An error of the engine caught by a `catch` stays set on the execution** (duplicate key,
  undeclared event, lost lease). The next step throws it again, and the run ends as the engine
  decided.
- **The engine refuses what it cannot follow**:
  - a step that starts during another (a call without `await`, `Promise.all`);
  - two pauses at once;
  - a call that comes after the pause or the end of the run.

### `group` and `rollback`

- **`group(name, function)` names a block.** It prefixes the keys of what it holds, and replaces
  `ctx.scope`. It marks where the steps that `rollback()` will undo begin, and it becomes a frame in
  the flowchart.
- **`rollback()` is used in a `catch`.** It undoes the steps of the nearest `group`, or the whole
  run outside any `group`. `rollback({ scope: "run" })` always undoes the whole run.
- **The engine does not see an ordinary `catch`**: it is the index that checks that `rollback` is in
  one.

### The database

The `Db` injected in a workflow or a function follows the current run. In a transactional step, it
writes in the transaction of the step, with its emissions, like `ctx.db` today. Elsewhere, it is the
ordinary database. `ctx.db` disappears.

### The journal shows the arguments

- **The arguments of a step are what it works on.** The journal shows them by default
  (`steps.input`), under the size limit the `input` option has today.
- **The sensitive keys are masked**: `token`, `password`, `secret`, `apiKey`, `authorization`, at
  any depth.
- **`@Step({ input: false })`** shows nothing of them. **`input: (order) => ({ id: order.id })`**
  chooses what is shown.

### The functions (ADR 0020)

- **A function is an injectable class decorated with `@WorkflowFunction({ slug })`.** Its `@Step`
  methods are steps. Revised on 8 December 2026, by the owner: each one is the step of the workflow
  that calls it, and only has actions. A function has no steps of its own: a `@Step` method that
  another one calls runs in the step of the latter, as ordinary code. The decorator keeps its name
  for now.
- **A workflow injects it and calls it**: `await this.invoices.send(order)`, with the key
  `invoices.send`. Called from a workflow, a function counts as one step, as ADR 0020 says.

### What the index checks

The reader (`@repo/element-index`) reads `run()` as it reads the function of the workflow today,
with new nodes:

- a `@Step` method is a step, with its settings and its `undo` method folded under it;
- an injected function is a function step;
- `sleep`, `waitFor`, `emit`, `rollback` and `step` have their nodes;
- `group`, `if`, `for` and `try` are frames and branches;
- the rest is code.

A click on a step opens its method. The index reports:

| Errors                                                | Warnings                                                                                |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------- |
| an effect outside a step in `run()`                   | a step called in a step                                                                 |
| a write to `this` of a workflow class                 | `instanceof` on an error around a step (on replay, the error is no longer of its class) |
| a step called without `await`, or in `Promise.all`    | a write to the database in a step that is not transactional                             |
| an `undo` that does not name a `@Step` method         | an HTTP call in a transactional step                                                    |
| `rollback` outside a `catch`                          |                                                                                         |
| `@Step` on something other than a method of the class |                                                                                         |

### The versions (ADR 0022)

The comparison made at commit bears on the sequence of the keys of each path of `run()`. Renaming a
method, or adding a call that shifts the numbers, is a breaking change: the tool creates the next
version. `@Step({ key: "charge" })` fixes the name of a step one wants to rename.

### What does not change

- the in-house engine, the replay with memoisation;
- Postgres as the source of truth, BullMQ for the wake-up only;
- the six `wf` tables and their schema, and the format of the keys in the journal;
- the guarantees (at least once, exactly once in the database);
- `runSync` and the versions of ADR 0022.

`ctx` stays the internal mechanism of the runner: the new way of writing is a layer above it.

## What this ADR changes in ADRs 0016 and 0020

- **ADR 0016, "Handling failures".** "A JavaScript `try`/`finally` does not suit" no longer holds:
  the pause is no longer an exception, so ordinary `try`, `catch` and `finally` replace `ctx.try`.
- **ADR 0016, "Execution".** The keys are still paths, but taken from the names of the methods and
  of the `group`s, and not from a `ctx` per turn of a loop.
- **ADR 0020, the functions.** A function is a `@WorkflowFunction` class whose `@Step` methods are
  steps.

## Options set aside

- **Keep `ctx`.** Explicit, but it is the noise we want to leave.
- **Imported functions, the steps remaining functions passed as arguments.** Removes `ctx`, keeps
  the nested functions and the strings. Kept for small steps (`step`).
- **Compiled directives** (`"use step"`, like Vercel Workflow). It would take a plugin for Rspack
  and for the language server of the editor, and the meaning of the code would depend on an
  invisible transformation.
- **One step per `await`, automatic.** Keys taken from the position, and a replay that is not
  deterministic.
- **Activities by proxy, like Temporal.** The settings would go to the proxy, not to each step, and
  the injection of Nest does not lend itself to it.
- **Adopting DBOS**, whose way of writing is the closest. Already set aside by ADR 0016 to keep
  control of the model of the runs.

## Consequences

- **Four batches, in this order:**
  1. the engine: the run in an `AsyncLocalStorage`, `@Step` and the imported primitives, the pause
     through a promise, `group` and `rollback`, the `Db` that follows the step, the arguments in the
     journal;
  2. the index and the flowchart: the methods, the injected functions, the checks above;
  3. the generator, which writes methods, then check-project;
  4. the demonstration, the README of the engine and the V2-code mock-up.
- **The tests of the engine move to the new way of writing**, plus tests of:
  - the memory after thousands of pauses;
  - a `catch` that catches an error of the engine;
  - the replayed error;
  - the numbering of the keys;
  - `rollback` in a `group`;
  - `runSync`. The torture tests are still the proof of the guarantees.
- **No public compatibility with `ctx`.** The project has no user yet; the reader and the generator
  only know the new way of writing.
- **The method decorators** are those of Nest (legacy), already compiled by tsc and Rspack: no new
  dependency.
- **Out of scope**:
  - steps in parallel;
  - following a step defined in a parent class or called from a utility function;
  - declaring one's error classes to the engine to find them again on replay.
