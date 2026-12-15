import { describe, expect, it } from "vitest";

import { indexProject, oldVersionsUsing, versionsSaid } from "./index";

// Step 9 of the conception: a column an old version of a workflow still uses, removed from its
// table, would fail the runs left on that version.

const TABLE = "packages/db/src/tables/orders.table.ts";
const CURRENT = "apps/api/src/orders/workflows/ship-order.workflow.ts";
const KEPT = "apps/api/src/orders/workflows/ship-order.v1.workflow.ts";

const table = (columns: string) => ({
  path: TABLE,
  text: `import { snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const ordersTable = snakeCase.table("orders", { ${columns} });
`,
});

/** Version `version` of ship-order, whose one step reads the order and writes `set`. */
const shipOrder = (path: string, className: string, version: number, set: string) => ({
  path,
  text: `import { Inject } from "@nestjs/common";
import { type Db, ordersTable } from "@repo/db";
import { Step } from "@repo/workflow";
import { eq } from "drizzle-orm";

import { Workflow } from "#src/workflows/workflow.decorator";
import { WORKFLOW_DB } from "#src/workflows/workflows.module";

@Workflow({ slug: "ship-order", version: ${version}, trigger: { type: "manual" } })
export class ${className} {
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run(input: { id: string }) {
    await this.ship(input.id);
  }

  @Step()
  async ship(orderId: string) {
    const [shipRow] = await this.db
      .update(ordersTable)
      .set({ ${set}: "sent" })
      .where(eq(ordersTable.id, orderId))
      .returning();
    return shipRow;
  }
}
`,
});

const project = (columns: string) =>
  indexProject([
    table(columns),
    shipOrder(CURRENT, "ShipOrderWorkflow", 2, "status"),
    shipOrder(KEPT, "ShipOrderWorkflowV1", 1, "label_url"),
  ]);

const gone = (columns: string) =>
  project(columns).problems.filter((problem) => problem.code === "column-gone-for-old-version");

describe("a column an old version of a workflow uses", () => {
  it("is an error once its table no longer has it, at the query of the old version", () => {
    expect(gone("id: uuid(), status: text()")).toEqual([
      expect.objectContaining({
        severity: "error",
        path: KEPT,
        message:
          "La colonne label_url de orders n'existe plus, et la version 1 de ship-order l'utilise encore : ses runs pas finis échoueraient à cette étape. Remettez la colonne, ou retirez la version 1 quand plus aucun run ne l'utilise.",
      }),
    ]);
  });

  it("is nothing while the table has it, and the newest version is never held to it", () => {
    expect(gone("id: uuid(), status: text(), label_url: text()")).toEqual([]);
    // The newest version naming a column gone is tsc's to say, as for any code.
    const index = indexProject([
      table("id: uuid(), label_url: text()"),
      shipOrder(CURRENT, "ShipOrderWorkflow", 2, "status"),
    ]);
    expect(
      index.problems.filter((problem) => problem.code === "column-gone-for-old-version"),
    ).toEqual([]);
  });

  it("says which old versions use a column, for the editor to refuse to remove it", () => {
    const { elements } = project("id: uuid(), status: text(), label_url: text()");
    expect(oldVersionsUsing(elements, "orders", "label_url")).toEqual([
      { slug: "ship-order", version: 1, path: KEPT },
    ]);
    // In its condition too.
    expect(oldVersionsUsing(elements, "orders", "id")).toEqual([
      { slug: "ship-order", version: 1, path: KEPT },
    ]);
    expect(oldVersionsUsing(elements, "orders", "status")).toEqual([]);
    expect(versionsSaid([{ slug: "a", version: 1 }])).toBe("la version 1 de a");
    expect(
      versionsSaid([
        { slug: "a", version: 1 },
        { slug: "a", version: 2 },
        { slug: "b", version: 4 },
      ]),
    ).toBe("la version 1 de a, la version 2 de a et la version 4 de b");
  });
});
