import { randomUUID } from "node:crypto";

import type { INestApplication } from "@nestjs/common";
import { type Db, orders, products } from "@repo/db";
import { createEngine, type Engine } from "@repo/workflow";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { DB } from "#src/database";
import {
  createOrderWorkflow,
  fulfillOrderWorkflow,
  orderCreated,
} from "#src/orders/orders.workflows";
import { apiClient, startApp } from "#src/testing";
import { VALKEY } from "#src/valkey";
import { ENGINE } from "#src/workflows/workflows.module";

// The workflow that fulfils an order runs after the response, and the sweep of the dispatcher,
// should a notification be lost, comes after 5 s.
vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

const quiet = { warn() {} };

async function createProduct(db: Db, stock: number) {
  const [row] = await db.insert(products).values({ name: "A book", stock }).returning();
  if (!row) {
    throw new Error("The product was not created");
  }
  return row;
}

async function stockOf(db: Db, productId: string) {
  const [row] = await db.select().from(products).where(eq(products.id, productId));
  return row?.stock;
}

function ordersOf(db: Db, productId: string) {
  return db.select().from(orders).where(eq(orders.productId, productId));
}

describe("POST /orders", () => {
  let app: INestApplication;
  let db: Db;

  beforeAll(async () => {
    app = await startApp();
    db = app.get<Db>(DB);
    // As main.ts does: the workflow that fulfils an order needs the roles of the engine.
    const engine = app.get<Engine>(ENGINE);
    await engine.sync();
    await engine.start();
  });

  afterAll(async () => {
    await app.close();
  });

  function post(body: object) {
    return apiClient(app).then((client) => client.post("/orders").send(body));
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

  it("creates a pending order, then the workflow confirms it and takes the stock", async () => {
    const book = await createProduct(db, 5);

    const { status, body } = await post({ productId: book.id, quantity: 2 });

    expect(status).toBe(201);
    expect(body).toMatchObject({ productId: book.id, quantity: 2, status: "pending" });
    expect(typeof body.createdAt).toBe("string");
    const [order] = await untilDecided(book.id);
    expect(order).toMatchObject({ id: body.id, status: "confirmed" });
    expect(await stockOf(db, book.id)).toBe(3);
  });

  it("answers 404 for a product that does not exist, and creates nothing", async () => {
    const productId = randomUUID();

    const { status, body } = await post({ productId, quantity: 1 });

    expect(status).toBe(404);
    expect(body.message).toBe("Unknown product");
    expect(await ordersOf(db, productId)).toEqual([]);
  });

  it("answers 409 when the stock is short, and creates nothing", async () => {
    const book = await createProduct(db, 1);

    const { status, body } = await post({ productId: book.id, quantity: 2 });

    expect(status).toBe(409);
    expect(body.message).toBe("Not enough stock");
    expect(await ordersOf(db, book.id)).toEqual([]);
    expect(await stockOf(db, book.id)).toBe(1);
  });

  it.each([
    ["a quantity of zero", { productId: randomUUID(), quantity: 0 }],
    ["a quantity that is not an integer", { productId: randomUUID(), quantity: 1.5 }],
    ["an id that is not a uuid", { productId: "nope", quantity: 1 }],
    ["no product", { quantity: 1 }],
  ])("refuses %s", async (_name, body) => {
    expect((await post(body)).status).toBe(400);
  });

  it("gives the last unit to one order only, whatever arrives at the same time", async () => {
    const book = await createProduct(db, 1);

    const responses = await Promise.all([
      post({ productId: book.id, quantity: 1 }),
      post({ productId: book.id, quantity: 1 }),
    ]);

    // The second is refused at once if the first was fulfilled before it read the stock.
    const accepted = responses.filter((response) => response.status === 201);
    expect(accepted.length + responses.filter((r) => r.status === 409).length).toBe(2);
    const rows = await untilDecided(book.id, accepted.length);
    expect(rows.filter((row) => row.status === "confirmed")).toHaveLength(1);
    expect(await stockOf(db, book.id)).toBe(0);
  });

  it("creates no order when its event cannot be recorded", async () => {
    const book = await createProduct(db, 5);
    // It does not know the event: the emission fails after the insert, in the same transaction.
    const engine = createEngine({
      db,
      connection: app.get<Redis>(VALKEY),
      workflows: [],
      events: [],
      logger: quiet,
    });

    await expect(
      engine.runSync(createOrderWorkflow, { productId: book.id, quantity: 1 }),
    ).rejects.toThrow("Unknown event");

    expect(await ordersOf(db, book.id)).toEqual([]);
    await engine.stop();
  });
});

// After the describe above, whose engine would take the run: nothing else runs workflows here.
describe("the workflow that fulfils an order", () => {
  let app: INestApplication;
  let db: Db;

  beforeAll(async () => {
    app = await startApp();
    db = app.get<Db>(DB);
  });

  afterAll(async () => {
    await app.close();
  });

  it("takes the stock once when its worker dies before the commit", async () => {
    const book = await createProduct(db, 5);
    const [order] = await db.insert(orders).values({ productId: book.id, quantity: 2 }).returning();
    let crashed = false;
    const engine = createEngine({
      db,
      connection: app.get<Redis>(VALKEY),
      workflows: [fulfillOrderWorkflow],
      events: [orderCreated],
      leaseMs: 300,
      logger: quiet,
      faults: {
        at: ({ point, stepKey }) => {
          if (!crashed && point === "before-commit" && stepKey === "reserve-stock") {
            crashed = true;
            throw new Error("The worker dies");
          }
        },
      },
    });
    await engine.sync();
    const runId = await engine.trigger(fulfillOrderWorkflow.slug, {
      orderId: order?.id,
      productId: book.id,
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
  });
});
