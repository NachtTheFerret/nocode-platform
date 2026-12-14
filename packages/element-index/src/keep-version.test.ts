import { describe, expect, it } from "vitest";

import { keepVersion, type KeptVersion } from "./keep-version";
import { readFile } from "./read-file";

const PATH = "apps/api/src/orders/workflows/ship-order.workflow.ts";
const MODULE = {
  path: "apps/api/src/orders/orders.module.ts",
  text: `import { Module } from "@nestjs/common";

import { ShipOrderWorkflow } from "#src/orders/workflows/ship-order.workflow";

@Module({
  providers: [ShipOrderWorkflow],
})
export class OrdersModule {}
`,
};

/** The workflow, its decorator as given, its run the steps given. */
const source = (steps: string[], settings = `  slug: "ship-order",\n  version: 1,`) =>
  `import { step, Workflow } from "@repo/workflow";

@Workflow({
${settings}
  trigger: { type: "event", event: "order.paid" },
})
export class ShipOrderWorkflow {
  async run() {
${steps.map((key) => `    await step("${key}", async () => "${key}");`).join("\n")}
  }
}
`;

const BEFORE = source(["reserve", "label"]);

function kept(after: string, before = BEFORE) {
  const result = keepVersion({ path: PATH, before, after, module: MODULE });
  expect(result).toBeDefined();
  expect(result).not.toHaveProperty("refused");
  return result as KeptVersion;
}

const textOf = (result: KeptVersion, path: string) =>
  result.files.find((file) => file.path === path)?.text ?? "";

describe("keepVersion", () => {
  it("keeps the old code under its number, and gives the new code the next one", () => {
    const result = kept(source(["reserve"]));

    expect(result).toMatchObject({
      slug: "ship-order",
      kept: 1,
      version: 2,
      reasons: ["étape label supprimée"],
      keptPath: "apps/api/src/orders/workflows/ship-order.v1.workflow.ts",
    });
    const keptCode = textOf(result, result.keptPath);
    expect(keptCode).toContain("export class ShipOrderWorkflowV1 {");
    expect(keptCode).not.toMatch(/\bShipOrderWorkflow\b/);
    const [keptWorkflow] = readFile(result.keptPath, keptCode).elements;
    expect(keptWorkflow).toMatchObject({ slug: "ship-order", version: 1 });

    const [now] = readFile(PATH, textOf(result, PATH)).elements;
    expect(now).toMatchObject({ slug: "ship-order", version: 2 });
    expect(textOf(result, PATH)).toBe(source(["reserve"], `  slug: "ship-order",\n  version: 2,`));
  });

  it("lists the kept class in the module, imported from its file", () => {
    const module = textOf(kept(source(["reserve"])), MODULE.path);

    expect(module).toContain(
      `import { ShipOrderWorkflowV1 } from "#src/orders/workflows/ship-order.v1.workflow";`,
    );
    expect(module).toContain("providers: [ShipOrderWorkflow, ShipOrderWorkflowV1],");
  });

  it("writes the next number after the slug when the decorator gives none", () => {
    const before = source(["reserve", "label"], `  slug: "ship-order",`);
    const result = kept(source(["reserve"], `  slug: "ship-order",`), before);

    expect(result).toMatchObject({ kept: 1, version: 2 });
    expect(textOf(result, PATH)).toContain(`  slug: "ship-order",\n  version: 2,\n`);
  });

  it("writes nothing for a compatible change, a number raised already, or a kept version", () => {
    const grown = source(["reserve", "label", "notify"]);
    expect(
      keepVersion({ path: PATH, before: BEFORE, after: grown, module: MODULE }),
    ).toBeUndefined();

    const raised = source(["reserve"], `  slug: "ship-order",\n  version: 2,`);
    expect(
      keepVersion({ path: PATH, before: BEFORE, after: raised, module: MODULE }),
    ).toBeUndefined();

    const keptPath = "apps/api/src/orders/workflows/ship-order.v1.workflow.ts";
    expect(
      keepVersion({ path: keptPath, before: BEFORE, after: source(["reserve"]), module: MODULE }),
    ).toBeUndefined();
  });

  it("refuses a workflow written with defineWorkflow, whose class it cannot rename", () => {
    const define = (steps: string[]) => `import { defineWorkflow, step } from "@repo/workflow";

export const shipOrder = defineWorkflow({
  slug: "ship-order",
  version: 1,
  trigger: { type: "event", event: "order.paid" },
  run: async () => {
${steps.map((key) => `    await step("${key}", async () => "${key}");`).join("\n")}
  },
});
`;
    expect(
      keepVersion({
        path: PATH,
        before: define(["reserve", "label"]),
        after: define(["reserve"]),
        module: MODULE,
      }),
    ).toEqual({
      refused: `${PATH} n'est pas une classe @Workflow : gardez l'ancienne version à la main.`,
    });
  });
});
