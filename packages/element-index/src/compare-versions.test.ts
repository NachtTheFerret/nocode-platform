import { describe, expect, it } from "vitest";

import { compareVersions } from "./compare-versions";
import { readFile } from "./read-file";
import { said } from "./say";
import type { IndexedWorkflow } from "./types";

const PATH = "apps/api/src/orders/ship-order.workflow.ts";

/** A workflow an event starts, whose `run` is the body given. */
function workflow(body: string, trigger = `{ type: "event", event: "order.paid" }`) {
  const text = `import { emit, group, sleep, step, waitFor, Workflow } from "@repo/workflow";

@Workflow({ slug: "ship-order", version: 1, trigger: ${trigger} })
export class ShipOrderWorkflow {
  async run(input: { order_id: string; express: boolean }) {
${body}
  }
}
`;
  const [element] = readFile(PATH, text).elements;
  expect(element?.kind).toBe("workflow");
  return element as IndexedWorkflow;
}

const BEFORE = `    await step("reserve", async () => 1);
    if (input.express) {
      await step("courier", async () => 2);
    }
    await sleep("1h", { key: "cool_down" });
    await waitFor("order.delivered", { key: "delivered", timeout: "7d" });`;

const compare = (after: string, trigger?: string) =>
  compareVersions(workflow(BEFORE), workflow(after, trigger));

describe("compareVersions", () => {
  it("lets the same code through", () => {
    expect(compare(BEFORE)).toEqual({ breaking: false, reasons: [] });
  });

  it("lets a step added at the end of the workflow through, and a setting changed", () => {
    const after = `${BEFORE.replace(`"7d"`, `"14d"`).replace(`"1h"`, `"2h"`)}
    await step("notify", async () => 3);
    if (input.express) {
      await step("thank", async () => 4);
    }`;
    expect(compare(after)).toEqual({ breaking: false, reasons: [] });
  });

  it("breaks on a step removed, and on steps reordered", () => {
    expect(compare(BEFORE.replace(`    await step("reserve", async () => 1);\n`, ""))).toEqual({
      breaking: true,
      reasons: [said("change.step.removed", { name: "reserve" })],
    });
    const swapped = `    await sleep("1h", { key: "cool_down" });
    await step("reserve", async () => 1);
    if (input.express) {
      await step("courier", async () => 2);
    }
    await waitFor("order.delivered", { key: "delivered", timeout: "7d" });`;
    expect(compare(swapped).reasons.map((reason) => reason.message)).toContain("steps reordered");
  });

  it("breaks on a step replaced by another, or added before the end", () => {
    expect(
      compare(BEFORE.replace(`"reserve"`, `"hold"`)).reasons.map((reason) => reason.message),
    ).toEqual(["step reserve removed", "step hold added before the end"]);
    const inserted = BEFORE.replace(
      `    await sleep(`,
      `    await step("weigh", async () => 5);\n    await sleep(`,
    );
    expect(compare(inserted).reasons.map((reason) => reason.message)).toEqual([
      "step weigh added before the end",
    ]);
  });

  it("breaks on a step added in a block, even at the end of the workflow", () => {
    const after = `${BEFORE}
    if (input.express) {
      await step("thank", async () => 4);
    }`;
    const grown = after.replace(
      `      await step("courier", async () => 2);`,
      `      await step("courier", async () => 2);\n      await step("call", async () => 6);`,
    );
    expect(compare(grown).reasons.map((reason) => reason.message)).toEqual([
      "step call added before the end",
    ]);
    const last = `    await step("reserve", async () => 1);
    if (input.express) {
      await step("courier", async () => 2);
    }
    await sleep("1h", { key: "cool_down" });
    await waitFor("order.delivered", { key: "delivered", timeout: "7d" });
    await group("wrap", async () => {
      await step("box", async () => 7);
    });`;
    const before = workflow(last);
    const after2 = workflow(
      last.replace(
        `      await step("box", async () => 7);`,
        `      await step("box", async () => 7);\n      await step("tape", async () => 8);`,
      ),
    );
    expect(compareVersions(before, after2).reasons.map((reason) => reason.message)).toEqual([
      "step tape added in a block",
    ]);
  });

  it("breaks on the condition of an if, or the event a wait waits for", () => {
    expect(
      compare(BEFORE.replace("if (input.express)", "if (!input.express)")).reasons.map(
        (reason) => reason.message,
      ),
    ).toEqual(["condition of an If changed (!input.express)"]);
    expect(
      compare(BEFORE.replace(`"order.delivered"`, `"order.received"`)).reasons.map(
        (reason) => reason.message,
      ),
    ).toEqual(["event awaited by delivered changed"]);
  });

  it("breaks on a step moved into another block", () => {
    const moved = `    if (input.express) {
      await step("reserve", async () => 1);
      await step("courier", async () => 2);
    }
    await sleep("1h", { key: "cool_down" });
    await waitFor("order.delivered", { key: "delivered", timeout: "7d" });`;
    expect(compare(moved).reasons.map((reason) => reason.message)).toContain(
      "step reserve moved to another block",
    );
  });

  it("breaks on the trigger, never for a workflow HTTP started", () => {
    expect(
      compare(BEFORE, `{ type: "event", event: "order.created" }`).reasons.map(
        (reason) => reason.message,
      ),
    ).toEqual(["trigger changed"]);
    const http = `{ type: "http", method: "POST", path: "/orders" }`;
    expect(
      compareVersions(workflow(BEFORE, http), workflow(`    await step("x", async () => 0);`)),
    ).toEqual({ breaking: false, reasons: [] });
  });
});
