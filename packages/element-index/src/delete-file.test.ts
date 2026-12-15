// A file deleted from the explorer (F-deplacer, the owner's ask of 2026-12-09): what creating its
// element wrote elsewhere goes with it — its export in the schema of the tables, its place in the
// lists of a module, the route of a controller that only runs it — and what still names it is
// said, line by line, for the person to see before deleting.
import { describe, expect, it } from "vitest";

import { afterDeletion, deletedFile } from "./delete-file";

const MODULE = "apps/api/src/orders/orders.module.ts";
const CONTROLLER = "apps/api/src/orders/orders.controller.ts";
const NOTIFY = "apps/api/src/orders/functions/notify-carrier.function.ts";
const SHIPPED = "apps/api/src/orders/events/order-shipped.event.ts";
const CREATE = "apps/api/src/orders/workflows/create-order.workflow.ts";
const SHIPMENTS = "packages/db/src/tables/shipments.table.ts";

const notifySource = `import { Step, WorkflowFunction } from "@repo/workflow";

@WorkflowFunction({ slug: "notify-carrier" })
export class NotifyCarrier {
  @Step()
  async run() {}
}
`;

const shippedSource = `import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const orderShippedEvent = defineEvent("order.shipped", z.object({}));
`;

const createSource = `export const createOrderInput = z.object({});

@Workflow({ slug: "create-order", trigger: { type: "http" } })
export class CreateOrderWorkflow {}
`;

const shipmentsSource = `export const shipmentsTable = snakeCase.table("shipments", {});
`;

const ordersModule = `import { Module } from "@nestjs/common";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { orderShippedEvent } from "#src/orders/events/order-shipped.event";
import { NotifyCarrier } from "#src/orders/functions/notify-carrier.function";
import { OrdersController } from "#src/orders/orders.controller";
import { CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";
import { CreateOrderWorkflow } from "#src/orders/workflows/create-order.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule.forFeature({ events: [orderPaidEvent, orderShippedEvent] })],
  controllers: [OrdersController],
  providers: [
    CheckoutWorkflow,
    CreateOrderWorkflow,
    NotifyCarrier,
  ],
})
export class OrdersModule {}
`;

const controller = `import { Body, Controller, Get, Inject, Post } from "@nestjs/common";
import { z } from "zod";

import { createOrderInput, CreateOrderWorkflow } from "#src/orders/workflows/create-order.workflow";
import { listOrdersInput, ListOrdersWorkflow } from "#src/orders/workflows/list-orders.workflow";
import { Workflows } from "#src/workflows/workflows.module";

@Controller()
export class OrdersController {
  constructor(@Inject(Workflows) private readonly workflows: Workflows) {}

  @Post("/orders")
  async createOrder(@Body({ schema: createOrderInput }) body: z.output<typeof createOrderInput>) {
    return this.workflows.run(CreateOrderWorkflow, body);
  }

  @Get("/orders")
  async listOrders(@Body({ schema: listOrdersInput }) body: z.output<typeof listOrdersInput>) {
    return this.workflows.run(ListOrdersWorkflow, body);
  }
}
`;

const schema = `// The tables of the project, as drizzle-kit reads them.
export * from "./tables/orders.table";
export * from "./tables/shipments.table";
`;

/** The file seen once `deleted` is gone, which must be the file of this test's fixture. */
const after = (path: string, text: string, deleted: string, deletedText: string | undefined) =>
  afterDeletion(path, text, deletedFile(deleted, deletedText));

describe("what a deleted file exports", () => {
  it("is what its declarations export, under the names they export them", () => {
    const text = `import { x } from "./x";
export const a = 1, { b } = x;
export class C {}
export function d() {}
const e = 2;
export { e as f };
export type G = string;
`;
    expect(deletedFile("apps/api/src/lib/a.ts", text)).toEqual({
      path: "apps/api/src/lib/a.ts",
      names: ["a", "b", "C", "d", "f", "G"],
      via: [],
    });
  });

  it("is nothing for a file that is no code, or that cannot be read", () => {
    expect(deletedFile("apps/web/src/styles.css", ".a {}")).toMatchObject({ names: [] });
    expect(deletedFile("apps/api/src/lib/a.ts", undefined)).toMatchObject({ names: [] });
  });

  it("is a table's, also through the package of the database, which the schema exports", () => {
    expect(deletedFile(SHIPMENTS, shipmentsSource)).toMatchObject({
      names: ["shipmentsTable"],
      via: ["@repo/db"],
    });
  });
});

describe("what a deletion undoes in a module", () => {
  it("takes a function out of the providers, and its import", () => {
    const result = after(MODULE, ordersModule, NOTIFY, notifySource);
    expect(result.text).not.toContain("NotifyCarrier");
    expect(result.text).toContain(
      "  providers: [\n    CheckoutWorkflow,\n    CreateOrderWorkflow,\n  ],",
    );
    expect(result.undone).toEqual(["NotifyCarrier from its providers"]);
    expect(result.mentions).toEqual([]);
  });

  it("takes an event out of the events it declares to the engine, and its import", () => {
    const result = after(MODULE, ordersModule, SHIPPED, shippedSource);
    expect(result.text).toContain(
      "imports: [WorkflowsModule.forFeature({ events: [orderPaidEvent] })],",
    );
    expect(result.text).not.toContain("orderShippedEvent");
    expect(result.undone).toEqual(["orderShippedEvent from its events"]);
    expect(result.mentions).toEqual([]);
  });

  it("takes out the declaration of events it leaves empty, and the engine's module with it", () => {
    const one = ordersModule.replace("[orderPaidEvent, orderShippedEvent]", "[orderShippedEvent]");
    const result = after(MODULE, one, SHIPPED, shippedSource);
    expect(result.text).not.toContain("imports:");
    expect(result.text).not.toContain("WorkflowsModule");
    expect(result.text).toContain("@Module({\n  controllers: [OrdersController],");
    expect(result.mentions).toEqual([]);
  });

  it("takes a module out of the imports of its parent", () => {
    const app = `import { Module } from "@nestjs/common";

import { OrdersModule } from "#src/orders/orders.module";
import { UsersModule } from "#src/users/users.module";

@Module({ imports: [OrdersModule, UsersModule] })
export class AppModule {}
`;
    const result = after("apps/api/src/app.module.ts", app, MODULE, ordersModule);
    expect(result.text).toBe(`import { Module } from "@nestjs/common";

import { UsersModule } from "#src/users/users.module";

@Module({ imports: [UsersModule] })
export class AppModule {}
`);
    expect(result.undone).toEqual(["OrdersModule from its imports"]);
  });

  it("takes out a list it leaves empty", () => {
    const alone = `import { Module } from "@nestjs/common";

import { NotifyCarrier } from "./functions/notify-carrier.function";

@Module({
  imports: [],
  providers: [NotifyCarrier],
})
export class OrdersModule {}
`;
    const result = after(MODULE, alone, NOTIFY, notifySource);
    expect(result.text).toBe(`import { Module } from "@nestjs/common";

@Module({
  imports: [],
})
export class OrdersModule {}
`);
  });

  it("keeps the import of a name the module reads elsewhere, and says where", () => {
    const factory = ordersModule.replace(
      "  ],\n})",
      '  ],\n  exports: [{ provide: "notify", useFactory: (n: NotifyCarrier) => n }],\n})',
    );
    const result = after(MODULE, factory, NOTIFY, notifySource);
    expect(result.text).toContain(
      'import { NotifyCarrier } from "#src/orders/functions/notify-carrier.function";',
    );
    expect(result.text).not.toContain("    NotifyCarrier,\n");
    expect(result.undone).toEqual(["NotifyCarrier from its providers"]);
    expect(result.mentions).toEqual([
      {
        line: 18,
        text: 'exports: [{ provide: "notify", useFactory: (n: NotifyCarrier) => n }],',
      },
    ]);
  });

  it("leaves a name another file exports as it is", () => {
    const other = ordersModule.replace(
      "#src/orders/functions/notify-carrier.function",
      "#src/carriers/notify-carrier.function",
    );
    const result = after(MODULE, other, NOTIFY, notifySource);
    expect(result).toEqual({ text: other, undone: [], mentions: [], emptied: false });
  });
});

describe("what a deletion undoes in a controller", () => {
  it("takes out the route that only runs the workflow, and the imports only it read", () => {
    const result = after(CONTROLLER, controller, CREATE, createSource);
    expect(result.text).toBe(`import { Body, Controller, Get, Inject } from "@nestjs/common";
import { z } from "zod";

import { listOrdersInput, ListOrdersWorkflow } from "#src/orders/workflows/list-orders.workflow";
import { Workflows } from "#src/workflows/workflows.module";

@Controller()
export class OrdersController {
  constructor(@Inject(Workflows) private readonly workflows: Workflows) {}

  @Get("/orders")
  async listOrders(@Body({ schema: listOrdersInput }) body: z.output<typeof listOrdersInput>) {
    return this.workflows.run(ListOrdersWorkflow, body);
  }
}
`);
    expect(result.undone).toEqual(["the route createOrder"]);
    expect(result.mentions).toEqual([]);
    expect(result.emptied).toBe(false);
  });

  // A workflow created with its controller, then deleted, left that controller behind, with
  // nothing in it but its constructor (first pass of the staging test of 2026-12-13).
  it("says a controller it takes the last route from is left with nothing: it goes too", () => {
    const own = controller
      .replace(/\n {2}@Get[\s\S]*?\n {2}\}\n/, "\n")
      .replace(/\n\n\}\n$/, "\n}\n")
      .replace(/import \{ listOrdersInput.*\n/, "");
    const tagged = `import { ApiTags } from "@nestjs/swagger";\n${own.replace("@Controller()", '@ApiTags("orders")\n@Controller()')}`;
    for (const text of [own, tagged]) {
      const result = after(CONTROLLER, text, CREATE, createSource);
      expect(result.undone).toEqual(["the route createOrder"]);
      expect(result.text).not.toContain("createOrder");
      expect(result.emptied).toBe(true);
    }
  });

  it("keeps a controller that holds more than its constructor once the route goes", () => {
    const own = controller
      .replace(/\n {2}@Get[\s\S]*?\n {2}\}\n/, "\n")
      .replace(/\n\n\}\n$/, "\n}\n")
      .replace(/import \{ listOrdersInput.*\n/, "");
    const withField = own.replace(
      "  constructor(",
      "  private readonly started = Date.now();\n\n  constructor(",
    );
    const withHelper = `${own}\nexport const ORDERS_PATH = "/orders";\n`;
    for (const text of [withField, withHelper]) {
      expect(after(CONTROLLER, text, CREATE, createSource).emptied).toBe(false);
    }
  });

  it("leaves alone an empty controller it did not empty", () => {
    const empty = `import { Controller } from "@nestjs/common";

@Controller()
export class OrdersController {}
`;
    expect(after(CONTROLLER, empty, CREATE, createSource).emptied).toBe(false);
  });

  it("keeps a route that does more than run it, and says where it names it", () => {
    const more = controller.replace(
      "    return this.workflows.run(CreateOrderWorkflow, body);",
      "    const run = await this.workflows.run(CreateOrderWorkflow, body);\n    return run.id;",
    );
    const result = after(CONTROLLER, more, CREATE, createSource);
    expect(result.text).toBe(more);
    expect(result.undone).toEqual([]);
    expect(result.mentions.map((mention) => mention.line)).toEqual([13, 14]);
  });

  it("takes out the module's import of a controller deleted, and its place in the controllers", () => {
    const result = after(MODULE, ordersModule, CONTROLLER, controller);
    expect(result.text).not.toContain("OrdersController");
    expect(result.text).not.toContain("controllers:");
    expect(result.undone).toEqual(["OrdersController from its controllers"]);
  });
});

describe("what a deletion undoes in the schema of the tables", () => {
  it("takes out the export of a table, the others kept", () => {
    const result = after("packages/db/src/schema.ts", schema, SHIPMENTS, shipmentsSource);
    expect(result.text).toBe(`// The tables of the project, as drizzle-kit reads them.
export * from "./tables/orders.table";
`);
    expect(result.undone).toEqual(["its export of ./tables/shipments.table"]);
  });
});

describe("what still names a deleted file", () => {
  it("is each line that reads what a file imports of it, the file left as it is", () => {
    const workflow = `import { WorkflowError } from "@repo/workflow";

import { slugOf } from "#src/lib/slug";

export class ShipWorkflow {
  async run() {
    const slug = slugOf("a");
    return slugOf(slug);
  }
}
`;
    const result = after(
      "apps/api/src/orders/workflows/ship.workflow.ts",
      workflow,
      "apps/api/src/lib/slug.ts",
      "export const slugOf = (text: string) => text;\n",
    );
    expect(result.text).toBe(workflow);
    expect(result.undone).toEqual([]);
    expect(result.mentions).toEqual([
      { line: 7, text: 'const slug = slugOf("a");' },
      { line: 8, text: "return slugOf(slug);" },
    ]);
  });

  it("is a table read through the package of the database", () => {
    const workflow = `import { type Db, ordersTable, shipmentsTable } from "@repo/db";

export class ShipWorkflow {
  async run() {
    return this.db.select().from(shipmentsTable).limit(1);
  }
}
`;
    const result = after(
      "apps/api/src/orders/workflows/ship.workflow.ts",
      workflow,
      SHIPMENTS,
      shipmentsSource,
    );
    expect(result.mentions).toEqual([
      { line: 5, text: "return this.db.select().from(shipmentsTable).limit(1);" },
    ]);
    // Another table of the package is no mention of this one.
    const other = after(
      "apps/api/src/orders/workflows/ship.workflow.ts",
      workflow.replace("from(shipmentsTable)", "from(ordersTable)"),
      SHIPMENTS,
      shipmentsSource,
    );
    expect(other.mentions).toEqual([{ line: 1, text: workflow.split("\n")[0] }]);
  });

  it("is an import that reads nothing, by a relative path or for its effect", () => {
    const page = `import "./styles.css";
import { unused } from "../lib/slug";
`;
    expect(
      after("apps/web/src/pages/home.tsx", page, "apps/web/src/pages/styles.css", ".a {}").mentions,
    ).toEqual([{ line: 1, text: 'import "./styles.css";' }]);
    expect(
      after(
        "apps/web/src/pages/home.tsx",
        page,
        "apps/web/src/lib/slug.ts",
        "export const unused = 1;",
      ).mentions,
    ).toEqual([{ line: 2, text: 'import { unused } from "../lib/slug";' }]);
  });

  it("is an index file named by its folder", () => {
    const text = `import { slugOf } from "#src/lib";\n\nexport const a = slugOf("a");\n`;
    expect(
      after("apps/api/src/a.ts", text, "apps/api/src/lib/index.ts", "export const slugOf = 1;")
        .mentions,
    ).toEqual([{ line: 3, text: 'export const a = slugOf("a");' }]);
  });
});
