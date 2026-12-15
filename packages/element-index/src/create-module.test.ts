// « En faire un module » (V3-explorateur): a folder of an application gets its NestJS module, named
// as the generator names one, empty, and listed in the imports of the nearest module above it.
// What is written reads again as a module, imported where it is listed.
import { describe, expect, it } from "vitest";

import { checkNewModule, createModule, moduleClassOf, modulePathOf } from "./create-module";
import type { WrittenFile } from "./create-workflow";
import { readFile } from "./read-file";

const APP = "apps/api/src/app.module.ts";
const ORDERS = "apps/api/src/orders/orders.module.ts";

// As the template writes it: calls, comments and a trailing comma in its imports.
const appModule = `import { Module } from "@nestjs/common";
import { LoggerModule } from "nestjs-pino";

import { HealthModule } from "#src/health/health.module";
import { OrdersModule } from "#src/orders/orders.module";

@Module({
  imports: [
    LoggerModule.forRootAsync({
      useFactory: () => ({ pinoHttp: {} }),
    }),
    // feature:workflow
    HealthModule,
    // end feature:workflow
    OrdersModule,
  ],
  providers: [],
})
export class AppModule {}
`;

const ordersModule = `import { Module } from "@nestjs/common";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule.forFeature({ events: [orderPaidEvent] })],
  providers: [CheckoutWorkflow],
})
export class OrdersModule {}
`;

/** The files written, each by its path; refused, the reason. */
function written(creation: { files: WrittenFile[] } | { refused: string }) {
  if ("refused" in creation) throw new Error(creation.refused);
  return new Map(creation.files.map((file) => [file.path, file]));
}

describe("a folder made a module", () => {
  it("gets its empty module, named as the generator names one, listed last in the imports above", () => {
    const folder = "apps/api/src/billing";
    const files = written(createModule(folder, { path: APP, text: appModule }));

    const path = "apps/api/src/billing/billing.module.ts";
    expect(modulePathOf(folder)).toBe(path);
    expect(moduleClassOf(folder)).toBe("BillingModule");
    expect([...files.keys()]).toEqual([path, APP]);
    expect(files.get(path)).toEqual({
      path,
      added: true,
      text: `import { Module } from "@nestjs/common";

@Module({})
export class BillingModule {}
`,
    });
    expect(files.get(APP)?.added).toBe(false);
    expect(files.get(APP)?.text).toBe(`import { Module } from "@nestjs/common";
import { LoggerModule } from "nestjs-pino";

import { BillingModule } from "#src/billing/billing.module";
import { HealthModule } from "#src/health/health.module";
import { OrdersModule } from "#src/orders/orders.module";

@Module({
  imports: [
    LoggerModule.forRootAsync({
      useFactory: () => ({ pinoHttp: {} }),
    }),
    // feature:workflow
    HealthModule,
    // end feature:workflow
    OrdersModule,
    BillingModule,
  ],
  providers: [],
})
export class AppModule {}
`);

    const made = readFile(path, files.get(path)!.text);
    expect(made.problems).toEqual([]);
    expect(made.modules).toMatchObject([{ declaredAs: "BillingModule", providers: [] }]);
    expect(readFile(APP, files.get(APP)!.text).imports).toMatchObject({
      BillingModule: "#src/billing/billing.module",
    });
  });

  it("takes the path of a nested folder in its class, beside the calls of the module above", () => {
    const folder = "apps/api/src/orders/order-shipping";
    const files = written(createModule(folder, { path: ORDERS, text: ordersModule }));

    const path = "apps/api/src/orders/order-shipping/order-shipping.module.ts";
    expect([...files.keys()]).toEqual([path, ORDERS]);
    expect(files.get(path)?.text).toContain("export class OrdersOrderShippingModule {}");
    const text = files.get(ORDERS)!.text;
    expect(text).toContain(
      "imports: [WorkflowsModule.forFeature({ events: [orderPaidEvent] }), OrdersOrderShippingModule],",
    );
    expect(text).toContain(
      'import { OrdersOrderShippingModule } from "#src/orders/order-shipping/order-shipping.module";',
    );
    // What the module above provides stays there.
    expect(text).toContain("providers: [CheckoutWorkflow],");
  });

  it("makes the imports of a module that has none, before what it has", () => {
    const folder = "apps/api/src/orders/shipping";
    const parent = (settings: string) =>
      createModule(folder, {
        path: ORDERS,
        text: `import { Module } from "@nestjs/common";

@Module(${settings})
export class OrdersModule {}
`,
      });

    expect(written(parent("{\n  providers: [],\n}")).get(ORDERS)?.text).toContain(
      "@Module({\n  imports: [OrdersShippingModule],\n  providers: [],\n})",
    );
    expect(written(parent("{ providers: [] }")).get(ORDERS)?.text).toContain(
      "@Module({ imports: [OrdersShippingModule], providers: [] })",
    );
    const empty = written(parent("{}")).get(ORDERS)!.text;
    expect(readFile(ORDERS, empty).imports).toMatchObject({
      OrdersShippingModule: "#src/orders/shipping/shipping.module",
    });
    expect(empty.replaceAll(/\s/g, "")).toContain("@Module({imports:[OrdersShippingModule]})");
  });

  it("says why a folder cannot be one", () => {
    const outside =
      "A module is created in a folder under the src of an application (apps/<application>/src/…).";
    expect(checkNewModule("apps/api/src")).toBe(outside);
    expect(checkNewModule("apps/api")).toBe(outside);
    expect(checkNewModule("packages/db/src/tables")).toBe(outside);

    const named =
      "The name of the module comes from the folders under src, which are then written in lowercase letters, digits and hyphens: orders/shipping.";
    expect(checkNewModule("apps/api/src/Billing")).toBe(named);
    expect(checkNewModule("apps/api/src/order_items")).toBe(named);
    expect(checkNewModule("apps/api/src/orders/-shipping")).toBe(named);
    expect(checkNewModule("apps/api/src/2fa")).toBe(named);
    expect(checkNewModule("apps/api/src/orders/2fa")).toBeUndefined();
    expect(checkNewModule("apps/web/src/order-items")).toBeUndefined();

    expect(createModule("apps/api/src", { path: APP, text: appModule })).toEqual({
      refused: outside,
    });
  });

  it("says what stops it in the module above, and writes nothing", () => {
    const create = (text: string, folder = "apps/api/src/billing") =>
      createModule(folder, { path: APP, text });

    expect(create(appModule, "apps/api/src/orders")).toEqual({
      refused: "This module already imports OrdersModule.",
    });
    expect(create(appModule.replace("    OrdersModule,\n", "    ...SHARED_MODULES,\n"))).toEqual({
      refused:
        "The imports of this module are not a written list: add the module in the Code view.",
    });
    expect(
      create(
        `import { Module } from "@nestjs/common";

@Module({ imports: SHARED_MODULES })
export class AppModule {}
`,
      ),
    ).toEqual({
      refused:
        "The imports of this module are not a written list: add the module in the Code view.",
    });
    expect(
      create(
        appModule.replace(
          'import { LoggerModule } from "nestjs-pino";',
          'import { LoggerModule } from "nestjs-pino";\nimport { BillingModule } from "@acme/billing";',
        ),
      ),
    ).toEqual({
      refused: `${APP} already imports a BillingModule from @acme/billing.`,
    });
    expect(create(`${appModule}\nclass BillingModule {}\n`)).toEqual({
      refused: `${APP} already declares a class BillingModule.`,
    });
    expect(create(`export class AppModule {}\n`)).toEqual({
      refused: "This file has no @Module class.",
    });
  });
});
