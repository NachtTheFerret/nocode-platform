// The index of a branch with its drafts over it (V3-ajouter-etape): what a creation saves as
// drafts (a table, an event, a function and its module) is known before its commit, as the index
// of the branch would know it once committed.
import { describe, expect, it } from "vitest";

import { createEvent, createFunction, createTable, SCHEMA_PATH } from "./create-elements";
import type { WrittenFile } from "./create-workflow";
import { indexProject, withDrafts } from "./project";
import { readFile } from "./read-file";
import type { IndexedElement, IndexedFunction, IndexedWorkflow } from "./types";

const ORDERS = "apps/api/src/orders/orders.module.ts";
const CHECKOUT = "apps/api/src/orders/workflows/checkout.workflow.ts";
const PAID = "apps/api/src/orders/events/order-paid.event.ts";

const workflowOn = (slug: string, event: string, from: string) => `import type { z } from "zod";

import { ${event} } from "${from}";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";

type Input = z.output<typeof ${event}.schema>;

@Workflow({
  slug: "${slug}",
  trigger: { type: "event", event: ${event}.name },
  input: ${event}.schema,
})
export class CheckoutWorkflow implements WorkflowRun<Input> {
  async run() {}
}
`;

const BRANCH = [
  {
    path: ORDERS,
    text: `import { Module } from "@nestjs/common";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule.forFeature({ events: [orderPaidEvent] })],
  providers: [CheckoutWorkflow],
})
export class OrdersModule {}
`,
  },
  {
    path: CHECKOUT,
    text: workflowOn("checkout", "orderPaidEvent", "#src/orders/events/order-paid.event"),
  },
  {
    path: PAID,
    text: `import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const orderPaidEvent = defineEvent("order.paid", z.object({ order_id: z.uuid() }));
`,
  },
];

/** A draft: the text it holds, or null when it deletes its file. */
type Draft = { path: string; text: string | null };

const textOf = (path: string) => BRANCH.find((file) => file.path === path)!.text;

/** The files a creation wrote, as drafts. */
function drafted(creation: { files: WrittenFile[] } | { refused: string }): Draft[] {
  if ("refused" in creation) throw new Error(creation.refused);
  return creation.files.map((file) => ({ path: file.path, text: file.text }));
}

/** The index of the branch, its drafts laid over it as the console reads them. */
function overlaid(drafts: Draft[]) {
  return withDrafts(
    indexProject(BRANCH).elements,
    drafts.flatMap((draft) => (draft.text === null ? [] : [readFile(draft.path, draft.text)])),
    drafts.flatMap((draft) => (draft.text === null ? [draft.path] : [])),
  );
}

/** The index of the branch once its drafts are committed. */
function committed(drafts: Draft[]) {
  const files = new Map(BRANCH.map((file) => [file.path, file.text]));
  for (const draft of drafts) {
    if (draft.text === null) files.delete(draft.path);
    else files.set(draft.path, draft.text);
  }
  return indexProject([...files].map(([path, text]) => ({ path, text }))).elements;
}

const sorted = (elements: readonly IndexedElement[]) =>
  elements.toSorted((a, b) =>
    `${a.path}#${a.declaredAs}`.localeCompare(`${b.path}#${b.declaredAs}`),
  );

const found = <Kind extends IndexedElement["kind"]>(
  elements: readonly IndexedElement[],
  kind: Kind,
  path: string,
) =>
  elements.find((element) => element.kind === kind && element.path === path) as
    | Extract<IndexedElement, { kind: Kind }>
    | undefined;

describe("the index with the drafts of its branch over it", () => {
  it("is the branch's when there is no draft", () => {
    const elements = indexProject(BRANCH).elements;
    expect(withDrafts(elements, [])).toEqual(elements);
  });

  it("knows a function a creation drafted, provided by the module the creation changed", () => {
    const drafts = drafted(
      createFunction(
        { folder: "apps/api/src/orders", slug: "notify-carrier" },
        { path: ORDERS, text: textOf(ORDERS) },
      ),
    );
    const elements = overlaid(drafts);

    const fn = found(
      elements as IndexedElement[],
      "function",
      "apps/api/src/orders/functions/notify-carrier.function.ts",
    ) as IndexedFunction | undefined;
    expect(fn).toMatchObject({ slug: "notify-carrier", modules: [ORDERS] });
    expect(fn?.steps.map((step) => step.method)).toEqual(["run"]);
    // The workflow the module provided still is: the module's draft lists it.
    expect(found(elements as IndexedElement[], "workflow", CHECKOUT)?.modules).toEqual([ORDERS]);
    expect(sorted(elements as IndexedElement[])).toEqual(sorted(committed(drafts)));
  });

  it("knows an event and a table a creation drafted, and names the trigger of a workflow drafted on the event", () => {
    const event = drafted(
      createEvent(
        { folder: "apps/api/src/orders", name: "order.shipped", fields: [] },
        { path: ORDERS, text: textOf(ORDERS) },
      ),
    );
    const table = drafted(
      createTable(
        { name: "shipments", columns: [{ name: "carrier", type: "string" }] },
        { path: SCHEMA_PATH, text: "" },
      ),
    );
    const shipping = "apps/api/src/orders/workflows/ship.workflow.ts";
    const drafts = [
      ...event,
      ...table,
      {
        path: shipping,
        text: workflowOn("ship", "orderShippedEvent", "#src/orders/events/order-shipped.event"),
      },
    ];
    const elements = overlaid(drafts) as IndexedElement[];

    expect(
      found(elements, "event", "apps/api/src/orders/events/order-shipped.event.ts"),
    ).toMatchObject({ name: "order.shipped", declaredAs: "orderShippedEvent" });
    expect(found(elements, "table", "packages/db/src/tables/shipments.table.ts")).toMatchObject({
      name: "shipments",
      declaredAs: "shipmentsTable",
    });
    expect(
      (found(elements, "workflow", shipping) as IndexedWorkflow | undefined)?.trigger,
    ).toMatchObject({ type: "event", event: "order.shipped" });
    expect(sorted(elements)).toEqual(sorted(committed(drafts)));
  });

  it("keeps the modules of the branch for a file its draft changes", () => {
    const drafts = [
      {
        path: CHECKOUT,
        text: textOf(CHECKOUT).replace(
          "async run() {}",
          'async run() {\n    await this.log("paid");\n  }',
        ),
      },
    ];
    const elements = overlaid(drafts) as IndexedElement[];

    expect(found(elements, "workflow", CHECKOUT)?.modules).toEqual([ORDERS]);
    expect(sorted(elements)).toEqual(sorted(committed(drafts)));
  });

  it("drops what the files drafts delete declared, and what a deleted module provided", () => {
    const elements = overlaid([
      { path: PAID, text: null },
      { path: ORDERS, text: null },
    ]) as IndexedElement[];

    expect(found(elements, "event", PAID)).toBeUndefined();
    const checkout = found(elements, "workflow", CHECKOUT);
    expect(checkout).toBeDefined();
    expect(checkout?.modules).toBeUndefined();
  });
});
