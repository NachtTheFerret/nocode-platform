import { describe, expect, it } from "vitest";

import { applyChanges, type Edit, editWorkflow, readFile } from "./index";
import { demoFiles } from "./test-corpus";
import type { IndexedWorkflow } from "./types";

// The settings of a workflow written in its code (V2-workflow-reglages): its name, its
// documentation, whether a run that fails undoes, the event that starts it, its route.

const FULFILL = "apps/api/src/orders/workflows/fulfill-order.workflow.ts";
const CHECKOUT = "apps/api/src/orders/workflows/checkout.workflow.ts";
const textOf = (path: string) => demoFiles().find((file) => file.path === path)?.text ?? "";

const workflowOf = (path: string, text: string) =>
  readFile(path, text).elements.find((element) => element.kind === "workflow") as IndexedWorkflow;

/** The text once the edit is made, or why it was refused. */
const apply = (path: string, edit: Edit, text = textOf(path)) => {
  const result = editWorkflow(path, text, edit);
  return "refused" in result ? { refused: result.refused } : applyChanges(text, result.changes);
};

describe("the settings of a workflow", () => {
  it("reads a description written on several lines, its escapes read, and settings in code", () => {
    const text = textOf(FULFILL)
      .replace(/description:\s*"[^"]*",/, "description: `# Préparer\n\nUn \\`run\\` et \\${x}.`,")
      .replace('name: "Préparer et expédier une commande"', "name: NAME");
    const workflow = workflowOf(FULFILL, text);
    expect(workflow.description).toBe("# Préparer\n\nUn `run` et ${x}.");
    expect(workflow.rollbackOnFailure).toBe(false);
    expect(workflow.asCode).toEqual({ name: "NAME" });
    // An escape the reader does not read: the description is code.
    const unicode = text.replace("# Préparer", "\\u0041");
    expect(workflowOf(FULFILL, unicode).description).toBeUndefined();
    expect(workflowOf(FULFILL, unicode).asCode?.description).toContain("\\u0041");
  });

  it("writes its name, and refuses an empty one", () => {
    const named = apply(FULFILL, { kind: "workflow-name", workflow: 0, name: " Expédier " });
    expect(named).toContain('name: "Expédier",');
    expect(workflowOf(FULFILL, named as string).name).toBe("Expédier");
    expect(apply(FULFILL, { kind: "workflow-name", workflow: 0, name: "a\nb" })).toEqual({
      refused: "Un workflow a un nom, sur une ligne.",
    });
    expect(apply(FULFILL, { kind: "workflow-name", workflow: 3, name: "x" })).toEqual({
      refused: "Ce workflow n'est plus dans le fichier.",
    });
  });

  it("writes its documentation as a string, or a template on several lines, and takes it off empty", () => {
    const markdown = "# Préparer\n\nUn `run` qui coûte ${prix} et \\ fin.\n";
    const written = apply(FULFILL, {
      kind: "workflow-description",
      workflow: 0,
      description: markdown,
    }) as string;
    expect(written).toContain("`# Préparer\n\nUn \\`run\\` qui coûte \\${prix} et \\\\ fin.`,");
    // Read again, it says what was written, its last line end aside.
    expect(workflowOf(FULFILL, written).description).toBe(markdown.trimEnd());
    expect(
      apply(FULFILL, { kind: "workflow-description", workflow: 0, description: "Une ligne." }),
    ).toMatch(/description:\s+"Une ligne\.",/);
    const gone = apply(FULFILL, { kind: "workflow-description", workflow: 0, description: " \n" });
    expect(gone).not.toContain("description:");
    expect(workflowOf(FULFILL, gone as string).description).toBeUndefined();
  });

  it("says nothing when a run that fails undoes, the engine's default, and writes false", () => {
    const undoes = apply(FULFILL, {
      kind: "workflow-rollback",
      workflow: 0,
      rollbackOnFailure: true,
    });
    expect(undoes).not.toContain("rollbackOnFailure");
    expect(workflowOf(FULFILL, undoes as string).rollbackOnFailure).toBeUndefined();
    const back = apply(
      FULFILL,
      { kind: "workflow-rollback", workflow: 0, rollbackOnFailure: false },
      undoes as string,
    );
    expect(workflowOf(FULFILL, back as string).rollbackOnFailure).toBe(false);
  });

  it("starts it with another event: the trigger, its input and its imports follow", () => {
    const delivered = apply(FULFILL, {
      kind: "workflow-event",
      workflow: 0,
      event: { local: "orderDeliveredEvent", from: "#src/orders/events/order-delivered.event" },
    }) as string;
    expect(delivered).toContain('trigger: { type: "event", event: orderDeliveredEvent.name },');
    expect(delivered).toContain("input: orderDeliveredEvent.schema,");
    expect(delivered).toContain("type Input = z.output<typeof orderDeliveredEvent.schema>;");
    // Nothing reads the old event any more: its import goes.
    expect(delivered).not.toContain("orderPaidEvent");
    expect(workflowOf(FULFILL, delivered).trigger).toEqual({
      type: "event",
      reference: { local: "orderDeliveredEvent", from: "#src/orders/events/order-delivered.event" },
    });
    // A new event is imported.
    const shipped = apply(FULFILL, {
      kind: "workflow-event",
      workflow: 0,
      event: { local: "orderShippedEvent", from: "#src/orders/events/order-shipped.event" },
    }) as string;
    expect(shipped).toContain(
      'import { orderShippedEvent } from "#src/orders/events/order-shipped.event";',
    );
    expect(
      apply(CHECKOUT, {
        kind: "workflow-event",
        workflow: 0,
        event: { local: "orderShippedEvent", from: "#src/orders/events/order-shipped.event" },
      }),
    ).toEqual({ refused: "Ce workflow n'est pas lancé par un événement." });
  });

  it("puts the new event's import in place of the old one's, alone on its line", () => {
    // Taken out and put in at the same line, the two imports overlapped: the edit was refused.
    const text = `import type { z } from "zod";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";

type Input = z.output<typeof orderPaidEvent.schema>;

@Workflow({
  slug: "pay-order",
  name: "Payer",
  version: 1,
  trigger: { type: "event", event: orderPaidEvent.name },
  input: orderPaidEvent.schema,
})
export class PayOrderWorkflow {
  async run(input: Input) {}
}
`;
    const path = "apps/api/src/orders/workflows/pay-order.workflow.ts";
    const shipped = apply(
      path,
      {
        kind: "workflow-event",
        workflow: 0,
        event: { local: "orderShippedEvent", from: "#src/orders/events/order-shipped.event" },
      },
      text,
    );
    expect(shipped).toBe(
      text
        .replace(
          'import { orderPaidEvent } from "#src/orders/events/order-paid.event";',
          'import { orderShippedEvent } from "#src/orders/events/order-shipped.event";',
        )
        .replaceAll("orderPaidEvent", "orderShippedEvent"),
    );
  });

  it("writes the method and the path of its route, and refuses what is not one", () => {
    expect(apply(CHECKOUT, { kind: "workflow-route", workflow: 0, method: "PUT" })).toContain(
      'route: { method: "PUT", path: "/checkout" },',
    );
    const path = apply(CHECKOUT, { kind: "workflow-route", workflow: 0, path: "/orders/:id" });
    expect(workflowOf(CHECKOUT, path as string).trigger).toEqual({
      type: "http",
      method: "POST",
      path: "/orders/:id",
    });
    expect(apply(CHECKOUT, { kind: "workflow-route", workflow: 0, path: "orders" })).toEqual({
      refused: "Un chemin commence par / et n'a pas d'espace : /orders/:id.",
    });
    expect(apply(CHECKOUT, { kind: "workflow-route", workflow: 0, method: "FETCH" })).toEqual({
      refused: "FETCH n'est pas une méthode HTTP.",
    });
    expect(apply(FULFILL, { kind: "workflow-route", workflow: 0, method: "GET" })).toEqual({
      refused: "Ce workflow n'est pas lancé par une requête HTTP.",
    });
    // A route it does not have yet is added.
    const bare = textOf(CHECKOUT).replace('  route: { method: "POST", path: "/checkout" },\n', "");
    expect(
      apply(CHECKOUT, { kind: "workflow-route", workflow: 0, method: "POST", path: "/pay" }, bare),
    ).toContain('route: { method: "POST", path: "/pay" }');
  });
});
