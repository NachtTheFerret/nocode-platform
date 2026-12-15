import { describe, expect, it } from "vitest";

import { applyChanges, type Edit, editWorkflow } from "./edit";
import { readFile } from "./read-file";
import type { IndexedWorkflow, OutlineNode } from "./types";
import { walkOutline } from "./workflow";

// An « Émettre » step added in the editor emitted an event that the console said no workflow
// emitted: the admin API reads `emits` from the decorator, which the editor did not write (test
// of 2026-12-13).

const PATH = "apps/api/src/orders/workflows/pay-order.workflow.ts";
const PAY_ORDER = `import { emit, Step, waitFor, Workflow } from "@repo/workflow";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";

@Workflow({ slug: "pay-order", trigger: { type: "manual" } })
export class PayOrderWorkflow {
  async run(input: Input) {
    await this.charge(input.order_id);
  }

  @Step()
  async charge(orderId: string) {
    return orderId;
  }
}
`;

/** The index of the branch: what names the events the file imports. */
const elements = [
  ["order-paid", "orderPaidEvent", "order.paid"],
  ["order-lost", "orderLostEvent", "order.lost"],
  ["order-delivered", "orderDeliveredEvent", "order.delivered"],
].map(([file, declaredAs, name]) => ({
  kind: "event",
  path: `apps/api/src/orders/events/${file}.event.ts`,
  declaredAs,
  name,
}));

const event = (local: string, file: string) => ({
  local,
  from: `#src/orders/events/${file}.event`,
});

const workflowOf = (text: string) =>
  readFile(PATH, text).elements.find(
    (element): element is IndexedWorkflow => element.kind === "workflow",
  )!;

/** Where the part of the outline of this kind (the first, or the last) starts. */
function at(text: string, kind: OutlineNode["kind"], last = false) {
  const found: OutlineNode[] = [];
  walkOutline(workflowOf(text).outline, (node) => {
    if (node.kind === kind) found.push(node);
  });
  const node = last ? found.at(-1) : found[0];
  if (!node) throw new Error(`No part ${kind}`);
  return node.at.from;
}

function edited(text: string, edit: Edit, known = elements) {
  const result = editWorkflow(PATH, text, edit, known);
  if ("refused" in result) throw new Error(`Refused: ${result.refused}`);
  return applyChanges(text, result.changes);
}

const emitPaid: Edit = {
  kind: "insert",
  place: { last: "run" },
  part: { kind: "emit", event: event("orderPaidEvent", "order-paid") },
};

describe("what a workflow's decorator declares it emits and waits for", () => {
  it("declares the event of an emission added, and takes it out with the step", () => {
    const added = edited(PAY_ORDER, emitPaid);
    expect(added).toContain(
      '@Workflow({ slug: "pay-order", trigger: { type: "manual" }, emits: ["order.paid"] })',
    );
    expect(added).toContain("await emit(orderPaidEvent, {});");
    expect(workflowOf(added).declared.emits).toEqual(["order.paid"]);

    const removed = edited(added, { kind: "remove", at: at(added, "emit") });
    expect(removed).toContain('@Workflow({ slug: "pay-order", trigger: { type: "manual" } })');
    expect(removed).not.toContain("emits");
  });

  it("declares the event of a wait added, beside what it declares already", () => {
    const text = PAY_ORDER.replace(
      'trigger: { type: "manual" } })',
      'trigger: { type: "manual" }, emits: ["order.audited"] })',
    );
    const waited = edited(text, {
      kind: "insert",
      place: { last: "run" },
      part: {
        kind: "wait",
        key: "delivered",
        event: event("orderDeliveredEvent", "order-delivered"),
      },
    });
    expect(waited).toContain('emits: ["order.audited"], waits: ["order.delivered"] })');
    // An event declared for code the reader does not follow stays, with another one added.
    const both = edited(waited, emitPaid);
    expect(both).toContain('emits: ["order.audited", "order.paid"], waits: ["order.delivered"]');
  });

  it("keeps an event declared while another step still emits it", () => {
    const twice = edited(edited(PAY_ORDER, emitPaid), emitPaid);
    expect(twice.match(/await emit\(orderPaidEvent/g)).toHaveLength(2);
    expect(twice).toContain('emits: ["order.paid"]');
    const once = edited(twice, { kind: "remove", at: at(twice, "emit", true) });
    expect(once).toContain('emits: ["order.paid"]');
  });

  it("keeps in step a declaration that names its events by their definition (K31)", () => {
    const declaring = (emits: string) =>
      PAY_ORDER.replace(
        'trigger: { type: "manual" } })',
        `trigger: { type: "manual" }, emits: ${emits} })`,
      );
    // Declared already: not a second time, by its name.
    const same = edited(declaring("[orderPaidEvent.name]"), emitPaid);
    expect(same).toContain("emits: [orderPaidEvent.name] })");
    // Beside another, which stays as it is written, known of the index or not.
    const beside = edited(declaring("[orderLostEvent.name, otherEvent.name]"), emitPaid);
    expect(beside).toContain('emits: [orderLostEvent.name, otherEvent.name, "order.paid"] })');
    // Taken out with the step that emitted it.
    const removed = edited(same, { kind: "remove", at: at(same, "emit") });
    expect(removed).toContain('@Workflow({ slug: "pay-order", trigger: { type: "manual" } })');
  });

  it("declares an event the code has and its decorator lacks, when asked (K21)", () => {
    const declare = { kind: "workflow-declares", workflow: 0 } as const;
    const emits = edited(PAY_ORDER, { ...declare, field: "emits", event: "order.paid" });
    expect(emits).toContain('trigger: { type: "manual" }, emits: ["order.paid"] })');
    // After those there, each as it is written.
    const beside = edited(
      PAY_ORDER.replace(
        'trigger: { type: "manual" } })',
        'trigger: { type: "manual" }, waits: [orderLostEvent.name, "order.sent"] })',
      ),
      { ...declare, field: "waits", event: "order.delivered" },
    );
    expect(beside).toContain('waits: [orderLostEvent.name, "order.sent", "order.delivered"] })');
    const inCode = PAY_ORDER.replace(
      'trigger: { type: "manual" } })',
      'trigger: { type: "manual" }, emits: EMITTED })',
    );
    expect(
      editWorkflow(PATH, inCode, { ...declare, field: "emits", event: "order.paid" }, elements),
    ).toEqual({
      refused:
        "Ce que ce workflow déclare dans emits est écrit en code : ajoutez-y order.paid dans la vue Code.",
    });
  });

  it("leaves a declaration written in code, and one it cannot name, as they are", () => {
    const inCode = PAY_ORDER.replace(
      'trigger: { type: "manual" } })',
      'trigger: { type: "manual" }, emits: EMITTED })',
    );
    expect(edited(inCode, emitPaid)).toContain("emits: EMITTED })");
    // The event unknown to the index: no name to declare, the step written all the same.
    const unknown = edited(PAY_ORDER, emitPaid, []);
    expect(unknown).toContain("await emit(orderPaidEvent, {});");
    expect(unknown).not.toContain("emits:");
  });
});
