// A new event and a new function written in the project (V3-nouvel-element): the file of each in
// the folder of its kind, and its module told of it, an event declared to the engine through
// `WorkflowsModule.forFeature`, a function in the providers. What is written reads again as asked.
import { describe, expect, it } from "vitest";

import {
  checkNewEvent,
  checkNewFunction,
  createEvent,
  createFunction,
  eventPathOf,
  functionPathOf,
  type NewEvent,
} from "./create-elements";
import type { WrittenFile } from "./create-workflow";
import { readFile } from "./read-file";
import type { IndexedEvent, IndexedFunction } from "./types";

const ORDERS = "apps/api/src/orders/orders.module.ts";

const ordersModule = `import { Module } from "@nestjs/common";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule.forFeature({ events: [orderPaidEvent] })],
  providers: [
    CheckoutWorkflow,
  ],
})
export class OrdersModule {}
`;

const shipped = (fields: NewEvent["fields"] = []): NewEvent => ({
  folder: "apps/api/src/orders",
  name: "order.shipped",
  fields,
});

/** The files written, each by its path; refused, the reason. */
function written(creation: { files: WrittenFile[] } | { refused: string }) {
  if ("refused" in creation) throw new Error(creation.refused);
  return new Map(creation.files.map((file) => [file.path, file]));
}

describe("a new event", () => {
  it("goes in the events folder of the one chosen, its payload in its fields, its module declaring it", () => {
    const event = shipped([
      { name: "order_id", type: "uuid" },
      { name: "parcels", type: "int" },
      { name: "carrier", type: "string" },
    ]);
    const files = written(createEvent(event, { path: ORDERS, text: ordersModule }));

    const path = "apps/api/src/orders/events/order-shipped.event.ts";
    expect(eventPathOf(event)).toBe(path);
    expect([...files.keys()]).toEqual([path, ORDERS]);
    expect(files.get(path)?.added).toBe(true);
    expect(files.get(ORDERS)?.added).toBe(false);

    const read = readFile(path, files.get(path)!.text);
    expect(read.problems).toEqual([]);
    const [declared] = read.elements as IndexedEvent[];
    expect(declared).toMatchObject({
      kind: "event",
      name: "order.shipped",
      declaredAs: "orderShippedEvent",
      fields: ["order_id", "parcels", "carrier"],
    });
    expect(declared?.schema?.fields).toMatchObject([
      { name: "order_id", type: "text", format: "uuid" },
      { name: "parcels", type: "number", int: true },
      { name: "carrier", type: "text" },
    ]);

    expect(files.get(ORDERS)?.text).toBe(`import { Module } from "@nestjs/common";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { orderShippedEvent } from "#src/orders/events/order-shipped.event";
import { CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule.forFeature({ events: [orderPaidEvent, orderShippedEvent] })],
  providers: [
    CheckoutWorkflow,
  ],
})
export class OrdersModule {}
`);
  });

  it("stays in a folder named events, and takes a payload with no field", () => {
    const event = { ...shipped(), folder: "apps/api/src/orders/events" };
    const files = written(createEvent(event, { path: ORDERS, text: ordersModule }));
    const path = "apps/api/src/orders/events/order-shipped.event.ts";

    expect([...files.keys()]).toContain(path);
    const [declared] = readFile(path, files.get(path)!.text).elements as IndexedEvent[];
    expect(declared).toMatchObject({ name: "order.shipped", fields: [] });
  });

  it("makes the imports of a module that has none, the engine told of the event", () => {
    const module = `import { Module } from "@nestjs/common";

import { CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";

@Module({
  providers: [CheckoutWorkflow],
})
export class OrdersModule {}
`;
    const files = written(createEvent(shipped(), { path: ORDERS, text: module }));

    expect(files.get(ORDERS)?.text).toBe(`import { Module } from "@nestjs/common";

import { orderShippedEvent } from "#src/orders/events/order-shipped.event";
import { CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule.forFeature({ events: [orderShippedEvent] })],
  providers: [CheckoutWorkflow],
})
export class OrdersModule {}
`);
  });

  it("adds the declaration to imports that hold other modules only", () => {
    const module = `import { Module } from "@nestjs/common";

import { BillingModule } from "#src/billing/billing.module";

@Module({ imports: [BillingModule] })
export class OrdersModule {}
`;
    const files = written(createEvent(shipped(), { path: ORDERS, text: module }));

    expect(files.get(ORDERS)?.text).toContain(
      "@Module({ imports: [BillingModule, WorkflowsModule.forFeature({ events: [orderShippedEvent] })] })",
    );
    expect(files.get(ORDERS)?.text).toContain(
      'import { WorkflowsModule } from "#src/workflows/workflows.module";',
    );
  });

  it("says what stops it, and writes nothing", () => {
    const create = (event: NewEvent, text = ordersModule) =>
      createEvent(event, { path: ORDERS, text });

    expect(checkNewEvent({ ...shipped(), folder: "packages/orders/src" })).toBe(
      "Un événement se crée dans le dossier src d'une application (apps/<application>/src).",
    );
    expect(checkNewEvent({ ...shipped(), name: " " })).toBe("Le nom est vide.");
    expect(checkNewEvent({ ...shipped(), name: "Order.Shipped" })).toBe(
      "Le nom s'écrit en mots minuscules, chiffres et _, séparés par des points : order.shipped.",
    );
    expect(checkNewEvent(shipped([{ name: "", type: "string" }]))).toBe(
      "Le champ 1 n'a pas de nom.",
    );
    expect(checkNewEvent(shipped([{ name: "order-id", type: "uuid" }]))).toBe(
      "Le nom du champ order-id s'écrit en lettres, chiffres et _, sans chiffre au début.",
    );
    expect(
      checkNewEvent(
        shipped([
          { name: "order_id", type: "uuid" },
          { name: "order_id", type: "string" },
        ]),
      ),
    ).toBe("Deux champs s'appellent order_id.");
    expect(create({ ...shipped(), name: "order.paid" })).toEqual({
      refused: "Ce module déclare déjà orderPaidEvent.",
    });
    expect(
      create(
        shipped(),
        ordersModule.replace("{ events: [orderPaidEvent] }", "{ events: ORDER_EVENTS }"),
      ),
    ).toEqual({
      refused:
        "Les événements que ce module déclare ne sont pas une liste écrite : déclarez l'événement dans la vue Code.",
    });
    expect(
      create(
        shipped(),
        ordersModule.replace(
          'import { orderPaidEvent } from "#src/orders/events/order-paid.event";',
          'import { orderShippedEvent } from "#src/legacy/order-shipped";',
        ),
      ),
    ).toEqual({
      refused: "Ce module importe déjà orderShippedEvent d'un autre fichier.",
    });
  });
});

describe("a new function", () => {
  const reminders = { folder: "apps/api/src/orders", slug: "send-reminders" };

  it("goes in the functions folder of the one chosen with a first step, its class in the providers of its module", () => {
    const files = written(createFunction(reminders, { path: ORDERS, text: ordersModule }));

    const path = "apps/api/src/orders/functions/send-reminders.function.ts";
    expect(functionPathOf(reminders)).toBe(path);
    expect([...files.keys()]).toEqual([path, ORDERS]);

    const read = readFile(path, files.get(path)!.text);
    expect(read.problems).toEqual([]);
    const [declared] = read.elements as IndexedFunction[];
    expect(declared).toMatchObject({
      kind: "function",
      slug: "send-reminders",
      declaredAs: "SendReminders",
    });
    expect(declared?.steps.map((step) => step.method)).toEqual(["run"]);

    expect(files.get(ORDERS)?.text).toBe(`import { Module } from "@nestjs/common";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { SendReminders } from "#src/orders/functions/send-reminders.function";
import { CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule.forFeature({ events: [orderPaidEvent] })],
  providers: [
    CheckoutWorkflow,
    SendReminders,
  ],
})
export class OrdersModule {}
`);
  });

  it("stays in a folder named functions", () => {
    expect(functionPathOf({ ...reminders, folder: "apps/api/src/orders/functions" })).toBe(
      "apps/api/src/orders/functions/send-reminders.function.ts",
    );
  });

  it("says what stops it, and writes nothing", () => {
    expect(checkNewFunction({ ...reminders, folder: "packages/orders/src" })).toBe(
      "Une fonction se crée dans le dossier src d'une application (apps/<application>/src).",
    );
    expect(checkNewFunction({ ...reminders, slug: "Send reminders" })).toBe(
      "Le nom s'écrit en minuscules, chiffres et tirets, sans tiret au bout : compute-shipping.",
    );
    expect(
      createFunction(
        { ...reminders, slug: "checkout-workflow" },
        { path: ORDERS, text: ordersModule },
      ),
    ).toEqual({ refused: "Ce module importe déjà CheckoutWorkflow d'un autre fichier." });
    expect(
      createFunction(reminders, {
        path: ORDERS,
        text: ordersModule.replace(
          "providers: [\n    CheckoutWorkflow,\n  ]",
          "providers: PROVIDERS",
        ),
      }),
    ).toEqual({
      refused:
        "Les providers de ce module ne sont pas une liste de classes : ajoutez la fonction dans la vue Code.",
    });
  });
});
