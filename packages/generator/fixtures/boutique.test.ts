import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import type { INestApplication } from "@nestjs/common";
import { type Db, gadgetsTable, ordersTable, productsTable, wfRuns, wfSteps } from "@repo/db";
import { createEngine, type Engine } from "@repo/workflow";
import { and, eq, sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import type { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createOpenApiDocument } from "#src/app.setup";
import { DB } from "#src/database";
import { CreateOrderWorkflow } from "#src/orders/workflows/create-order.workflow";
import { apiClient, startApp } from "#src/testing";
import { VALKEY } from "#src/valkey";
import { WorkflowMetadata } from "#src/workflows/workflow.decorator";
import { ENGINE, WORKFLOW_CATALOG, type WorkflowCatalog } from "#src/workflows/workflows.module";

// Copied into the project that `pnpm --filter @repo/generator check-project` generates from the
// fixtures: the generated code, run against the Postgres and the engine of that project, as a
// user runs it. The first describe repeats the tests of `create-order` written by hand, which the
// platform kept until the generator matched it (PR #2): that is what "equivalent" means.

vi.setConfig({ testTimeout: 20_000, hookTimeout: 30_000 });

const quiet = { warn() {} };

/** What the app found: the workflows of its modules, by class, and their events. */
const catalogOf = (app: INestApplication) => app.get<WorkflowCatalog>(WORKFLOW_CATALOG);

async function createProduct(db: Db, stock: number) {
  const [row] = await db.insert(productsTable).values({ name: "A book", stock }).returning();
  if (!row) {
    throw new Error("The product was not created");
  }
  return row;
}

async function createGadget(db: Db, parentId: string | null = null) {
  const [row] = await db
    .insert(gadgetsTable)
    .values({ title: `gadget-${randomUUID()}`, parent_id: parentId })
    .returning();
  if (!row) {
    throw new Error("The gadget was not created");
  }
  return row;
}

async function gadgetOf(db: Db, gadgetId: string) {
  const [row] = await db.select().from(gadgetsTable).where(eq(gadgetsTable.id, gadgetId));
  return row;
}

async function stockOf(db: Db, productId: string) {
  const [row] = await db.select().from(productsTable).where(eq(productsTable.id, productId));
  return row?.stock;
}

function ordersOf(db: Db, productId: string) {
  return db.select().from(ordersTable).where(eq(ordersTable.product_id, productId));
}

it("gives every type of column its column", () => {
  const config = getTableConfig(gadgetsTable);
  const column = (name: string) => config.columns.find((item) => item.name === name)!;

  expect(column("title").getSQLType()).toBe("text");
  expect(column("title").notNull).toBe(true);
  expect(column("title").isUnique).toBe(true);
  expect(column("weight").getSQLType()).toBe("double precision");
  expect(column("weight").notNull).toBe(false);
  expect(column("active").getSQLType()).toBe("boolean");
  expect(column("active").default).toBe(true);
  expect(column("released").getSQLType()).toBe("timestamp with time zone");
  expect(column("released").default).toEqual(new Date("2030-01-01T00:00:00.000Z"));
  expect(column("spec").getSQLType()).toBe("jsonb");
  expect(config.foreignKeys).toHaveLength(1);
});

describe("the project generated from the definition", () => {
  let app: INestApplication;
  let db: Db;
  let engine: Engine;
  let service: Server;
  let serviceUrl: string;
  const received: {
    method: string;
    url: string;
    idempotencyKey: string;
    shop: string | undefined;
    body: string;
  }[] = [];
  const failures = new Map<string, number>();

  beforeAll(async () => {
    app = await startApp();
    db = app.get<Db>(DB);
    engine = app.get<Engine>(ENGINE);
    await engine.sync();
    await engine.start();
    // A remote service: it refuses a call as many times as the path says, then accepts.
    service = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const url = request.url ?? "";
        received.push({
          method: request.method ?? "",
          url,
          idempotencyKey: String(request.headers["idempotency-key"]),
          shop: request.headers["x-shop"] as string | undefined,
          body: Buffer.concat(chunks).toString(),
        });
        const key = `${request.method} ${url}`;
        const left = failures.get(key) ?? 0;
        if (left > 0) {
          failures.set(key, left - 1);
          response.writeHead(500).end();
          return;
        }
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ id: "label-1" }));
      });
    });
    await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
    serviceUrl = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => service.close(resolve));
    await app.close();
  });

  const client = () => apiClient(app);

  function post(body: object) {
    return client().then((agent) => agent.post("/orders").send(body));
  }

  function untilDecided(productId: string, count = 1) {
    return vi.waitFor(
      async () => {
        const rows = await ordersOf(db, productId);
        expect(rows.filter((row) => row.status !== "pending")).toHaveLength(count);
        return rows;
      },
      { timeout: 15_000, interval: 50 },
    );
  }

  /** Starts a job against a path of its own, and waits for the end of the run. */
  async function runJob(slug: string, productId: string, path = randomUUID()) {
    const url = `${serviceUrl}/${path}`;
    const runId = await engine.trigger(slug, { product_id: productId, url });
    const run = await vi.waitFor(
      async () => {
        const [row] = await db.select().from(wfRuns).where(eq(wfRuns.id, runId));
        expect(["completed", "failed"]).toContain(row?.status);
        return row!;
      },
      { timeout: 15_000, interval: 25 },
    );
    return { status: run.status, runId, path };
  }

  const callsTo = (path: string, method?: string) =>
    received.filter((call) => call.url.includes(path) && (!method || call.method === method));

  describe("create-order, as orders.test.ts tests it written by hand", () => {
    it("documents a route from the decorator of its workflow, as it says it when the app starts", () => {
      const operation = createOpenApiDocument(app).paths["/orders"]?.post;
      const options = Reflect.getMetadata(WorkflowMetadata.KEY, CreateOrderWorkflow) as {
        name?: string;
      };

      expect(options.name).toBe("Créer une commande");
      expect(operation?.summary).toBe(options.name);
    });

    it("creates a pending order, then the workflow confirms it and takes the stock", async () => {
      const book = await createProduct(db, 5);

      const { status, body } = await post({ product_id: book.id, quantity: 2 });

      expect(status).toBe(201);
      expect(body).toMatchObject({ product_id: book.id, quantity: 2, status: "pending" });
      expect(typeof body.created_at).toBe("string");
      const [order] = await untilDecided(book.id);
      expect(order).toMatchObject({ id: body.id, status: "confirmed" });
      expect(await stockOf(db, book.id)).toBe(3);
    });

    it("answers 404 for a product that does not exist, and creates nothing", async () => {
      const productId = randomUUID();

      const { status, body } = await post({ product_id: productId, quantity: 1 });

      expect(status).toBe(404);
      expect(body.message).toBe("Unknown product");
      expect(await ordersOf(db, productId)).toEqual([]);
    });

    it("answers 409 when the stock is short, and creates nothing", async () => {
      const book = await createProduct(db, 1);

      const { status, body } = await post({ product_id: book.id, quantity: 2 });

      expect(status).toBe(409);
      expect(body.message).toBe("Not enough stock");
      expect(await ordersOf(db, book.id)).toEqual([]);
      expect(await stockOf(db, book.id)).toBe(1);
    });

    it.each([
      ["a quantity of zero", { product_id: randomUUID(), quantity: 0 }],
      ["a quantity that is not an integer", { product_id: randomUUID(), quantity: 1.5 }],
      ["an id that is not a uuid", { product_id: "nope", quantity: 1 }],
      ["no product", { quantity: 1 }],
    ])("refuses %s", async (_name, body) => {
      expect((await post(body)).status).toBe(400);
    });

    it("gives the last unit to one order only, whatever arrives at the same time", async () => {
      const book = await createProduct(db, 1);

      const responses = await Promise.all([
        post({ product_id: book.id, quantity: 1 }),
        post({ product_id: book.id, quantity: 1 }),
      ]);

      const accepted = responses.filter((response) => response.status === 201);
      expect(accepted.length + responses.filter((r) => r.status === 409).length).toBe(2);
      const rows = await untilDecided(book.id, accepted.length);
      expect(rows.filter((row) => row.status === "confirmed")).toHaveLength(1);
      expect(await stockOf(db, book.id)).toBe(0);
    });

    it("creates no order when its event cannot be recorded", async () => {
      const book = await createProduct(db, 5);
      const knowsNothing = createEngine({
        db,
        connection: app.get<Redis>(VALKEY),
        workflows: [],
        events: [],
        logger: quiet,
      });

      await expect(
        knowsNothing.runSync(catalogOf(app).definitions.get(CreateOrderWorkflow)!, {
          product_id: book.id,
          quantity: 1,
        }),
      ).rejects.toThrow("Unknown event");

      expect(await ordersOf(db, book.id)).toEqual([]);
      await knowsNothing.stop();
    });
  });

  describe("what a request sends and gets", () => {
    it("reads a path parameter, and gives dates as ISO strings", async () => {
      const book = await createProduct(db, 5);
      const [order] = await db
        .insert(ordersTable)
        .values({ product_id: book.id, quantity: 1 })
        .returning();

      const { status, body } = await (await client()).get(`/generated-orders/${order?.id}`);

      expect(status).toBe(200);
      expect(body).toEqual({
        id: order?.id,
        product_id: book.id,
        quantity: 1,
        status: "pending",
        created_at: order?.created_at.toISOString(),
      });
    });

    it("answers 404 from or_fail, and 400 for a path parameter that is not valid", async () => {
      const agent = await client();

      expect((await agent.get(`/generated-orders/${randomUUID()}`)).status).toBe(404);
      expect((await agent.get("/generated-orders/nope")).status).toBe(400);
    });

    it("converts the query string, with its defaults", async () => {
      const { status, body } = await (
        await client()
      ).get("/generated-query?count=3&ratio=0.5&active=true");

      expect(status).toBe(200);
      expect(body).toEqual({ count: 3, ratio: 0.5, active: true, limit: 10, note: null });
    });

    it("answers without an optional input the request left out", async () => {
      const { status, body } = await (await client()).get("/generated-query?count=3&active=true");

      expect(status).toBe(200);
      expect(body).toEqual({ count: 3, active: true, limit: 10, note: null });
    });

    it("reads a date as a Date in the workflow, and gives it back as ISO", async () => {
      const when = "2030-05-06T07:08:09.000Z";

      const { status, body } = await (
        await client()
      )
        .put("/generated-date")
        .send({ when, extra: { any: "thing" } });

      expect(status).toBe(200);
      expect(body).toEqual({ when, year: 2030 });
    });

    it.each([
      ["a date that is not one", { when: "tomorrow", extra: 1 }],
      ["a text over its maximum", { when: "2030-05-06T07:08:09.000Z", note: "long", extra: 1 }],
      ["a required json that is missing", { when: "2030-05-06T07:08:09.000Z" }],
    ])("refuses %s", async (_name, body) => {
      expect((await (await client()).put("/generated-date").send(body)).status).toBe(400);
    });

    it("refuses with a status alone", async () => {
      expect((await (await client()).delete("/generated-refuse")).status).toBe(418);
    });

    it.each([
      ["every line is within the limit", [{ quantity: 1 }, { quantity: 10 }], 201],
      ["a line is over it", [{ quantity: 1 }, { quantity: 11 }], 400],
    ])("checks each line of a request in a loop: %s", async (_name, lines, status) => {
      const response = await (await client()).post("/generated-lines").send({ lines });

      expect(response.status).toBe(status);
    });

    it.each([
      "count=0&active=true",
      "count=1001&active=true",
      "count=x&active=true",
      "count=1&active=maybe",
      "active=true",
    ])("refuses the query %s", async (query) => {
      expect((await (await client()).get(`/generated-query?${query}`)).status).toBe(400);
    });

    it("gives null for what is not found, instead of failing", async () => {
      const { status, body } = await (await client()).get(`/generated-products/${randomUUID()}`);

      expect(status).toBe(200);
      expect(body.found).toBe(false);
      expect(body.stock ?? null).toBeNull();
    });

    it("answers without the values of the steps that were skipped", async () => {
      const { status, body } = await (await client()).post("/generated-skip").send({});

      expect(status).toBe(201);
      expect(body).toEqual({});
    });

    it("compares in the statement, for every operator", async () => {
      const book = await createProduct(db, 5);
      // The null test writes only the gadget it is given: the files of tests run at once on one
      // database, and the contract test writes a gadget without a parent of its own meanwhile.
      const orphan = await createGadget(db);
      const child = await createGadget(db, orphan.id);
      const bystander = await createGadget(db);
      const compare = async (n: number, gadget = orphan) => {
        const input = { product_id: book.id, n, gadget_id: gadget.id };
        return (await (await client()).post("/generated-compare").send(input)).body;
      };

      expect(await compare(5)).toEqual({ gte: 1, gt: 0, lte: 1, lt: 0, ne: 0, is_null: 1 });
      expect(await compare(4)).toEqual({ gte: 1, gt: 1, lte: 0, lt: 0, ne: 1, is_null: 1 });
      expect(await compare(6, child)).toEqual({
        gte: 0,
        gt: 0,
        lte: 1,
        lt: 1,
        ne: 1,
        is_null: 0,
      });
      expect(await gadgetOf(db, bystander.id)).toMatchObject({
        title: bystander.title,
        active: true,
      });
    });

    it.each([
      [true, 100],
      [false, 1],
    ])("takes the right branch when the condition is %s", async (big, expected) => {
      const book = await createProduct(db, 50);

      await (await client()).post("/generated-branch").send({ product_id: book.id, big });

      expect(await stockOf(db, book.id)).toBe(expected);
    });

    it("refuses with the status and the message computed by the definition", async () => {
      const { status, body } = await (
        await client()
      )
        .post("/generated-refuse")
        .send({ reason: "Not today" });

      expect(status).toBe(422);
      expect(body.message).toBe("Not today");
    });
  });

  describe("what a durable workflow does", () => {
    it("retries a call with one idempotency key, and uses what it answered", async () => {
      const book = await createProduct(db, 5);
      const path = randomUUID();
      failures.set(`POST /${path}`, 2);

      const { status } = await runJob("job-retry", book.id, path);

      expect(status).toBe("completed");
      const calls = callsTo(path);
      expect(calls).toHaveLength(3);
      expect(new Set(calls.map((call) => call.idempotencyKey)).size).toBe(1);
      expect(JSON.parse(calls[0]?.body ?? "")).toEqual({ sent_for: book.id });
      expect(calls[0]?.shop).toBe(book.id);
      expect(await stockOf(db, book.id)).toBe(200);
    });

    it("shows in the journal what each step works on, and never a header or a query", async () => {
      const book = await createProduct(db, 5);
      const path = randomUUID();

      // A token in the query of the address is a secret too.
      const { status, runId } = await runJob("job-journal", book.id, `${path}?key=a-secret`);

      expect(status).toBe("completed");
      const rows = await db.select().from(wfSteps).where(eq(wfSteps.runId, runId));
      const input = (key: string) => rows.find((row) => row.stepKey === key)?.input;
      const [order] = await ordersOf(db, book.id);
      // What its method takes: the input of the run, its address without the query.
      for (const key of ["found", "call", "bump", "added"]) {
        expect(input(key)).toEqual({ product_id: book.id, url: `${serviceUrl}/${path}` });
      }
      // The header of the call is written in its method, the token of the address cut.
      expect(JSON.stringify(rows)).not.toContain("a-secret");
      // The row a step gave.
      expect(input("invoice")).toMatchObject({ id: order?.id, product_id: book.id, quantity: 1 });
    });

    it("rolls back the whole run from a catch, when asked", async () => {
      const book = await createProduct(db, 5);

      const { status, path } = await runJob("job-rollback-run", book.id);

      expect(status).toBe("completed");
      expect(callsTo(`${path}/label-1`, "DELETE")).toHaveLength(1);
    });

    it("reads a date of an event as a Date", async () => {
      const book = await createProduct(db, 0);

      const runId = await engine.trigger("job-dated", {
        product_id: book.id,
        at: new Date("2031-01-01T00:00:00.000Z"),
      });
      await vi.waitFor(
        async () => {
          expect(await stockOf(db, book.id)).toBe(2031);
        },
        { timeout: 10_000, interval: 25 },
      );

      expect(runId).toBeTruthy();
    });

    it("fails once the attempts are spent", async () => {
      const book = await createProduct(db, 5);
      const path = randomUUID();
      failures.set(`POST /${path}`, 3);

      const { status } = await runJob("job-retry", book.id, path);

      expect(status).toBe("failed");
      expect(callsTo(path)).toHaveLength(3);
      expect(await stockOf(db, book.id)).toBe(5);
    });

    it("goes on with null when a failed call is skipped", async () => {
      const book = await createProduct(db, 5);
      const path = randomUUID();
      failures.set(`POST /${path}`, 1);

      const { status } = await runJob("job-skip", book.id, path);

      expect(status).toBe("completed");
      expect(await stockOf(db, book.id)).toBe(1);
    });

    it("uses the value of a call that was not skipped", async () => {
      const book = await createProduct(db, 5);

      await runJob("job-skip", book.id);

      expect(await stockOf(db, book.id)).toBe(2);
    });

    it("undoes a call when the run fails, with what it answered and its own attempts", async () => {
      const book = await createProduct(db, 5);
      const path = randomUUID();
      failures.set(`DELETE /${path}/label-1`, 2);

      const { status } = await runJob("job-undo", book.id, path);

      expect(status).toBe("failed");
      expect(callsTo(`${path}/label-1`, "DELETE")).toHaveLength(3);
    });

    it("does not undo when the workflow says so", async () => {
      const book = await createProduct(db, 5);

      const { status, path } = await runJob("job-no-undo", book.id);

      expect(status).toBe("failed");
      expect(callsTo(path, "DELETE")).toEqual([]);
    });

    it("catches, rolls back the block, runs finally and goes on", async () => {
      const book = await createProduct(db, 5);

      const { status, path } = await runJob("job-try", book.id);

      expect(status).toBe("completed");
      expect(callsTo(`${path}/label-1`, "DELETE")).toHaveLength(1);
      expect(await stockOf(db, book.id)).toBe(112);
    });

    it("runs a loop with one context per iteration", async () => {
      const book = await createProduct(db, 0);

      const { status, runId } = await runJob("job-loop", book.id);

      expect(status).toBe("completed");
      expect(await stockOf(db, book.id)).toBe(6);
      const keys = await db
        .select({ key: wfSteps.stepKey })
        .from(wfSteps)
        .where(eq(wfSteps.runId, runId));
      expect(keys.map((row) => row.key).toSorted()).toEqual([
        "rounds",
        "rounds[0].bump",
        "rounds[1].bump",
        "rounds[2].bump",
      ]);
    });

    it("evaluates a condition once, though the run replays after a sleep", async () => {
      const book = await createProduct(db, 0);
      (globalThis as Record<string, unknown>).generatedEvaluations = 0;

      const { status, runId } = await runJob("job-memo", book.id);

      expect(status).toBe("completed");
      expect((globalThis as Record<string, unknown>).generatedEvaluations).toBe(1);
      expect(await stockOf(db, book.id)).toBe(42);
      const [pick] = await db
        .select()
        .from(wfSteps)
        .where(and(eq(wfSteps.runId, runId), eq(wfSteps.stepKey, "pick")));
      expect(pick?.status).toBe("completed");
      const keys = await db
        .select({ key: wfSteps.stepKey })
        .from(wfSteps)
        .where(eq(wfSteps.runId, runId));
      // The sleep is what makes the run replay.
      expect(keys.map((row) => row.key)).toContain("nap");
      expect(keys.map((row) => row.key)).toContain("picked");
    });

    it("waits for an event that matches, and reads its payload", async () => {
      const book = await createProduct(db, 0);
      const other = await createProduct(db, 0);
      const running = runJob("job-wait", book.id);
      await vi.waitFor(
        async () => {
          const [row] = await db
            .select({ count: sql<number>`count(*)::int` })
            .from(wfRuns)
            .where(
              and(eq(wfRuns.status, "waiting"), sql`${wfRuns.input}->>'product_id' = ${book.id}`),
            );
          expect(row?.count).toBe(1);
        },
        { timeout: 10_000, interval: 25 },
      );

      await engine.emit("job.signal", { product_id: other.id, amount: 1 });
      await engine.emit("job.signal", { product_id: book.id, amount: 9 });

      expect((await running).status).toBe("completed");
      expect(await stockOf(db, book.id)).toBe(9);
    });

    it("gets null when the event does not come in time", async () => {
      const book = await createProduct(db, 0);

      const { status } = await runJob("job-timeout", book.id);

      expect(status).toBe("completed");
      expect(await stockOf(db, book.id)).toBe(77);
    });

    it("keeps nothing of a transaction that fails", async () => {
      const book = await createProduct(db, 5);

      const { status } = await runJob("job-atomic", book.id);

      expect(status).toBe("failed");
      expect(await stockOf(db, book.id)).toBe(5);
    });

    it("calls a custom block, and gives its output to a transaction", async () => {
      const book = await createProduct(db, 0);

      const { status } = await runJob("job-block", book.id);

      expect(status).toBe("completed");
      expect(await stockOf(db, book.id)).toBe(7);
    });

    it("keeps a version that breaks for the runs under way, and starts new runs on the last", async () => {
      const versions = [...catalogOf(app).definitions.values()]
        .filter((workflow) => workflow.slug === "job-versioned")
        .map((workflow) => workflow.version)
        .toSorted((a, b) => a - b);
      expect(versions).toEqual([1, 2]);
      const book = await createProduct(db, 0);

      const { status, runId } = await runJob("job-versioned", book.id);

      expect(status).toBe("completed");
      // The last step of the new version.
      expect(await stockOf(db, book.id)).toBe(10);
      const [run] = await db.select().from(wfRuns).where(eq(wfRuns.id, runId));
      expect(run?.version).toBe(2);
    });

    it("goes on without its values when a transaction is skipped", async () => {
      const book = await createProduct(db, 5);

      const { status } = await runJob("job-skip-transaction", book.id);

      expect(status).toBe("completed");
      expect(await stockOf(db, book.id)).toBe(3);
    });
  });
});

// After the describe above, whose engine would take the run: nothing else runs workflows here.
describe("the generated workflow that fulfils an order", () => {
  it("takes the stock once when its worker dies before the commit", async () => {
    const app = await startApp();
    const db = app.get<Db>(DB);
    const book = await createProduct(db, 5);
    const [order] = await db
      .insert(ordersTable)
      .values({ product_id: book.id, quantity: 2 })
      .returning();
    let crashed = false;
    const engine = createEngine({
      db,
      connection: app.get<Redis>(VALKEY),
      workflows: [...catalogOf(app).definitions.values()],
      events: catalogOf(app).events,
      leaseMs: 300,
      logger: quiet,
      faults: {
        at: ({ point, stepKey }) => {
          if (!crashed && point === "before-commit" && stepKey === "fulfil") {
            crashed = true;
            throw new Error("The worker dies");
          }
        },
      },
    });
    await engine.sync();
    const runId = await engine.trigger("fulfill-order", {
      order_id: order?.id,
      product_id: book.id,
      quantity: 2,
    });

    expect(await engine.execute(runId)).toBe("crashed");
    expect(await stockOf(db, book.id)).toBe(5);

    await vi.waitFor(
      async () => {
        expect(await engine.execute(runId)).toBe("completed");
      },
      { timeout: 10_000, interval: 100 },
    );

    expect(await stockOf(db, book.id)).toBe(3);
    await engine.stop();
    await app.close();
  });
});
