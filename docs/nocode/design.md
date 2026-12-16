# No-code generator platform — design

> Notes from the framing session of 8 November 2026. Status: draft validated on the main lines, to
> be turned into ADRs in `docs/decisions/`.

---

## 1. Vision

A no-code platform that **generates real code**: a whole monorepo per project, with applications of
every type (database, API, workflows, website, Discord bot, mobile app).

- **A generator, not an interpreter.** The user leaves with a readable, self-standing TypeScript
  project. This is the main difference from Xano, Appsmith or Windmill, which run the apps on their
  own runtime without exporting the code.
- **The basic brick: events and workflows.** Everything is either a source of events (HTTP request,
  row created in the database, Discord command, cron, button in the app) or a reaction to an event.
  The targets (API, web, bot, mobile) are "surfaces" that emit events and display data.
- **In one sentence:** a Xano you can leave with the code.

### References

| Product     | What we take from it                                                                                                                                                                      | What we do not take                                                                                     |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| FlutterFlow | The generator model.                                                                                                                                                                      | A single target (Flutter), and custom code confined to separate folders: here, the regeneration merges. |
| Xano        | Endpoint = inputs + stack of steps + response. Table triggers fired wherever the change comes from. Text representation (XanoScript) kept in step with the visual one.                    | No export of the business logic.                                                                        |
| Windmill    | Flow stored as a structured list and shown as a graph. Step inputs that are static or JS expressions. Form generated from the signature of a script. Retries, suspension, early response. | Proprietary runtime, several languages.                                                                 |
| Appsmith    | —                                                                                                                                                                                         | Interpreter: export in JSON only.                                                                       |

---

## 2. Architecture

```
Developer's machine
  ├─ Browser: the console and the editor ──▶ reads Local directly (localhost)
  └─ Local project (pnpm dev): the Local environment, and its test mode

Server of the tool (a single image, ADR 0021)
  ├─ Tool: API and site ──▶ database of the tool (Postgres, Valkey)
  │        │ closed list of actions
  │        ▼
  └─ Executor: a folder and a user per project
       (git, pnpm, tsc, drizzle-kit, language server, Dev of each project, its database and its test mode)
              │ git fetch, commit, push
              ▼
Git repository of the project, the reference: a TypeScript monorepo
  ├─ apps/<application>/   arranged in folders, as written by hand
  └─ packages/             what several applications share
              │ deployed by the developer, where they want
              ▼
Staging and Production ──▶ admin API ──▶ console of the tool
```

- **One project, one monorepo.** A project of the editor holds several applications, of different
  types or not: two APIs, a front end, a bot. They live together, in the same monorepo.
- **As written by hand.** No `generated/` folder: the code is arranged in folders
  (`apps/api/src/orders/`, `packages/db/src/tables/orders.ts`). Nothing depends on the platform: the
  monorepo is in the user's git repository, and it lives without it.
- **The git repository is the reference (ADR 0019).** The TypeScript code is the definition: there
  is no more regeneration. What the tool wrote (the engine, the admin API, the configuration) is
  updated through a merge request, when the developer asks for it (ADR 0030).
  - The tool reads the code, prints it again after a visual change, and commits it when the user
    asks for it.
  - What the developers push, the tool reads again.
  - A draft that started from an older commit merges three ways with the current code
    (`git merge-file`).
- **The executor (ADR 0020, 0021).** A process of the tool's image does all the work of the
  projects, with a folder and a system user per project: fetch and push the repository, install,
  `tsc`, the lint, drizzle-kit, the language server of the code editor. It also runs the Dev
  environment of each project. The tool only talks to it through a closed list of actions, and the
  code of the projects never sees the database or the secrets of the tool.
- **Four environments (ADR 0020).** Local (the developer's machine, read by the browser), Dev (in
  the executor, on `dev`), Staging and Production (at the hosting provider). The test mode of the
  editor follows the environment chosen: Local or Dev; Staging and Production are tested on the
  deployed application itself (revision of 9 December 2026).
- **A separate base for the generated monorepos.** `packages/generator/base`, which the platform
  controls entirely. Nothing comes from template-monorepo, which has nothing to do with this
  project.
- **Our own generators.** One per application type (Nest API, Vite web, Necord bot, Expo mobile),
  plus the packages; no `turbo gen`, to control exactly what is written. They create the starting
  monorepo of a project, and the skeleton of a new element; after that, the code lives in the
  repository.
- **A minimal project (ADR 0025).** A project starts from the core alone: pnpm, Turborepo,
  TypeScript, oxlint and oxfmt, its README. No application is imposed. The first part that needs a
  piece brings it: an API with "New application", the database (`packages/db`, Postgres) with the
  first table, the engine (`packages/workflow`, `packages/queue`, Valkey) with the first workflow,
  event or function. An unused piece only goes if the user removes it.
- **Shared packages.** What a single application uses stays in it. What two applications or more use
  from a folder (events, functions) becomes the package of that folder (`packages/orders-shipping`
  for `orders/shipping`, `packages/shared` for the root). The tables all go in `packages/db`,
  because the database is shared. Later will come the schemas an API exchanges with its front end…
- **Folders, no modules specific to the tool (ADR 0019).** The elements are arranged in folders and
  subfolders. A folder has its NestJS module when it needs one, and the editor adds a new element to
  the `providers` of the nearest module. The user never has to create a folder to move forward: the
  editor files things in the open folder.
- **The platform holds no application of a user:** neither its tables, nor its code, nor its tests.
  The generated code is checked in a project apart (`pnpm --filter @repo/generator check-project`).
- **Functions written by hand (ADR 0020, 0023):** there are no more blocks. A function, written in
  the editor or by hand, is an injectable class `@WorkflowFunction` in a `.function.ts` file. Its
  `@Step` methods are steps, under its slug. A workflow injects it and calls it, and the editor
  breaks its body down like that of a workflow.

```ts
// apps/api/src/billing/invoices.function.ts, written by hand
@WorkflowFunction({ slug: "invoices" })
export class Invoices {
  @Step({ attempts: 3 })
  async send(orderId: string, email: string) {
    return httpRequest({
      method: "POST",
      url: "https://billing.example/invoices",
      body: { order_id: orderId, email },
    });
  }
}

// In a workflow that receives it by injection: a step with the key invoices.send.
await this.invoices.send(order.id, input.email);
```

- **Two separate databases:** the database of the platform stores the drafts edited in the editor,
  per branch and per file; each application has its own database, with a register of what is
  deployed.
- **Live preview (to be designed):** start the project in the executor (Vite HMR for the front end,
  watch mode of Nest for the API), shown in the editor through an iframe.

### Order of the targets

1. Data, events, workflows and API: the core, without which no other target makes sense.
2. Discord bot: a small interface surface, and the best test of the event model with an external
   source.
3. Web: the page editor (canvas, layout, responsive) is the most expensive piece of the project.
4. Mobile: Expo would reuse the React know-how.

---

## 3. The workflow model

- A workflow = **a trigger** (HTTP, event, cron, table, Discord…) + **inputs** (Zod schema) + **a
  stack of steps** with nested blocks (If, For each, Try) + possibly **a response**.
- **A stack in each workflow, a graph between the workflows.** The stack _is_ the TypeScript: the
  editor reads it in the code and writes it back there (ADR 0019). The graph only serves to see
  which event triggers which workflow.
- **An API endpoint is a workflow triggered by HTTP.** Its Zod inputs feed the OpenAPI spec and the
  orval client of the template.
- **The `emit` step** makes the bridge between the synchronous (the HTTP request) and the
  asynchronous (the workflows that then react).
- **The values** are TypeScript. Three forms are told apart:
  - a literal;
  - a reference, that is a path of names like `input.product_id` or `product.stock`, which the
    editor shows as a chip and offers in its selector;
  - an expression: all the rest.
- **Synchronous or durable follows from the trigger:** an HTTP workflow runs in the request, all the
  others are durable. `sleep` and `waitFor` are refused in an HTTP workflow, by the editor and by
  `nocode check`.

### The code, the only source

Since ADR 0019, the TypeScript code of the project is the definition. The editor reads it without
executing it, makes an in-memory model of it (the Zod schemas of `packages/definition`), then prints
it again and formats it after a visual change. No JSON is written.

```
apps/api/src/
  app.module.ts                        the root module of the application
  orders/
    orders.module.ts                   a NestJS module, when the folder needs one
    order-created.event.ts             an event: defineEvent
    create-order.workflow.ts           a workflow: a @Workflow class
    shipping/
      shipping.module.ts
      ship-order.workflow.ts
  billing/
    send-invoice.function.ts           a function: a @WorkflowFunction class
packages/db/src/tables/orders.table.ts a table: Drizzle, one per file
```

- **One element, one file, recognised by its suffix (ADR 0020)**: `.workflow.ts`, `.function.ts`,
  `.event.ts`, `.table.ts`, and later `.type.ts`. The file lives in any folder. The tables stay in
  `packages/db`.
- **The folders replace the modules of the tool.** A folder only has a NestJS module if it needs
  one. The application that serves an element is that of the folder `apps/<application>` that
  contains it.
- **The identity of an element is stable**, and it does not depend on the path of the file:
  - for a workflow, the `slug` of its decorator;
  - for an event, its name;
  - for a table, its name.

  `name` is only the label displayed.

- **The keys of the steps are stable.** The key of a step is the name of its `@Step` method
  (`product`), or the one `key` gives it: it is what the journal of the runs remembers. Only the
  steps, `sleep`, `waitFor` and `group` have a key, under that of the `group` they are in (ADR
  0023).
- **Discovery follows that of NestJS.** A workflow is a `@Workflow` class registered in the
  `providers` of a module of the application. `nocode check` reports a decorated class that is in no
  module.
- **The names in snake_case.** The keys, the columns and the steps keep that name in the code and
  its expressions: `input.product_id`. Code written by hand stays in camelCase.
- **The documentation.** A workflow can carry a `description` in Markdown (20,000 characters at
  most): what it is for, how to call it. It lives in its decorator, since the application must read
  it. The API gives it to its route in its OpenAPI and in its admin description. The editor changes
  it, with the source and the preview side by side.
- **The transaction.** It is a method `@Step({ transactional: true })`. Its writes, made with the
  injected database `WORKFLOW_DB`, and its emissions go together.
- **The database conditions are not expressions.** `gte`, `increment` or `decrement` are executed by
  Postgres in the query: this is what decides between two simultaneous writes.
- **The outputs are the types.** What a step returns is its TypeScript type. The language server of
  the container gives it to the editor, which then offers `product.stock` in its selector.
- **The functions** are declared with `@WorkflowFunction`, whether they are written in the editor or
  by hand. The editor reads their signature and breaks their body down without executing them.
  Called from a workflow, a `@Step` method of a function counts as one step.
- **The validation** goes through three checks:
  - the reading of the known subset;
  - the durability lint;
  - `tsc` in the container, at each commit.

What the editor recognises in the code:

| In the editor        | In the code                                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Step                 | a `@Step` method, called by `await this.key(…)`; or `await step("key", fn)`, written in place                                                                                   |
| Settings of a step   | the settings of `@Step`: `attempts`, `backoff`, `onFailure`, `undo`, `transactional`                                                                                            |
| HTTP call            | `httpRequest({ method, url, body })` in a step                                                                                                                                  |
| Call a function      | `await this.invoices.send(…)`, an injected function                                                                                                                             |
| If                   | `if (…) { … } else { … }`                                                                                                                                                       |
| For each             | `for (const [index, item] of items.entries())`, with a `group` per turn                                                                                                         |
| Try                  | `try { … } catch { … } finally { … }`                                                                                                                                           |
| Group                | `group("name", async () => { … })`                                                                                                                                              |
| Sleep, wait          | `sleep("1h")`, `waitFor(orderDeliveredEvent, { match, timeout })`                                                                                                               |
| Emit                 | `emit(orderCreatedEvent, { … })`                                                                                                                                                |
| Fail                 | `throw new WorkflowError(409, "…")`                                                                                                                                             |
| Return               | `return …`; in a `group`, what the group returns                                                                                                                                |
| Undo                 | `rollback()` or `rollback({ scope: "run" })`, in a `catch`                                                                                                                      |
| Transaction          | `@Step({ transactional: true })`                                                                                                                                                |
| Read, insert, update | in a step, `this.db.select().from(t).where(…).limit(1)`, `this.db.insert(t).values({ … })` or `this.db.update(t).set({ … }).where(…)`; conditions `eq` to `lte` joined by `and` |
| Any other code       | an opaque code block, editable in the Code view                                                                                                                                 |

In a durable workflow, the condition of an If that reads something other than steps is recorded in
the journal like a step, for example `step("late", async () => delivered === null)`: read again on
replay, it must give the same answer.

### To lighten before writing this code by hand

Today's code was designed to be generated. Now it is written by people: it must first be lightened.
These changes touch the engine, and are made in nocode-platform (`packages/workflow` and
`packages/generator/base`).

- **The `module` field of the decorator** disappears: the folder says it. The admin API gives, for
  each workflow, the NestJS module that declares it (`OrdersShippingModule`), none for the root
  module `AppModule`; the console arranges its workflows by it (the owner's choice, 14 December
  2026).
- **`emits` and `waits`** are read in the code by the tool. If they stay in the decorator for the
  admin API, the lint checks that they match the code.
- **The repeated input of each step** (`input: () => (…)`, for the journal) has disappeared (ADR
  0023): the journal shows the arguments of the method, the keys that name a secret masked, and an
  address without its query.
- **The database operations are written in Drizzle** (decided on 6 December 2026, rather than
  helpers of the engine): the editor recognises the forms of it that the generator writes (read a
  row, insert, update, conditions joined by `and`), in the table above and ADR 0019. Another query
  shows as a code step.

### Example

The workflow `create-order` (in the conventions of ADRs 0020 and 0023:
`apps/api/src/orders/workflows/create-order.workflow.ts`), as the generator writes it today for the
example project Boutique:

```ts
export const createOrderInput = z.object({ product_id: z.uuid(), quantity: z.int().min(1) });

type Input = z.output<typeof createOrderInput>;

@Workflow({
  slug: "create-order",
  name: "Créer une commande",
  module: "orders",
  version: 1,
  trigger: { type: "http" },
  route: { method: "POST", path: "/orders" },
  input: createOrderInput,
  emits: ["order.created"],
})
export class CreateOrderWorkflow implements WorkflowRun<Input> {
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run(input: Input) {
    const product = await this.product(input);
    if (product.stock < input.quantity) {
      throw new WorkflowError(409, "Not enough stock");
    }
    const { order } = await this.save(input, product);
    return order;
  }

  @Step()
  async product(input: Input) {
    const [productRow] = await this.db
      .select()
      .from(productsTable)
      .where(eq(productsTable.id, input.product_id))
      .limit(1);
    if (!productRow) {
      throw new WorkflowError(404, "Unknown product");
    }
    return productRow;
  }

  @Step({ transactional: true })
  async save(input: Input, product: StepOutput<CreateOrderWorkflow, "product">) {
    const [orderRow] = await this.db
      .insert(ordersTable)
      .values({ product_id: product.id, quantity: input.quantity })
      .returning();
    if (!orderRow) {
      throw new Error("orders: the row was not written");
    }
    const order = orderRow;
    await emit("order.created", {
      order_id: order.id,
      product_id: order.product_id,
      quantity: order.quantity,
    });
    return { order };
  }
}
```

Once lightened, the step `product` could be written like this. It is a sketch: the shape of the
helpers remains to be decided.

```ts
@Step()
async product(input: Input) {
  return dbGet(productsTable, { id: input.product_id }, { orFail: [404, "Unknown product"] });
}
```

This class is a provider of its Nest module, and can receive services by injection, including
`WORKFLOW_DB`: the database that follows the current step. Around it, a controller for the HTTP
trigger starts it through `this.workflows.run(CreateOrderWorkflow, body)`. A workflow triggered by
`order.created` is durable, executed by the engine.

### Versioning of the workflows

- **The keys of the steps come from the code** and are stable.
- **The tool compares two versions of the code of a workflow**, read as a model, step by step.
  - Compatible: adding a step at the end of the workflow, or changing a setting. There are two
    exceptions: changing the condition of an If or the items of a loop. Read again on replay, they
    would send a run that already went through `then` into `else` (an expression is recorded in the
    journal, and can become another expression).
  - Breaking:
    - deleting, reordering or replacing a step;
    - adding one in a block;
    - changing its operation, its table, its block or its event;
    - reading after a transaction a value it did not return;
    - changing the trigger.
  - A workflow that was HTTP has no run in progress: it does not change version, even if it becomes
    durable.
- **The rule: "A run keeps the code it started with until the end."** The detail is in ADR 0022.
- **A breaking change of a durable workflow creates a new version**, the `version` of its decorator,
  which keeps the name of the workflow. It is the tool that raises it, at commit, never the user.
  The old one stays in the code beside it (`FulfillOrderWorkflowV1`, in
  `fulfill-order.v1.workflow.ts`) for the runs that still use it. Its removal is suggested when no
  unfinished run uses it any more, never done by itself (statuses `draining` then `retired`).
- **The warning comes at deployment**, never while editing. `nocode check --env` compares the code
  with what is running, and says how many unfinished runs a change touches. A run whose version is
  in the code of no running instance is "blocked: version missing". The current version never goes
  down by itself.
- **The history of the changes is git**: there is no longer a publication number specific to the
  tool.

---

## 4. Durable execution engine

### 4.1 Decision: an in-house engine

For this product, execution is part of the value: inspecting a run step by step in the editor,
relaunching from a step, pinning a result to test what follows, versioning in our own way. n8n and
Windmill each have their own engine for this reason.

Alternatives studied:

- **DBOS Transact**: MIT library, Postgres alone, mature. Set aside to keep control of the model of
  the runs and of the observability.
- **TanStack Workflow**: an API very close to ours (`ctx.step`, `ctx.sleep`, `ctx.waitForEvent`),
  storage of one's choice, but still in v0.
- **Temporal, Hatchet, Restate, Inngest, Trigger.dev**: require a separate server, too heavy for
  each generated app.

The generated code only depends on the interface of `@repo/workflow`. An adapter to an existing
engine therefore remains possible later.

### 4.2 Execution model

- **Replay with memoisation.** Each time it resumes, the function of the workflow is executed again
  from the beginning. The steps already completed return their stored result instead of being
  executed again.
- **Postgres is the source of truth.** BullMQ (on Valkey) only serves to wake the runs and carries
  no state.
- **Determinism is checked by reading.** The generator puts each effect in a step. In code written
  by hand, the index reports an effect outside a step in `run`: `Date.now()`, `Math.random()`, an
  HTTP call, `this.db`.
- **The keys of the steps are paths** (`notify[3].sendMail`, `undo:charge.refund`), thanks to a
  `group` per iteration. A key that comes back in the same place is numbered (`log#2`).

### 4.3 Interface

The code of a workflow is ordinary (ADR 0023): its steps are methods, and the rest is imported from
`@repo/workflow`.

```ts
// A step: a decorated method, under its name.
declare function Step(options?: StepMethodOptions): MethodDecorator;

// The primitives: each finds its run through an AsyncLocalStorage.
declare function step<T>(
  key: string,
  fn: (info: StepInfo) => Promise<T> | T,
  options?: StepOptions<T>,
): Promise<T>;
declare function sleep(duration: Duration, options?: { key?: string }): Promise<void>;
declare function waitFor<E extends EventRef>(
  event: E,
  options: { match?: Record<string, unknown>; timeout: Duration; key?: string },
): Promise<PayloadOf<E> | null>;
declare function emit<E extends EventRef>(event: E, payload: PayloadOf<E>): Promise<void>;
declare function group<T>(name: string, work: () => Promise<T>): Promise<T>;
declare function rollback(options?: { scope?: "group" | "run" }): Promise<void>;
declare function stepInfo(): StepInfo;
declare function stepAwareDb(db: Db): Db;
```

- `StepMethodOptions`: number of attempts, backoff, execution in the transaction of the checkpoint,
  `onFailure`, `undo` (the method that undoes it, section 4.7), `key`, and `input`, what the journal
  shows of its arguments.
- `StepInfo`: the idempotency key of the step, to pass to external calls, and the number of the
  attempt.
- `stepAwareDb(db)`: the database, or the transaction of the checkpoint inside a transactional step.
- `group(name, …)`: the keys of what it contains are under `name`, one group per iteration; it also
  bounds what `rollback()` undoes.
- `emit` is an implicit memoised step, with the key `emit:<event>#<rank>`: a replay does not emit
  twice. The rank counts the emissions of the same place; in a step, it counts those of the step and
  the key is under its own. In a transactional step, the emission goes with the checkpoint and has
  nothing to memoise.
- A value goes through a codec before the journal: JSON stays as is, `Date`, `BigInt` and
  `undefined` are tagged. A step always returns the value as Postgres stored it, decoded, including
  the first time, so that the initial execution and the replay see the same thing.
- The primitives go through the internal context of the engine, `ctx` (the interface
  `WorkflowContext`), which does not leave the engine. It has two implementations: synchronous
  (HTTP, a step simply executes its function) or durable (each step is recorded).
- `sleep` and `waitFor` that wait never settle their promise: the runner gives the run back, taken
  up later by the wake-up, and nothing stays in memory. A `try` or a `finally` around them therefore
  sees nothing go by.

Sketch of the heart, in the internal `ctx`:

```ts
async step<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const done = this.completed.get(id);        // loaded as the run starts
  if (done) return done.output as T;          // already executed: return the stored result
  const output = await fn();
  await this.store.saveStep(this.runId, id, output);
  this.completed.set(id, { output });
  return output;
}
```

### 4.4 Guarantees and mechanisms

- **At least once** for external effects. Each step receives an idempotency key (`runId` + key of
  the step) to pass to external calls.
- **Exactly once** for database steps. The business write, the checkpoint and the events emitted go
  in the same transaction.
- **A lease per run** (`lease_owner`, `lease_until`), extended regularly by the worker.
- **At most three cuts in a row** (`cuts`): at the third with nothing recorded since the first, the step it
  was cut in fails, or the run outside of a step. A step that freezes or kills its application would do it
  again at each start. An application that stops when asked is not counted.
- **Anti-zombie guard.** Each checkpoint checks in its transaction that the lease still belongs to
  the worker; otherwise, the write is given up.
- **A single clock.** The decisions about time (lease, wake-up, delays) are compared with
  `clock_timestamp()` on the Postgres side (`now()` stays fixed at the start of the transaction,
  older than a lease for a long step), never with the clock of the worker.
- **Dispatcher of the outbox.** Woken by LISTEN/NOTIFY, with a periodic sweep as a fallback, because
  a notification can be lost.
- **Catch-up task.** Puts back in the queue the runs whose due time has passed (`wake_at`) or whose
  lease has expired. If Valkey loses its jobs, everything is taken up again from Postgres.

### 4.5 Scope of v1

**Included:** memoised steps, retries per step with backoff, `sleep`, `waitFor` with a time limit,
`emit`, journal of the run (inputs, outputs, duration and error of each step).

**Put off:** parallel branches, sub-workflows, concurrency limits, cancellation, error-handling
workflow, cron (BullMQ already handles it), versioning tools, purge of finished runs and old
emissions (section 5). The handling of failures per step and per block is described in section 4.7.
Done since: one run at a time per value (`oneAtATime`, ADR 0031).

### 4.6 Robustness tests (written before the engine)

1. Crash after the execution of a step but before its checkpoint: the step is replayed with the same
   idempotency key, and a database step executed in the transaction of the checkpoint is never
   applied twice.
2. Crash during a `sleep`: the run wakes at the expected time after a restart.
3. Two workers take up the same run at the same time: each step is executed only once.
4. Zombie worker, whose lease expires during a long step: its writes are rejected, and the run ends
   correctly on another worker.
5. Valkey emptied in the middle of execution: the catch-up task takes up all the due runs from
   Postgres.
6. Event emitted before the workflow reaches `waitFor`: the wait consumes it.
7. Two successive `waitFor` on the same event and a single emission: only the first wait is
   unblocked.
8. Dispatcher interrupted then restarted: no run is created twice.
9. `waitFor` that times out: it returns `null` and the workflow goes on.
10. Step that fails twice then succeeds, with three attempts allowed: the run succeeds. Attempts
    used up: the run fails.

### 4.7 Handling failures

Everything is optional and is set in the editor: the user keeps complete control. Without settings,
the behaviour does not change: a step that fails for good stops the run, and nothing is undone.

**Settings of a step:**

| Setting               | Choice                                                                                     | Default   |
| --------------------- | ------------------------------------------------------------------------------------------ | --------- |
| `attempts`, `backoff` | Number of attempts and delay                                                               | 1 attempt |
| `onFailure`           | `fail` (stop the run), `skip` (go on with a fallback value), `steps` (execute other steps) | `fail`    |
| `undo`                | None, or steps that undo this one, with their own attempts                                 | None      |

`onFailure` is about the step that has just failed: what do we do now? `undo` is about a step that
succeeded: how do we undo it if something fails later?

**Setting of the workflow:** if the run fails, undo automatically (by default) or undo nothing:
`rollbackOnFailure` in its decorator. This only concerns the steps that have an `undo`.

**One at a time:** a workflow that reads, decides then writes gets it wrong when two runs do it
together. `oneAtATime` in its decorator has them go one after the other, all of them or by the value
of a field of the input (ADR 0031).

**Two more blocks**, at the same level as `if` and the loop:

- `try`, with its `catch` and its `finally`: those of JavaScript. `onFailure` is only a shortcut for
  it, for a single step.
- `rollback()`, in a `catch`. By default it undoes the steps of the nearest `group`
  (`scope: "group"`), or the whole run (`scope: "run"`).

```ts
// Three attempts, a 1 s delay that doubles, and a method that undoes it.
@Step({ attempts: 3, backoff: "1s", undo: "cancelLabel" })
async label(order: Order) {
  return httpRequest({ method: "POST", url, body: { order: order.id } });
}

// Called with what label returned, then its arguments.
@Step({ attempts: 5 })
async cancelLabel(label: HttpResponse) {
  return httpRequest({ method: "DELETE", url: `${url}/${label.body.id}` });
}

// On failure, go on with a fallback value.
@Step({ onFailure: { action: "skip", value: null } })
async notify() {
  return httpRequest({ method: "POST", url: notifyUrl });
}

// A Try block, its parts "On failure" and "Always", in a group.
await group("shipping", async () => {
  try {
    /* … */
  } catch {
    await rollback();
    await emit(shippingFailedEvent, { order_id: input.order_id });
  } finally {
    await emit(shippingDoneEvent, { order_id: input.order_id });
  }
});
```

**Rules of the engine:**

- A crash never triggers a rollback: the run simply resumes. Only a real failure counts.
- The `undo`s are executed from the most recent to the oldest, only for the completed steps.
- An `undo` that fails after its attempts does not stop the next ones. The run ends as `failed`, and
  the journal shows the failed `undo`.
- An `undo` is a memoised step: a `rollback` in a `catch` followed by a failure of the run undoes
  nothing twice.
- If a `catch` handles the failure, the run goes on and nothing is undone automatically.
- `finally` is executed after the `try` and the `catch`, whether they succeeded or failed, but never
  at a pause or a crash. It comes before the automatic rollback of the run. If it fails, its error
  replaces the previous one, as in JavaScript.
- A skipped step takes the status `skipped`, and its fallback value is memoised so that the replay
  sees the same one.

**In the engine:** `@Step` has `undo` and `onFailure`, `rollback` is imported, and the decorator of
the workflow has `rollbackOnFailure`. `undo` names the method that undoes the step: it receives the
output of the step, then its arguments, and its steps are under `undo:<key>`. The editor reads and
writes these settings in the decorator (section 3). `try`, `catch` and `finally` are those of
JavaScript: a pause is a promise that never settles, so it goes through neither the `catch` nor the
`finally`, and `finally` is only executed at the real end of the block (ADR 0023). The steps of
`undo`, `catch` and `finally` are ordinary memoised steps, with their own keys. There is neither a
new table nor a migration: `status` is a `text` without an SQL constraint.

**Limits:**

- An `undo` may be executed several times: it must be idempotent.
- A step that died in the middle of its work has an unknown effect: it is not undone by default.
- An event already emitted cannot be taken back, but an `undo` can emit another one that compensates
  for it.
- An HTTP workflow runs without durability: an `undo` in progress is lost if the process dies. The
  editor allows it, with a warning.

**Later:** "relaunch from a step" and an operator's manual skip (section 4.1) will come with the
inspection of the runs, because they must reopen a finished run. The error handler at the level of
the workflow and the notifications stay after v1.

---

## 5. Schema of the tables

Postgres schema `wf`, in the same database as the data of the app: this is what allows a database
step and its checkpoint to go in the same transaction. Identifiers in UUIDv7 (`uuidv7()` native to
Postgres 18), sorted in time.

### `workflows` — identity

| Column            | Type        | Constraints / role                                      |
| ----------------- | ----------- | ------------------------------------------------------- |
| `id`              | uuid        | PK, default `uuidv7()`                                  |
| `slug`            | text        | unique                                                  |
| `name`            | text        |                                                         |
| `enabled`         | boolean     | default `true`; disables a workflow without deleting it |
| `current_version` | int         | version that receives the new runs                      |
| `created_at`      | timestamptz | default `now()`                                         |
| `updated_at`      | timestamptz |                                                         |

### `workflow_versions` — deployed versions

| Column             | Type        | Constraints / role                          |
| ------------------ | ----------- | ------------------------------------------- |
| `workflow_id`      | uuid        | PK (with `version`), FK → `workflows.id`    |
| `version`          | int         | PK (with `workflow_id`)                     |
| `definition`       | jsonb       | what the code says of the deployed version  |
| `hash`             | text        | hash of that content                        |
| `trigger_type`     | text        | `http`, `event`, `cron`, `table`, `discord` |
| `trigger_event_id` | uuid        | FK → `events.id`, nullable                  |
| `status`           | text        | `active`, `draining`, `retired`             |
| `created_at`       | timestamptz |                                             |

In the generated app, this table is a **mirror of the code**: as it starts, each application writes
in it the versions of its durable workflows. It also writes the HTTP version of a workflow that
keeps a durable version in its code; that version becomes the current one, and the old one no longer
receives new runs. An HTTP workflow without a durable version is not in it: it runs in the request.
The version number comes from the `version` of the decorator (section 3), not from the hash: a
version already written takes again the definition, the hash and the trigger of the code; the hash
is only kept, for the versioning tools to come. Nobody writes in it by hand.

### `runs` — executions

| Column                  | Type        | Constraints / role                                                                        |
| ----------------------- | ----------- | ----------------------------------------------------------------------------------------- |
| `id`                    | uuid        | PK                                                                                        |
| `workflow_id`           | uuid        | FK → `workflows.id`                                                                       |
| `version`               | int         |                                                                                           |
| —                       | —           | Composite FK (`workflow_id`, `version`) → `workflow_versions`                             |
| `status`                | text        | `pending`, `running`, `sleeping`, `waiting`, `paused`, `completed`, `failed`, `cancelled` |
| `input`                 | jsonb       |                                                                                           |
| `output`                | jsonb       |                                                                                           |
| `error`                 | jsonb       |                                                                                           |
| `trigger_occurrence_id` | uuid        | FK → `event_occurrences.id`, nullable; the emission that started the run                  |
| `idempotency_key`       | text        | unique, nullable                                                                          |
| `lease_owner`           | text        | nullable                                                                                  |
| `lease_until`           | timestamptz | nullable                                                                                  |
| `cuts`                  | int         | default 0: how many times in a row its execution was cut with nothing recorded            |
| `wake_at`               | timestamptz | next due time (sleep or time limit of a wait)                                             |
| `emissions_after`       | bigint      | nullable; last `seq` of an emission at creation: the next ones are for its `waitFor`      |
| `created_at`            | timestamptz |                                                                                           |
| `finished_at`           | timestamptz | nullable                                                                                  |

### `steps` — journal

| Column                  | Type        | Constraints / role                                            |
| ----------------------- | ----------- | ------------------------------------------------------------- |
| `run_id`                | uuid        | PK (with `step_key`), FK → `runs.id`                          |
| `step_key`              | text        | PK; path of the step (`notify[3].send-mail`)                  |
| `kind`                  | text        | `step`, `sleep`, `wait`                                       |
| `status`                | text        | `pending`, `running`, `completed`, `failed`, `skipped`        |
| `attempts`              | int         | default 0                                                     |
| `interruptions`         | int         | default 0: how many times it was started again after a cut    |
| `input`                 | jsonb       | resolved inputs, for display                                  |
| `output`                | jsonb       | capped size                                                   |
| `error`                 | jsonb       |                                                               |
| `wake_at`               | timestamptz | `sleep`: wake-up time; `wait`: time limit                     |
| `event_id`              | uuid        | FK → `events.id`; event waited for (`wait`)                   |
| `match`                 | jsonb       | correlation criterion (`wait`)                                |
| `matched_occurrence_id` | uuid        | FK → `event_occurrences.id`; emission that unblocked the wait |
| `started_at`            | timestamptz |                                                               |
| `finished_at`           | timestamptz |                                                               |

Constraint: uniqueness of (`run_id`, `matched_occurrence_id`) when the column is filled in. One
emission can only unblock one wait of a run.

### `events` — catalogue

| Column           | Type        | Constraints / role                   |
| ---------------- | ----------- | ------------------------------------ |
| `id`             | uuid        | PK                                   |
| `name`           | text        | unique (`orders.created`)            |
| `source`         | text        | `table`, `http`, `discord`, `custom` |
| `payload_schema` | jsonb       | JSON Schema of the payload           |
| `description`    | text        |                                      |
| `created_at`     | timestamptz |                                      |

### `event_occurrences` — emissions (outbox and history)

| Column            | Type        | Constraints / role                             |
| ----------------- | ----------- | ---------------------------------------------- |
| `id`              | uuid        | PK                                             |
| `event_id`        | uuid        | FK → `events.id`                               |
| `payload`         | jsonb       |                                                |
| `source_run_id`   | uuid        | FK → `runs.id`, nullable                       |
| `source_step_key` | text        | nullable                                       |
| `seq`             | bigint      | identity; the order of recording               |
| `created_at`      | timestamptz |                                                |
| `dispatched_at`   | timestamptz | null as long as the emission is not dispatched |

The clock of Postgres may go back: that of a virtual machine whose host sets it right (under Docker
Desktop, nearly a second about every thirty seconds). An emission made just after a step back would
then carry a `created_at` earlier than that of a run created just before, and its `waitFor` would
miss it. "Since the start of the run" is therefore decided by the order of recording: an emission
counts for a run if its `seq` exceeds the `emissions_after` of the run, read on the sequence at its
creation. The owner validated this column on 10 November 2026. A run created before it
(`emissions_after` null) keeps the rule by `created_at`. The time limit of a wait stays on the
clock: a step back may have it accept an emission late by its duration, never miss one that is in
time.

The circular reference between `runs` and `event_occurrences` is intended. To allow the purge, the
nullable references to an emission or a run (`trigger_occurrence_id`, `matched_occurrence_id`,
`source_run_id`) are `on delete set null`, and `steps.run_id` is `on delete cascade`.

### `instances` — the running processes

| Column        | Type        | Constraints / role                                                   |
| ------------- | ----------- | -------------------------------------------------------------------- |
| `id`          | uuid        | PK, the identifier of the instance                                   |
| `app`         | text        | the identifier of the application (`apps/<id>`)                      |
| `commit`      | text        | the one the process runs (`APP_COMMIT`), nullable                    |
| `description` | jsonb       | workflows, routes, emissions, waits, events and versions of its code |
| `started_at`  | timestamptz |                                                                      |
| `seen_at`     | timestamptz | its heartbeat, every 10 s                                            |

Added by ADR 0022, validated by the owner on 22 November 2026. An application is running if one of
its instances was seen less than 30 s ago; a row not seen for 24 h is deleted. Any API of the
environment thus reads the whole project, with a single key.

### Indexes

| Table               | Index                                                                   | Use                            |
| ------------------- | ----------------------------------------------------------------------- | ------------------------------ |
| `runs`              | `wake_at`, partial where `status in ('pending', 'sleeping', 'waiting')` | catch-up task                  |
| `runs`              | `lease_until`, partial where `status = 'running'`                       | expired leases                 |
| `runs`              | (`workflow_id`, `created_at desc`)                                      | list of the runs in the editor |
| `runs`              | (`created_at desc`, `id desc`)                                          | runs of the admin API          |
| `runs`              | (`workflow_id`, `finished_at`), partial where `status = 'failed'`       | failures of the last 24 h      |
| `steps`             | `event_id`, partial where `kind = 'wait' and status = 'pending'`        | open waits                     |
| `event_occurrences` | `created_at`, partial where `dispatched_at is null`                     | queue of the dispatcher        |
| `event_occurrences` | (`event_id`, `seq`)                                                     | events that arrived early      |
| `event_occurrences` | GIN on `payload`                                                        | correlation `payload @> match` |
| `workflow_versions` | `trigger_event_id`, partial where `status = 'active'`                   | subscriptions                  |

A run is created with `wake_at = now()`: if its wake-up never reaches Valkey, the catch-up task
takes it up. The wake-up carries this `wake_at`: if the clock of Postgres goes back in the meantime,
the worker takes the run all the same, as long as its `wake_at` has not changed.

### Safeguards

- Cap the size of the step outputs (a few hundred KB): an output that is too large makes the step
  fail, without truncation, because the replay reads this value again.
- Purge the finished runs and the old emissions, otherwise `steps` and `event_occurrences` grow
  indefinitely.

---

## 6. Events

- **Catalogue.** The generator automatically declares the events of each table (`orders.created`,
  `orders.updated`, `orders.deleted`); the user declares their custom events in the editor. The
  catalogue is synchronised as the app starts: each application declares in it the events it emits,
  waits for or that start its workflows, and `createEngine` refuses a workflow whose application
  does not declare the event that starts it.
- **Validation.** Each emission is validated against its schema (Zod on the code side, a JSON Schema
  copy stored for the editor).
- **Table triggers.** A Postgres trigger writes the emission in `event_occurrences`: even a change
  made by hand in SQL produces the event.
- **Dispatch.** In one transaction, the dispatcher creates the runs of the subscribed workflows
  (`idempotency_key` = identifier of the emission + workflow), completes the matching waits and
  fills in `dispatched_at`.
- **Correlation of the waits.** Filter on `event_id`, then check that the payload contains the
  criterion: `payload @> match`.
- **Event that arrived early (default decision).** `waitFor` also consumes the matching emissions
  that arrived since the start of the run. Each emission only unblocks one wait per run.
- **Evolution of the payload schemas (v1).** Only adding optional fields is allowed, and the
  generator checks it. The real versioning of the events will come later.

---

## 7. Roadmap

We build from the bottom up: each layer is the target of the one above.

**Phase 0 — the engine (the largest technical risk)**

1. Drizzle schema of the six tables in `packages/workflow` (`@repo/workflow`), migrations in
   `packages/db/migrations` with those of the app (ADR 0005).
2. Robustness tests (section 4.6), written before the engine.
3. Minimal engine: `step`, `sleep`, `waitFor`, `emit`, runner with lease and replay, dispatcher of
   the outbox, catch-up task, until all the tests pass.
4. A workflow `create-order` written by hand in a Nest app of the template: HTTP trigger,
   synchronous, then a workflow triggered by the event that follows.
5. A simple run viewer (timeline of the `steps` table): debugging tool of the engine and first brick
   of the editor.

**Phase 1 — the definition format.** Zod spec of the documents in `packages/definition`: app,
tables, events, workflows and custom blocks. HTTP and event triggers to begin with. Short catalogue
of operations: `db.get`, `db.insert`, `db.update`, `if`, `loop`, `transaction`, `try`, `rollback`,
`fail`, `emit`, `sleep`, `wait_for`, `http.request`, `code`, `custom`, with the failure settings of
section 4.7. `create-order` and `fulfill-order` in JSON must pass the validation. This JSON format
has since been replaced by TypeScript (ADR 0019); its schemas remain the in-memory model of the
editor.

**Phase 2 — the generator, back end only.** Definition as input; workflow functions, Drizzle schema
of the user tables and Nest controllers as output, in `packages/generator`. Criterion: the code
generated for `create-order` is equivalent to the one written by hand in phase 0. Then, the
comparison of versions (compatible or breaking).

**Phase 2b — the full monorepo.** In this order:

1. The modules in the format, and the code arranged by module like a project written by hand;
   `app.module.ts` and `schema.ts` are generated. Done.
2. The template of the generated monorepos and our generators: the whole monorepo, without
   `template-monorepo`. Done: `packages/generator/base`, with its own copy of the engine.
3. Several applications per project, and the shared packages. Done: one document per application,
   the API model of the base copied for each one, one package per module whose events or blocks
   several applications use. The engine of each application has its wake-up queue and only takes the
   runs of its workflows; the events go from one application to the other through the outbox.
4. The regeneration by three-way merge. Done, locally (`generate`): the platform keeps the base, and
   merges file by file through `git merge-file`. Replaced by ADR 0019: the git repository is the
   reference, and there is no more regeneration. The three-way merge now only serves a draft that
   started from an older commit. Since ADR 0030, the code of the tool is updated in a project
   through a merge request.

**Phase 3 — the editor.** The run viewer of phase 0 (stage 5) becomes its first screen, then the
step stack editor. The canvas, the live preview and the other targets (bot, web, mobile) come after.
Decided with the owner: the tool centralises the runs of all the projects, whether they run locally
or on a server. Each generated project has an admin API (`/admin/v1`, one key per API, described in
its OpenAPI), which the server of the tool calls for each environment of the project (its URL and
its key, kept encrypted); a user who leaves the tool keeps it for their own tools. No accounts as
long as the tool only runs on the owner's machine; the editor speaks French (since 15 December 2026,
English by default, with French in the settings). In this order:

1. The admin API for reading, in the generated projects: the workflows, the runs, a run and its
   steps, a step and its values. Done.
2. The projects and their environments in the tool, then the centralised viewer. Done: the tables
   `projects` and `environments`, the key of each environment sealed with `ENVIRONMENT_KEYS_SECRET`,
   the relay to `/admin/v1` with a 5 s time limit and the contract checked (424 and its problem when
   the environment does not answer as it should); the home page, the page of a project and that of a
   run, in French, a run in progress read again every 2 s. check-project puts the real answers of
   the witness project through the contract of the tool.

   The redesign of the interface, decided by the owner on 10 November 2026: a dark console, the
   sidebar and the panel that follows the keyboard, in the centre a real table of runs and its query
   bar, the charts as the home page of each environment; ECharts for the charts, a timeline in SVG,
   CodeMirror 6 for the values. The admin API stays in v1 and grows by revisions, which the tool
   reads in `GET /admin/v1/meta`. In batches:
   - Batch 1, done: the console on today's API and revision 1 (`meta`, the counts of the unfinished
     runs, the full run with the role and the error of each step, the state of the engine, a
     separate read-only pool with a 4 s limit, a 400 relayed as a 400, the source maps of the
     generated projects).
   - Batch "Console by application", decided by the owner on 11 November 2026, before batch 2: the
     console arranged as Project → Environment → Applications, from the accepted hybrid mock-up. The
     applications are declared by hand in the tool, each with its address and its key in each
     environment; revision 2 (`meta` says which application answers, `GET /admin/v1/app` describes
     it: its workflows, their trigger in words, what they emit and wait for, its events, what it
     serves; the last failure and the delays of each workflow). The runs stay one list per
     environment, read by a single API, and the tool spreads the figures between the applications.
     Then the Dashboard, the Flow (a canvas in the manner of an entity diagram), Workflows, the page
     of an application, the guided pages and the deletion in the manner of GitHub.
   - Batch 2, done: revision 3 (period, version, several statuses, duration, error text, step, sort,
     search in the input, and the facets), the query bar, the facets, the views saved per project in
     the tool (ADR 0018).
   - Batch 3, done: the statistics (starts per interval, percentiles of active or total duration,
     steps, grouped errors) and the charts. The statistics became revision 8 (ADR 0026, 9 December
     2026), revision 4 having been taken by `meta.branch`.
   - Batch 4, done: stage 3 below, with production safeguards.

3. Done (12 December 2026): the actions: cancel, pause and resume, retry a failed run from the step
   that failed, relaunch with the same input, enable and disable a workflow. Cancelling undoes
   nothing; a pause takes the status `paused` (accepted by the owner: `status` is a `text` without a
   constraint, there is no migration). A run in progress finishes its step, then stops before the
   next one: the guard of the worker checks its lease, and the status only stops it before the next
   step (ADR 0028, 12 December 2026, which also sets the refusals and the safeguards; revision 10 of
   the admin API).
4. The runs laid on the stack of their workflow.

The following stages were reviewed by ADR 0019 (13 November 2026), then by ADR 0020 (15 November
2026), which sets:

- the four environments;
- the executor;
- the file suffixes;
- the functions in place of the blocks;
- the first batch.

The final mock-up (60 screens) comes before the development.

5. The execution server and the repository:
   - the executor and its list of actions, the single image of the tool (ADR 0021);
   - a project without a remote repository (local git), or the URL and the token of a repository;
   - the branches per environment, and the protected branches;
   - the drafts, the "Changes" dialog and the commit;
   - Dev redeployed in the executor at each commit on `dev`.
6. The explorer of all the files, and the code editor (CodeMirror, with the language server of the
   executor).
7. Local read by the browser, and the test mode on Local (on Dev too since 9 December 2026). Then
   the lightened conventions of the code (section 3), the index of the elements, the flowchart and
   the stack, for reading. The heart of the editor: what a step can reference, and the operations
   allowed at a place.
8. Visual editing: the reprinting, and its round-trip tests on Boutique. The documentation of a
   workflow (its `description` in Markdown) is changed there, with the same preview as the console
   (asked for by the owner on 12 November 2026).
9. Safe changes at deployment:
   - `nocode check --env`;
   - the status "blocked: version missing";
   - the refusals left open: a route with a parameter that captures another, a removed column that
     an old version uses.
10. The functions and the calls of workflows, which change the engine; the Database page (data,
    schema) and the table events.
11. The API routes, asked for by the owner on 8 December 2026, in the manner of Xano. A route is
    created and changed in the editor without a workflow, for a simple `GET` or `PATCH`, and without
    a workflow of a single step to carry it:
    - it is a method of the controller of its module (`@Get(":id")`, `@Patch(":id")`), where a
      workflow route calls `this.workflows.run(…)`;
    - its method and its path, its path parameters, its query and its body, validated by zod in the
      table of fields of G3, then its response;
    - its body is made of actions, like a function: Read, Insert, Update (the known part of
      Drizzle), an HTTP call, and a "Code" action for the rest; no steps, because a route is not
      durable and nothing is replayed in it;
    - it can call a function, as ordinary code outside a run;
    - it can call a workflow: start one without waiting, through the event that triggers it, or
      execute an HTTP workflow and return its result (`this.workflows.run`), since a durable
      workflow is not waited for in a request (ADR 0019).

    To be settled before building it:
    - who can call it (a guard, a key);
    - the responses it says by itself: 404 when the row read is missing, 400 for a refused body.

    What the console shows of a route, which has no run, is settled by ADR 0027: its requests, its
    errors and its durations in Performance, its lines in the Logs.

12. The minimal project (ADR 0025), asked for by the owner on 9 December 2026: the core alone at
    creation, then the pieces (an API, the database, the engine) brought by the first part that
    needs them, and removed by the user when they are no longer used. Started: the generator makes
    the core alone and the core with the database; an API without them comes next.
13. Later:
    - GitHub and GitLab through their API (PRs, webhooks, protected branches), with the history;
    - the opening to users and their accounts;
    - the env values in the tool;
    - the data types;
    - the desktop application;
    - the MCP connector and the AI assistant.

---

## 8. Open decisions

- **Event that arrived early:** behaviour of section 6 (default decision, to be confirmed).
- **Name of the table** `event_occurrences`.
- **Live preview:** infrastructure to be designed.
- **Mobile target:** to be added to the base of the generated monorepos.
- **Handling of workflow errors** (error handler, notifications): after v1. The handling of failures
  per step and per block is decided in section 4.7.
- **The editor:**
  - the vocabulary ("Undo", "To undo", "On failure", "Always"), which the mock-up applies;
  - the status "blocked";
  - Safari for the reading of Local (ADR 0020).

---

## 9. Prompt for Claude Code

Before using it: copy this document in the repository of the platform, at `docs/nocode/design.md`,
then paste the prompt below in Claude Code.

```text
You are working in the repository of my no-code platform, created from my monorepo template (pnpm, Turborepo, TypeScript, NestJS, Drizzle, PostgreSQL, Valkey/BullMQ, Vitest, oxlint/oxfmt).

Before anything else:
- Read AGENTS.md, the README, docs/decisions/ and the structure of apps/, packages/ and tooling/, to respect the existing conventions (@repo/* packages, shared tsconfig presets, #src/* imports, versions declared in the pnpm catalog).
- Then read docs/nocode/design.md: it is the source of truth of the decisions. If it is missing, stop and ask me for it.
- Do not question the decisions of the document (in-house engine, Postgres as the source of truth, BullMQ only for the wake-up, schema of the tables). If you see a real problem, report it before coding instead of deviating.
- Do not change any dependency version without asking me. For Drizzle and BullMQ, check the exact syntax of the installed version instead of assuming it.

Goal: phase 0 of the roadmap (section 7), stages 1 to 3. This is the durable execution engine, in a new package packages/workflow (@repo/workflow). Work in four stages and stop for review at the end of each one.

Stage A — Plan
Explore the repository, then propose a short plan: tree of the package, division into modules (store, runner, ctx, dispatcher, catch-up task, wake-up through BullMQ), test strategy (test Postgres and Valkey databases, isolation between tests, fault injection). Wait for my approval before coding.

Stage B — Schema
Implement in Drizzle the six tables of section 5 in the Postgres schema `wf`, with all the constraints and all the indexes listed:
- composite primary keys;
- on runs, the two overlapping foreign keys (workflow_id alone, and the pair workflow_id + version);
- the intended circular reference between runs and event_occurrences;
- the partial indexes, the GIN on event_occurrences.payload, the partial uniqueness of (run_id, matched_occurrence_id).
Identifiers with uuidv7() native to Postgres 18. Generate the migration and check that it applies on an empty database.

Stage C — Robustness tests, before the engine
Write with Vitest, against a real Postgres and a real Valkey, the ten scenarios of section 4.6.
- For most of them, use fault injection points in the runner: test hooks that interrupt the execution at a precise place, for example just before a checkpoint is written.
- Add at least one test that starts workers in child processes and kills them with SIGKILL.
- Use short durations (a few hundred milliseconds) rather than a simulated clock, since the decisions about time are made with now() on the Postgres side.
At the end of this stage, the tests compile and fail.

Stage D — Engine
Implement the engine according to section 4 until all the tests pass. Non-negotiable rules:
- Replay with memoisation: the keys of the steps are paths, and a ctx is specific to each iteration and each branch.
- All the decisions about time (lease, wake-up, delays) are compared with now() on the Postgres side, never with the clock of the worker.
- Each checkpoint write checks in its transaction that the lease still belongs to the worker; otherwise it is given up.
- A step can be executed in the transaction of its checkpoint, with the emissions it produces.
- BullMQ carries no state: if Valkey is emptied, the catch-up task takes everything up again from Postgres.
- waitFor also consumes the matching emissions that arrived since the start of the run, and each emission only unblocks one wait per run.
- The dispatcher creates the runs, completes the waits and fills in dispatched_at in one transaction; it is woken by LISTEN/NOTIFY, with a periodic sweep as a fallback.
- No dependency on an external workflow engine.
- Out of scope: parallel branches, sub-workflows, concurrency limits, cancellation, error handler, cron, versioning tools.

The checks of the repository (lint, format, typecheck) must pass at the end of each stage.

Final deliverable: a summary of what was done, any deviations from the design document with their justification, and the list of the tests with their status.
```
