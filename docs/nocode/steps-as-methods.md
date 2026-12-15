# Writing a workflow in ordinary code: steps as methods

Analysis of 22 November 2026. It is a proposal, not a decision yet: it prepares ADR 0023. It
questions neither the in-house engine, nor Postgres as the source of truth, nor BullMQ for the
wake-up alone, nor the schema of the tables (ADR 0016): only the way of writing a workflow changes.

## 1. The request

Today, a workflow is written with `ctx` everywhere:

```ts
const order = await ctx.step(
  "reserve",
  async () => {
    for (const item of input.items) {
      const reserved = await ctx.db.update(productsTable); /* … */
      if (reserved.length === 0) throw new WorkflowError(409, "Not enough stock");
    }
    const [created] = await ctx.db.insert(ordersTable).values({/* … */}).returning();
    await ctx.emit("order.placed", { order_id: created.id, total_cents: total });
    return created;
  },
  { transactional: true },
);
```

The wish is to remove `ctx`, `step` and the rest, to write ordinary code, and to have the flowchart
built on each expression.

## 2. What cannot be removed

`ctx.step` is not decoration: it is what makes a workflow durable. The README of the engine says so
in its rules; here is why each one holds.

- **A run is replayed.** Each time it resumes (after a pause, a crash, a lost worker), the function
  of the workflow starts again from the beginning. A step already done returns its recorded result
  instead of being done again: this is what avoids paying twice. Without a step boundary, the engine
  does not know what is done.
- **A pause stops everything.** `sleep("2h")` or `waitFor(…, "10d")` give the run back and keep
  nothing in memory. Node cannot save a call stack: the only way to resume is to replay, so steps
  are needed.
- **The settings need somewhere to attach**: attempts and delay, transaction, what undoes the step,
  what to do when it fails.
- **One step per `await`, made automatically, does not work.** Its key would depend on its position
  in the code: the slightest change would break the runs in progress. And the code between two steps
  is replayed: `Date.now()` or a read of the database would give another value there.
- **A node per expression makes the flowchart unreadable.** The step `reserve` above contains a
  loop, an update, an `if`/`throw`, two inserts and an emission. For whoever reads the workflow,
  what matters is "Reserve, then Pay, then Wait for the delivery"; the detail is read in the step.

## 3. The proposal in one page

- **A step is a method decorated with `@Step`.** Its name is its key in the journal, its settings
  are in the decorator, its arguments are what it works on.
- **`run(input)` is ordinary code** that calls these methods: `if`, `for`, `try`, `catch`,
  `finally`, variables, computations. The flowchart is built on it, line by line.
- **The other primitives are imported functions**: `sleep`, `waitFor`, `emit`, `rollback`, `group`,
  `stepInfo`, and `step` for a small step written in place. No more `ctx` to pass.
- **The injected database** (`this.db`) is the transaction of the step when the step is
  transactional.
- **Ordinary `try`, `catch` and `finally`** replace `ctx.try`, thanks to a pause that no longer goes
  through an exception.
- **`group(name, fn)`** replaces `ctx.scope` and gives its name to a block: it prefixes the keys,
  bounds what `rollback()` undoes, and becomes a frame in the flowchart.
- **The index checks what the engine cannot check**: an effect outside a step in `run()`, a state
  kept on `this`, a step called without `await`.
- **`ctx` stays the internal mechanism of the engine.** The new way of writing is a layer above the
  current runner, which keeps its journal, its keys and its tables.

## 4. Examples

Each example gives today's code, the proposed code, and what the flowchart shows.

### 4.1 Shipping an order: a step, a pause, a wait

Today:

```ts
@Workflow({
  slug: "ship-order",
  trigger: { type: "event", event: orderPaid.name },
  input: orderPaid.schema,
})
export class ShipOrderWorkflow implements WorkflowRun<Input> {
  async run(ctx: WorkflowContext, input: Input) {
    await ctx.step("label", (info) => print(input, info.idempotencyKey), {
      attempts: 3,
      backoff: "1s",
    });
    await ctx.sleep("cool_down", "1h");
    return ctx.waitFor("delivered", "order.delivered", {
      match: { orderId: input.orderId },
      timeout: "7d",
    });
  }
}
```

Proposed:

```ts
@Workflow({
  slug: "ship-order",
  trigger: { type: "event", event: orderPaid.name },
  input: orderPaid.schema,
})
export class ShipOrderWorkflow {
  constructor(private readonly printer: LabelPrinter) {}

  async run(input: Input) {
    await this.label(input);
    await sleep("1h");
    return waitFor(orderDelivered, { match: { orderId: input.orderId }, timeout: "7d" });
  }

  @Step({ attempts: 3, backoff: "1s" })
  async label(input: Input) {
    return this.printer.print(input, stepInfo().idempotencyKey);
  }
}
```

- `waitFor` takes the definition of the event: the payload returned is typed, without a generic
  parameter.
- The keys: `label`, `sleep`, `wait:order.delivered`; a second pause would be `sleep#2`. A name is
  given if one wants it: `sleep("1h", { key: "cool_down" })`.

Flowchart: `When order.paid is emitted` → `label · Step, 3 attempts, 1 s then doubled` → `Sleep 1 h`
→ `Wait for order.delivered, 7 d at most` → `End`.

### 4.2 Reserving the stock in a single transaction

```ts
@Workflow({
  slug: "checkout",
  trigger: { type: "http", method: "POST", path: "/checkout" },
  input: checkoutInput,
})
export class CheckoutWorkflow {
  constructor(private readonly db: Db) {}

  async run(input: CheckoutInput) {
    const products = await this.loadProducts(input.items);
    const total = totalOf(input.items, products); // pure computation: replayed without risk
    const order = await this.reserve(input, total);
    return { id: order.id, total_cents: total };
  }

  @Step()
  async loadProducts(items: Item[]) {
    return this.db
      .select()
      .from(productsTable)
      .where(
        inArray(
          productsTable.id,
          items.map((item) => item.product_id),
        ),
      );
  }

  @Step({ transactional: true })
  async reserve(input: CheckoutInput, total: number) {
    for (const item of input.items) {
      const reserved = await this.db
        .update(productsTable)
        .set({ stock: sql`${productsTable.stock} - ${item.quantity}` })
        .where(and(eq(productsTable.id, item.product_id), gte(productsTable.stock, item.quantity)))
        .returning({ id: productsTable.id });
      if (reserved.length === 0) throw new WorkflowError(409, "Not enough stock");
    }
    const [created] = await this.db
      .insert(ordersTable)
      .values({ customer_email: input.customer_email, total_cents: total })
      .returning();
    await this.db
      .insert(orderItemsTable)
      .values(input.items.map((item) => ({ order_id: created!.id, ...item })));
    await emit(orderPlaced, { order_id: created!.id, total_cents: total });
    return created!;
  }
}
```

- In `reserve`, `this.db` is the transaction of the step: the writes, the emission and the record of
  the step go together, or nothing goes.
- `totalOf` is pure computation: it can stay in `run()`. A read of the database cannot: it goes in a
  step (`loadProducts`), otherwise the replay could read something else.

Flowchart: `When POST /checkout is called` → `loadProducts · Step` → `Code` (the computation) →
`reserve · Transaction, emits order.placed` → `Return { id, total_cents }`.

### 4.3 Paying, and refunding if what follows fails

```ts
async run(input: CheckoutInput) {
  const order = await this.reserve(input, total);
  const charge = await this.charge(order);
  await this.notifyWarehouse(order);
  // If notifyWarehouse fails for good: refund, then release, from the most recent to the oldest.
  return { id: order.id, charge: charge.body.id };
}

@Step({ transactional: true, undo: "release" })
async reserve(input: CheckoutInput, total: number) { /* … */ }

@Step({ attempts: 3, backoff: "2s", undo: "refund" })
async charge(order: Order) {
  return httpRequest({ method: "POST", url: "https://payments.example/charges", body: { order: order.id, amount: order.total_cents } });
}

/** Undoes charge: receives what charge returned, then its arguments. */
@Step({ attempts: 5 })
async refund(charge: HttpResult<Charge>, order: Order) {
  return httpRequest({ method: "POST", url: `https://payments.example/charges/${charge.body.id}/refunds` });
}

@Step({ transactional: true })
async release(order: Order, input: CheckoutInput, total: number) { /* … */ }

@Step({ attempts: 3 })
async notifyWarehouse(order: Order) { /* … */ }
```

- `undo: "refund"` names the method that undoes. It receives the result of the step, then its
  arguments; its keys are under `undo:charge`, as today.
- `httpRequest` reads by itself the idempotency key of the current step: no more need to pass
  `info`.

Flowchart: `reserve · Transaction` (To undo: `release`) → `charge · HTTP call, 3 attempts` (To undo:
`refund`, 5 attempts) → `notifyWarehouse · Step` → `Return`.

### 4.4 Preparing each item: a loop, a try, undoing the block

This is the hardest example: the loop of `fulfill-order` in the demonstration. Today:

```ts
for (const [index, item] of input.items.entries()) {
  const itemCtx = ctx.scope(`items.${index}`);
  await itemCtx.try("pick", {
    steps: async (pickCtx) => {
      const slot = await pickCtx.step("reserve_slot", (info) => httpRequest({/* POST */}, info), {
        attempts: 4,
        backoff: "5s",
        undo: async (undoCtx, reserved) => {
          await undoCtx.step("free_slot", (info) => httpRequest({/* DELETE */}, info));
        },
      });
      if (slot.status === 409) throw new WorkflowError(409, "Out of stock in the warehouse");
    },
    catch: async (catchCtx) => {
      await catchCtx.rollback({ scope: "block" });
      await catchCtx.emit("item.backordered", {
        order_id: input.order_id,
        product_id: item.product_id,
      });
      missing.push(item.product_id);
    },
    finally: async (finallyCtx) => {
      await finallyCtx.step("log", async () => ({
        product: item.product_id,
        missing: missing.length,
      }));
    },
  });
}
```

Proposed:

```ts
const missing: string[] = [];
for (const item of input.items) {
  await group(`pick[${item.product_id}]`, async () => {
    try {
      const slot = await this.reserveSlot(item);
      if (slot.status === 409) throw new WorkflowError(409, "Out of stock in the warehouse");
    } catch {
      await rollback(); // the steps of this group: reserveSlot, undone by freeSlot
      await emit(itemBackordered, { order_id: input.order_id, product_id: item.product_id });
      missing.push(item.product_id);
    } finally {
      await this.log(item.product_id, missing.length);
    }
  });
}

@Step({ attempts: 4, backoff: "5s", undo: "freeSlot" })
async reserveSlot(item: Item) {
  return httpRequest({ method: "POST", url: "https://warehouse.example/reservations", body: { product: item.product_id, quantity: item.quantity } });
}

@Step()
async freeSlot(reserved: HttpResult<Reservation>) {
  return httpRequest({ method: "DELETE", url: `https://warehouse.example/reservations/${reserved.body.id}` });
}

@Step()
async log(product: string, missing: number) {
  return { product, missing };
}
```

- The keys: `pick[sku-1].reserveSlot`, `undo:pick[sku-1].reserveSlot.freeSlot`, `pick[sku-1].log`.
  The `group` replaces `ctx.scope`; a key taken from the item is easier to read in the journal than
  the index of the loop, and does not move if the order of the items changes.
- `rollback()` undoes the steps of the nearest `group`, or the whole run outside any `group`.
  `rollback({ scope: "run" })` always undoes the whole run.
- `catch` only sees real failures, and `finally` only runs once, at the real end of the block (see
  5.4).

Flowchart: `For each element of input.items` → frame `pick` → Try frame with
`reserveSlot · HTTP call, 4 attempts` (To undo: `freeSlot`), `If slot.status is 409` → `Fail 409`;
On failure: `Undo this block`, `Emit item.backordered`, `Code`; Always: `log`.

### 4.5 A step that can fail without stopping everything

```ts
const sent = await this.sendReceipt(order);
if (sent === null) await this.flagForSupport(order);

@Step({ attempts: 3, onFailure: { action: "skip", value: null } })
async sendReceipt(order: Order) { /* … */ }
```

Flowchart: `sendReceipt · Step, 3 attempts, on failure go on with null` → `If sent is empty` →
`flagForSupport`.

### 4.6 A function shared between workflows (ADR 0020)

```ts
@WorkflowFunction({ slug: "invoices" })
export class Invoices {
  constructor(private readonly db: Db) {}

  @Step({ attempts: 3 })
  async send(order: Order) { /* … */ }
}

// In a workflow: injected, called like a method
constructor(private readonly invoices: Invoices) {}

async run(input: Input) {
  await this.invoices.send(order); // key: invoices.send
}
```

This is what ADR 0020 says: "called from a workflow, a function counts as one step". The prefix
`invoices.` keeps it from clashing with a method `send` of the workflow.

Flowchart: `send · Function invoices, 3 attempts`; a click opens the function.

### 4.7 A small step without a method

A one-line step does not always deserve a method. `step` is still there, imported:

```ts
const now = await step("now", () => new Date()); // a date set once, replayed as is
const id = await step("id", () => crypto.randomUUID());
```

It is also the remedy for the values that change at each replay (see 6.1).

### 4.8 In a request

Nothing changes: `engine.runSync(CheckoutWorkflow, body)` executes the same code in the request,
without a journal; `sleep` and `waitFor` are refused there, as today.

### 4.9 Testing a step alone

Outside a run, a `@Step` method is an ordinary method: it is tested as such.

```ts
const workflow = new CheckoutWorkflow(testDb);
await expect(workflow.reserve(input, 1200)).rejects.toThrow("Not enough stock");
```

The attempts, the transaction of the step and what undoes it do not apply then: for them, the whole
workflow is tested with the test tools of the engine, as today.

## 5. How it works underneath

### 5.1 The current run

The runner sets the current run in an `AsyncLocalStorage` (it already has one for the current step)
before calling `run(input)`. `sleep`, `emit`, `@Step` and the others find it there. The Nest module
of the base makes the bridge: `run: (ctx, input) => withRun(ctx, () => instance.run(input))`.

### 5.2 `@Step`

The decorator replaces the method with a wrapper:

- in a run, outside a step: it calls the `step` of the runner with the key, the settings and
  `() => original.apply(this, args)`;
- in a step: it executes the method as ordinary code, which is part of the step (see 6.12);
- outside a run: it executes the method as ordinary code (tests, another service).

The wrapper is bound to its instance, so that `items.map(this.pick)` keeps its `this`.

### 5.3 The keys

In order of preference:

1. the name of the method, or `key` if it is given: `@Step({ key: "charge" })`;
2. in a `group`, prefixed by the name of the group: `pick[sku-1].reserveSlot`;
3. for a function, prefixed by its slug: `invoices.send`;
4. if the same key comes back in the same group, numbered: `log#2`. The engine already numbers the
   emissions this way (`emit:order.paid#0`).

A key can be taken from the arguments: `@Step({ key: (item: Item) => item.product_id })`.

### 5.4 The pause without an exception

Today, a pause throws a `Suspend` exception. An ordinary `catch` would catch it and an ordinary
`finally` would be executed at each pause: this is why `ctx.try` exists. The engine already copes
with it being caught (it keeps it on the execution), but not with a `finally` that runs at each
pause.

The pause becomes a promise that never settles. The runner sees the pause, records what is needed,
gives the run back, and drops the suspended function: nothing references it any more, the garbage
collector takes it back. Thus `catch` only sees real failures, and `finally` only runs at the real
end: what `ctx.try` promises today, without it.

It is the only real change in the engine. The torture tests of the engine (`src/torture`) are there
to validate it.

### 5.5 `group` and `rollback`

The engine does not see where an ordinary `try` begins. `group(name, fn)` gives it that limit: it
notes where the steps to undo begin, as `ctx.try` does today (`undosFrom`), and prefixes the keys.
`rollback()` undoes from the beginning of the nearest `group`, or from the beginning of the run. As
today, it is only used in a `catch`; but the engine no longer sees an ordinary `catch`, so it is the
index that checks it.

After a pause or a crash, the replay calls the same steps again with the same arguments: each
wrapper finds what it needs to undo itself, as today's `undo` functions find their variables.

### 5.6 The database

The `Db` injected in the workflows and the functions goes through the current run: in a
transactional step, it writes in its transaction; elsewhere, it is the ordinary database.

### 5.7 What the index reads

The reader (`@repo/element-index`) reads `run()` as it reads the function of the workflow today:

- `await this.m(…)`, where `m` carries `@Step`: a step, with its settings taken from the decorator,
  and its `undo` method folded under it;
- `await this.f.m(…)`, where `f` is an injected function: a function step, read in its file by the
  index;
- `sleep`, `waitFor`, `emit`, `rollback`, `step`: their nodes;
- `group`, `if`, `for`, `try`: frames and branches;
- the rest: code blocks, grouped as today.

A click on a step opens its method; the drawer shows its code.

## 6. The problems to expect

For each one: what happens, and the remedy. "Index" means a problem shown in the editor; "engine", a
clear error at run time.

### Replay

| #   | Problem                                                                                                     | What happens                                                                               | Remedy                                                                                                         |
| --- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| 6.1 | An effect outside a step in `run()`: `Date.now()`, `Math.random()`, `fetch`, `this.db`, an injected service | On replay, another value: the run takes another path, does a step again or breaks on a key | Index: "effect outside a step"; `step("now", () => new Date())`                                                |
| 6.2 | A state kept on `this` (`this.missing = []`)                                                                | The class is a Nest provider, a single instance for all the runs: two runs get mixed up    | Index: writing to `this` is forbidden in a workflow class; the data goes through the arguments and the results |
| 6.3 | A step called without `await`                                                                               | It runs at the same time as the next one; the runner only does one at a time               | Engine: refuses a step that starts during another; index: "step not awaited"                                   |
| 6.4 | `Promise.all` on steps                                                                                      | The same                                                                                   | Refused at first (engine and index); parallel steps will come later, with their keys                           |
| 6.5 | A callback that goes off after the pause or the end of the run (a timer, an event listener)                 | It calls a step of a run that is no longer there                                           | Engine: error "the run is no longer in progress", like `assertRunning` today                                   |

### Keys and versions

| #   | Problem                                                                   | What happens                                                                                    | Remedy                                                                                                                           |
| --- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 6.6 | Renaming a method (F2 in the editor)                                      | New key: a run in progress does not find its step and does it again, hence a payment made twice | The tool compares the keys at commit and raises the version (ADR 0022); `@Step({ key: "charge" })` fixes the name                |
| 6.7 | Adding a call of a step already there, higher up in `run()`               | The numbers shift: `log#2` becomes `log#3`                                                      | The same comparison at commit, on the sequence of the keys; in a loop, a `group` or a key taken from the arguments, not a number |
| 6.8 | Two functions with a method of the same name                              | Collision of keys                                                                               | Prefix by the slug of the function                                                                                               |
| 6.9 | A key taken from the arguments that is not unique (two lines of one item) | Duplicate key: the run fails, as today (rule 2)                                                 | The message names the key; to be documented                                                                                      |

### Method calls

| #    | Problem                                                       | What happens                                                                       | Remedy                                                          |
| ---- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| 6.10 | `items.map(this.pick)` loses `this`                           | `this` undefined in the method                                                     | The wrapper is bound to its instance (5.2)                      |
| 6.11 | `@Step` on an arrow property, a `#private` or a static method | The decorators of Nest (legacy) cannot be put there                                | Index: "a step is a method of the class"                        |
| 6.12 | A step called in a step                                       | It is part of the step that calls it: its attempts and what undoes it do not apply | Index: warning; rule 4 unchanged                                |
| 6.13 | A step defined in a parent class, or called by `this[name]()` | The engine copes; the flowchart does not see it                                    | Index: code block; follow `extends` later                       |
| 6.14 | A step called from a utility function, not from `run()`       | The engine copes; the flowchart does not see it                                    | Advise calling the steps from `run()`; follow these calls later |

### Errors

| #    | Problem                                                                                          | What happens                                                                                                                                                                                     | Remedy                                                                                                                                                                    |
| ---- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6.15 | An ordinary `catch` catches an error of the engine (duplicate key, undeclared event, lost lease) | The code goes on as if nothing had happened                                                                                                                                                      | Engine: the error stays set on the execution; the next step throws it again and the run fails whatever the `catch` says (the engine already keeps a pause that is caught) |
| 6.16 | `catch (e) { if (e instanceof BankDeclined) … }`                                                 | On replay, a failed step throws again a `WorkflowError` (status kept) or a `StepFailedError` with the same name, never `BankDeclined`: the replay takes another path. This is already true today | Compare `error.name` or the status of a `WorkflowError`; index: warning on `instanceof` around a step; later, declare one's error classes to the engine                   |
| 6.17 | Trying again by hand in a loop (`while (true) try { await this.charge(…) } catch {}`)            | One key per turn, and a run that never ends                                                                                                                                                      | `attempts` and `backoff` are made for this; to be documented                                                                                                              |

### Pause

| #    | Problem                                                                             | What happens                                 | Remedy                                                                                            |
| ---- | ----------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 6.18 | `try { await sleep("1h") } finally { … }` counting on `finally` to run at the pause | It does not run: the pause is not an end     | Intended (the same rule as `ctx.try`); to be documented                                           |
| 6.19 | Two pauses at once (`Promise.race([waitFor(…), sleep(…)])`)                         | The runner can only follow one wait          | Refused; the time limit of `waitFor` covers this case                                             |
| 6.20 | The suspended function is never resumed                                             | Memory kept if something still references it | Nothing must reference it; torture tests with thousands of pauses and a measurement of the memory |

### Database

| #    | Problem                                              | What happens                                               | Remedy                                        |
| ---- | ---------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------- |
| 6.21 | `this.db` writes in a step that is not transactional | A crash right after the write does it again (rule 3)       | Index: warning, suggest `transactional: true` |
| 6.22 | An HTTP call in a transactional step                 | The transaction stays open during the call, with its locks | Index: warning                                |

### Journal and secrets

| #    | Problem                                                       | What happens                                     | Remedy                                                                                                                      |
| ---- | ------------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| 6.23 | The arguments shown in the journal contain a secret (a token) | It stays in the database, visible in the console | `@Step({ input: false })`, or `input: (order) => ({ id: order.id })` to choose; mask the keys `token`, `password`, `secret` |
| 6.24 | Enormous arguments                                            | Journal too heavy                                | Truncated when displayed; the results keep their limit of 256 KiB                                                           |

### Tools

| #    | Problem                      | What happens                                                         | Remedy                                                     |
| ---- | ---------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------- |
| 6.25 | The method decorators        | Nest already uses the legacy decorators; Rspack and tsc compile them | Nothing to add, no new dependency                          |
| 6.26 | `undo: "refund"` is a string | TypeScript does not check the name                                   | Index: the name must exist and take the result of the step |

## 7. What is lost

- **The code of a step is no longer in `run()`.** It is read by opening its method; the flowchart
  and the drawer lead to it in one click.
- **`this.charge()` does not look durable** at first glance. The `@Step` is visible; the editor can
  mark it above the method.
- **A step no longer captures the local variables.** What it needs goes through its arguments: it is
  more explicit, and it is what the journal can show.

## 8. What exists elsewhere

| Tool                                   | How a step is written                                                                        | Close to            |
| -------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------- |
| DBOS                                   | `@DBOS.workflow()` and `@DBOS.step()` on methods, steps identified by the order of the calls | this proposal       |
| Temporal                               | the effects in "activities" called like functions; the workflow is replayed                  | same idea of replay |
| Restate, Inngest, Cloudflare Workflows | `ctx.run(…)`, `step.run("id", fn)`, `step.do(…)` with a function as an argument              | our current form    |
| Vercel Workflow                        | directives `"use workflow"` and `"use step"` transformed at build time                       | see 9.3             |

## 9. The other ways, set aside

1. **Keep `ctx`.** Explicit, but noisy: it is what we want to leave.
2. **Imported functions, the steps remaining functions passed as arguments**
   (`step("reserve", async () => …)`). Removes `ctx`, keeps the noise of the nested functions and
   the strings. Kept for small steps (4.7).
3. **Compiled directives** (`"use step"`). It would take a plugin for Rspack and for the language
   server of the editor, and the meaning of the code would depend on an invisible transformation.
4. **One step per `await`, automatic.** Set aside for the reasons of section 2.
5. **Activities by proxy, in the manner of Temporal**
   (`const { charge } = steps<Activities>({ attempts: 3 })`). The settings go to the proxy rather
   than to each step, and the injection of Nest does not lend itself to it.

## 10. The choices to settle

1. **The form**: `@Step` methods, and `step()` in place for small steps. Recommended.
2. **The keys**: the name of the method or `key`; prefixed by `group` and by the slug of a function;
   numbered only as a last resort. Recommended.
3. **Ordinary `try`, `catch` and `finally`**, hence the pause through a promise that does not
   settle. Recommended: it is what makes the code really ordinary.
4. **`group(name, fn)`** replaces `ctx.scope` and `ctx.try`: prefix of the keys, limit of
   `rollback()`, frame of the flowchart. Recommended.
5. **What the journal shows of the arguments**: everything by default, with the sensitive keys
   masked and `input` to choose; or nothing by default, like the `input` option today. To be
   settled: I lean towards showing everything, it is what makes the journal useful.
6. **The rules the index enforces**: effect outside a step in `run()`, write to `this`, step not
   awaited, step in a step, unknown `undo`, `rollback()` outside a `catch`. Recommended.
7. **The switch**: without public compatibility with `ctx`, which stays internal to the engine. The
   project has no user yet. Recommended.

## 11. The plan, in batches

1. **ADR 0023, then the engine**: the run in an `AsyncLocalStorage`, `@Step`, the imported
   functions, the pause through a promise, `group` and `rollback`, the `Db` that follows the
   transaction of the step, `httpRequest` that reads the idempotency key by itself. The tests of the
   engine move to the new way of writing, plus new tests:
   - a `catch` that catches an error of the engine;
   - `instanceof` on replay;
   - the numbering of the keys;
   - `rollback` in a `group`;
   - `runSync`;
   - the memory after thousands of pauses.
2. **The index and the flowchart** on the methods and the injected functions, with the problems
   of 6.
3. **The generator** writes methods, then check-project.
4. **The demonstration, the README of the engine and the V2-code mock-up** move to the new way of
   writing.

The first batch is the largest, and the only one that touches the engine; the three others follow
the form it sets.
