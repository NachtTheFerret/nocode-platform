import { describe, expect, it } from "vitest";

import {
  applyChanges,
  type Edit,
  editWorkflow,
  freeNamed,
  guarded,
  type NewPart,
  type PartPlace,
} from "./edit";
import { blockCode } from "./edit-code";
import { readFile } from "./read-file";
import { namesAt } from "./scope";
import type { IndexedWorkflow, OutlineNode } from "./types";
import { walkOutline } from "./workflow";

// The writer of the editor (ADR 0019, revised 2026-11-25): each visual edit is a small change of
// the text where the part is; the rest of the file stays as written.

const PATH = "apps/api/src/orders/workflows/ship-order.workflow.ts";
const SHIP_ORDER = `import { emit, group, rollback, sleep, step, Step, waitFor, WorkflowError } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";

import { orderDeliveredEvent } from "#src/orders/events/order-delivered.event";
import { shippingFailedEvent } from "#src/orders/events/shipping-failed.event";

@Workflow({ slug: "ship-order", trigger: { type: "manual" } })
export class ShipOrderWorkflow {
  async run(input: Input) {
    await group("shipping", async () => {
      try {
        // The label first: the carrier needs it.
        const label = await this.label(input.order_id);
        await sleep("1h", { key: "cool_down" });
        await this.notify(label);
      } catch {
        await rollback();
        await emit(shippingFailedEvent, { order_id: input.order_id });
      }
    });

    const delivered = await waitFor(orderDeliveredEvent, { key: "delivered" });
    if (delivered === null) {
      throw new WorkflowError(504, "Never delivered");
    }
    await step("report", () => ({ done: true }));
  }

  @Step({ attempts: 3, undo: "cancelLabel" })
  async label(orderId: string) {
    return httpRequest({ method: "POST", url: "https://carrier.example/labels", body: { orderId } });
  }

  @Step({ attempts: 5 })
  async cancelLabel() {
    return httpRequest({ method: "DELETE", url: "https://carrier.example/labels/1" });
  }

  @Step()
  async notify(label: unknown) {
    return httpRequest({ method: "POST", url: "https://mail.example/send", body: { label } });
  }
}
`;

const workflowOf = (text: string) =>
  readFile(PATH, text).elements.find(
    (element): element is IndexedWorkflow => element.kind === "workflow",
  ) as IndexedWorkflow;

/** The part of the outline whose key, or kind, is given: where it starts. */
function at(text: string, name: string) {
  let found: OutlineNode | undefined;
  walkOutline(workflowOf(text).outline, (node) => {
    if (found) return;
    if (("key" in node && node.key === name) || node.kind === name) found = node;
  });
  if (!found) throw new Error(`No part ${name}`);
  return found.at.from;
}

/** The text once the edit is made; it fails the test when the edit is refused. */
function edited(text: string, edit: Edit) {
  const result = editWorkflow(PATH, text, edit);
  if ("refused" in result) throw new Error(`Refused: ${result.refused}`);
  return applyChanges(text, result.changes);
}

const refused = (text: string, edit: Edit) => {
  const result = editWorkflow(PATH, text, edit);
  return "refused" in result ? result.refused : undefined;
};

describe("the settings of a step", () => {
  it("changes the attempts of a step written as a method, in its decorator only", () => {
    const text = edited(SHIP_ORDER, { kind: "attempts", at: at(SHIP_ORDER, "label"), attempts: 7 });
    expect(text).toBe(
      SHIP_ORDER.replace(
        '@Step({ attempts: 3, undo: "cancelLabel" })',
        '@Step({ attempts: 7, undo: "cancelLabel" })',
      ),
    );
  });

  it("adds an option to a decorator that has none, and takes the last one off", () => {
    const added = edited(SHIP_ORDER, {
      kind: "backoff",
      at: at(SHIP_ORDER, "notify"),
      backoff: "5s",
    });
    expect(added).toContain('  @Step({ backoff: "5s" })\n  async notify(');
    const gone = edited(added, { kind: "backoff", at: at(added, "notify"), backoff: undefined });
    expect(gone).toBe(SHIP_ORDER);
  });

  it("takes an option off and keeps the others", () => {
    const text = edited(SHIP_ORDER, {
      kind: "attempts",
      at: at(SHIP_ORDER, "label"),
      attempts: undefined,
    });
    expect(text).toContain('  @Step({ undo: "cancelLabel" })\n  async label(');
  });

  it("goes on with a value when the step fails, or stops the run again", () => {
    const skip = edited(SHIP_ORDER, {
      kind: "on-failure",
      at: at(SHIP_ORDER, "notify"),
      skipWith: "null",
    });
    expect(skip).toContain('@Step({ onFailure: { action: "skip", value: null } })');
    const node = workflowOf(skip).outline.flatMap((part) =>
      part.kind === "group" ? part.body : [part],
    );
    expect(JSON.stringify(node)).toContain('"skipWith":"null"');
    expect(edited(skip, { kind: "on-failure", at: at(skip, "notify"), skipWith: undefined })).toBe(
      SHIP_ORDER,
    );
  });

  it("sets the options of a step written in place, its third argument", () => {
    const text = edited(SHIP_ORDER, {
      kind: "attempts",
      at: at(SHIP_ORDER, "report"),
      attempts: 2,
    });
    expect(text).toContain('await step("report", () => ({ done: true }), { attempts: 2 });');
  });

  it("refuses the settings of a function's step, of another part, and what is not a number of attempts", () => {
    expect(
      refused(SHIP_ORDER, { kind: "attempts", at: at(SHIP_ORDER, "label"), attempts: 0 }),
    ).toBe("Le nombre d'essais est un entier, au moins 1.");
    expect(
      refused(SHIP_ORDER, { kind: "backoff", at: at(SHIP_ORDER, "label"), backoff: "soon" }),
    ).toBe("Un délai s'écrit 500ms, 5s, 10m, 2h ou 7d.");
    expect(
      refused(SHIP_ORDER, { kind: "attempts", at: at(SHIP_ORDER, "cool_down"), attempts: 2 }),
    ).toBe("Ce réglage est celui d'une étape.");
    const injected = SHIP_ORDER.replace(
      'import { shippingFailedEvent } from "#src/orders/events/shipping-failed.event";\n',
      'import { shippingFailedEvent } from "#src/orders/events/shipping-failed.event";\nimport { Invoices } from "#src/billing/invoices.function";\n',
    ).replace(
      "  async run(input: Input) {\n",
      "  constructor(private readonly invoices: Invoices) {}\n\n  async run(input: Input) {\n    await this.invoices.send(input.order_id);\n",
    );
    const send = workflowOf(injected).outline[0];
    expect(send).toMatchObject({ kind: "step", does: "function" });
    expect(refused(injected, { kind: "attempts", at: send!.at.from, attempts: 2 })).toBe(
      "Cette étape est celle d'une fonction : ses réglages sont dans son fichier.",
    );
  });

  it("finds an option written with a quoted key, as the reader does", () => {
    const text = SHIP_ORDER.replace(
      '@Step({ attempts: 3, undo: "cancelLabel" })',
      '@Step({ "attempts": 3, undo: "cancelLabel" })',
    );
    expect(workflowOf(text).outline.length).toBeGreaterThan(0);
    expect(edited(text, { kind: "attempts", at: at(text, "label"), attempts: 7 })).toContain(
      '@Step({ "attempts": 7, undo: "cancelLabel" })',
    );
  });

  it("refuses an option written as a shorthand", () => {
    const text = SHIP_ORDER.replace("@Step({ attempts: 5 })", "@Step({ attempts })");
    expect(
      refused(text, { kind: "attempts", at: at(text, "label"), attempts: 2, undo: true }),
    ).toBe("L'option attempts n'est pas écrite telle quelle.");
  });

  it("takes durations as the engine does: decimals, and no more than 36500 days", () => {
    expect(
      edited(SHIP_ORDER, { kind: "backoff", at: at(SHIP_ORDER, "notify"), backoff: "1.5s" }),
    ).toContain('@Step({ backoff: "1.5s" })');
    expect(
      edited(SHIP_ORDER, { kind: "duration", at: at(SHIP_ORDER, "cool_down"), duration: "36500d" }),
    ).toContain('await sleep("36500d"');
    expect(
      refused(SHIP_ORDER, {
        kind: "duration",
        at: at(SHIP_ORDER, "cool_down"),
        duration: "36501d",
      }),
    ).toBe("Une durée va au plus jusqu'à 36500d.");
    expect(
      refused(SHIP_ORDER, { kind: "timeout", at: at(SHIP_ORDER, "delivered"), timeout: "5 s" }),
    ).toBe("Un délai s'écrit 500ms, 5s, 10m, 2h ou 7d.");
  });

  it("refuses a value to go on with that is not one expression, naming the field", () => {
    for (const skipWith of ["{ a: 1", "1 })", "a, b"]) {
      expect(
        refused(SHIP_ORDER, { kind: "on-failure", at: at(SHIP_ORDER, "notify"), skipWith }),
        skipWith,
      ).toBe("La valeur avec laquelle le run continue ne se lit pas comme une expression.");
    }
    expect(
      edited(SHIP_ORDER, {
        kind: "on-failure",
        at: at(SHIP_ORDER, "notify"),
        skipWith: "{ sent: false }",
      }),
    ).toContain('@Step({ onFailure: { action: "skip", value: { sent: false } } })');
  });
});

describe("the step that undoes another", () => {
  // The reader gives it the place of the call of the step it undoes: `undo: true` names it.
  it("changes the settings of its own decorator, not those of the step it undoes", () => {
    const undo = workflowOf(SHIP_ORDER).outline.flatMap((node) =>
      node.kind === "group" ? node.body : [],
    );
    expect(JSON.stringify(undo)).toContain('"key":"cancelLabel"');
    const text = edited(SHIP_ORDER, {
      kind: "attempts",
      at: at(SHIP_ORDER, "label"),
      attempts: 9,
      undo: true,
    });
    expect(text).toBe(
      SHIP_ORDER.replace(
        "  @Step({ attempts: 5 })\n  async cancelLabel",
        "  @Step({ attempts: 9 })\n  async cancelLabel",
      ),
    );
  });

  it("renames its method and the undo that names it, not the step it undoes", () => {
    const text = edited(SHIP_ORDER, {
      kind: "rename",
      at: at(SHIP_ORDER, "label"),
      name: "undoIt",
      undo: true,
    });
    expect(text).toBe(
      SHIP_ORDER.replace('undo: "cancelLabel"', 'undo: "undoIt"').replace(
        "async cancelLabel()",
        "async undoIt()",
      ),
    );
  });

  it("is neither removed nor followed by a part here", () => {
    expect(refused(SHIP_ORDER, { kind: "remove", at: at(SHIP_ORDER, "label"), undo: true })).toBe(
      "Cette étape en défait une autre : retirez-la dans la vue Code.",
    );
    expect(
      refused(SHIP_ORDER, {
        kind: "insert",
        place: { after: at(SHIP_ORDER, "label"), undo: true },
        part: { kind: "sleep", key: "settle", duration: "5s" },
      }),
    ).toBe(
      "Rien ne s'ajoute après une étape qui en défait une autre : ajoutez la partie dans la vue Code.",
    );
    expect(
      refused(SHIP_ORDER, {
        kind: "attempts",
        at: at(SHIP_ORDER, "notify"),
        attempts: 2,
        undo: true,
      }),
    ).toBe("Aucune étape ne défait celle-ci.");
  });
});

describe("the settings of the other parts", () => {
  it("changes the duration of a sleep, the delay of a wait, a failure and a rollback", () => {
    let text = edited(SHIP_ORDER, {
      kind: "duration",
      at: at(SHIP_ORDER, "cool_down"),
      duration: "2h",
    });
    expect(text).toContain('await sleep("2h", { key: "cool_down" });');
    text = edited(text, { kind: "timeout", at: at(text, "delivered"), timeout: "7d" });
    expect(text).toContain('waitFor(orderDeliveredEvent, { key: "delivered", timeout: "7d" });');
    text = edited(text, { kind: "failure", at: at(text, "fail"), status: 410, message: "Gone" });
    expect(text).toContain('throw new WorkflowError(410, "Gone");');
    text = edited(text, { kind: "scope", at: at(text, "rollback"), scope: "run" });
    expect(text).toContain('await rollback({ scope: "run" });');
    text = edited(text, { kind: "scope", at: at(text, "rollback"), scope: "block" });
    expect(text).toContain("await rollback();");
  });

  it("changes only what a failure is given: a message written in code stays", () => {
    const late = SHIP_ORDER.replace(
      'throw new WorkflowError(504, "Never delivered");',
      "throw new WorkflowError(409, `Order ${input.order_id} is late`);",
    );
    expect(edited(late, { kind: "failure", at: at(late, "fail"), status: 410 })).toContain(
      "throw new WorkflowError(410, `Order ${input.order_id} is late`);",
    );
    expect(
      edited(SHIP_ORDER, { kind: "failure", at: at(SHIP_ORDER, "fail"), message: "Lost" }),
    ).toContain('throw new WorkflowError(504, "Lost");');
    const bare = SHIP_ORDER.replace(
      'throw new WorkflowError(504, "Never delivered");',
      "throw new WorkflowError(404);",
    );
    expect(edited(bare, { kind: "failure", at: at(bare, "fail"), status: 410 })).toContain(
      "throw new WorkflowError(410);",
    );
    expect(edited(bare, { kind: "failure", at: at(bare, "fail"), message: "Gone" })).toContain(
      'throw new WorkflowError(404, "Gone");',
    );
    const coded = SHIP_ORDER.replace(
      'throw new WorkflowError(504, "Never delivered");',
      "throw new WorkflowError(STATUS, reason);",
    );
    expect(edited(coded, { kind: "failure", at: at(coded, "fail"), message: "Gone" })).toContain(
      'throw new WorkflowError(STATUS, "Gone");',
    );
  });

  it("refuses a failure given nothing, or a status that is not one", () => {
    expect(refused(SHIP_ORDER, { kind: "failure", at: at(SHIP_ORDER, "fail") })).toBe(
      "Donnez à cet échec un code, un message ou les deux.",
    );
    for (const status of [Number.NaN, 600, 99.5]) {
      expect(refused(SHIP_ORDER, { kind: "failure", at: at(SHIP_ORDER, "fail"), status })).toBe(
        "Le code d'un échec est un statut HTTP, de 100 à 599.",
      );
    }
  });
});

describe("removing a part", () => {
  it("takes the call, its comment and its method out, and what undoes it once unused", () => {
    // `label` names a value the code reads further down: it cannot go before what reads it.
    expect(refused(SHIP_ORDER, { kind: "remove", at: at(SHIP_ORDER, "label") })).toBe(
      "label sert plus loin : retirez d'abord ce qui s'en sert.",
    );
    const text = edited(edited(SHIP_ORDER, { kind: "remove", at: at(SHIP_ORDER, "notify") }), {
      kind: "remove",
      at: at(edited(SHIP_ORDER, { kind: "remove", at: at(SHIP_ORDER, "notify") }), "label"),
    });
    expect(text).not.toContain("this.label");
    expect(text).not.toContain("The label first");
    expect(text).not.toContain("async label(");
    expect(text).not.toContain("async cancelLabel(");
    expect(text).not.toContain("async notify(");
    // Nothing calls httpRequest now: its import goes too.
    expect(text).not.toContain("@repo/workflow/runtime");
    expect(text).toContain(
      '      try {\n        await sleep("1h", { key: "cool_down" });\n      } catch {',
    );
    expect(text).toMatch(/report", \(\) => \(\{ done: true \}\)\);\n {2}\}\n\}\n$/);
  });

  it("takes a whole block out, and the names nothing reads any more from the imports", () => {
    const text = edited(SHIP_ORDER, { kind: "remove", at: at(SHIP_ORDER, "if") });
    expect(text).not.toContain("WorkflowError");
    expect(text).toContain(
      'import { emit, group, rollback, sleep, step, Step, waitFor } from "@repo/workflow";',
    );
    expect(text).toContain(
      '    const delivered = await waitFor(orderDeliveredEvent, { key: "delivered" });\n    await step("report"',
    );
  });

  it("keeps the part a return gives when the return goes, awaited", () => {
    const text = SHIP_ORDER.replace(
      "        await this.notify(label);\n",
      '        return waitFor(orderDeliveredEvent, { key: "late" });\n',
    );
    const leaving = workflowOf(text)
      .outline.flatMap((node) => (node.kind === "group" ? node.body : []))
      .flatMap((node) => (node.kind === "try" ? node.try : []))
      .find((node) => node.kind === "return");
    expect(leaving).toMatchObject({ leaves: "shipping" });
    expect(edited(text, { kind: "remove", at: leaving!.at.from })).toContain(
      '        await sleep("1h", { key: "cool_down" });\n        await waitFor(orderDeliveredEvent, { key: "late" });\n',
    );
  });

  it("refuses a block of code and a step inside another expression", () => {
    const text = SHIP_ORDER.replace(
      "    if (delivered === null) {",
      "    if (await this.notify(1)) {",
    );
    const condition = workflowOf(text).outline.find((node) => node.kind === "if");
    const check = condition?.kind === "if" ? condition.checks[0] : undefined;
    expect(check).toMatchObject({ kind: "step", key: "notify" });
    expect(refused(text, { kind: "remove", at: check!.at.from })).toBe(
      "Cette partie est dans une autre expression (une condition, un return) : modifiez-la dans le code.",
    );
    const code = SHIP_ORDER.replace(
      "    const delivered",
      "    const kept = 1;\n    const delivered",
    );
    const block = workflowOf(code).outline.find((node) => node.kind === "code");
    expect(refused(code, { kind: "remove", at: block!.at.from })).toBe(
      "Un bloc de code se modifie dans la vue Code.",
    );
  });

  it("sees a name read as a shorthand property: `{ label }`", () => {
    const text = SHIP_ORDER.replace("await this.notify(label);", "await this.notify({ label });");
    expect(refused(text, { kind: "remove", at: at(text, "label") })).toBe(
      "label sert plus loin : retirez d'abord ce qui s'en sert.",
    );
    const answered = SHIP_ORDER.replace("if (delivered === null) {", "if (input.late) {").replace(
      '    await step("report", () => ({ done: true }));\n',
      '    await step("report", () => ({ done: true }));\n    return { delivered };\n',
    );
    expect(refused(answered, { kind: "remove", at: at(answered, "delivered") })).toBe(
      "delivered sert plus loin : retirez d'abord ce qui s'en sert.",
    );
  });

  it("keeps an import still read as a shorthand property", () => {
    const text = SHIP_ORDER.replace(
      'import { shippingFailedEvent } from "#src/orders/events/shipping-failed.event";\n',
      'import { schema } from "#src/orders/schema";\nimport { shippingFailedEvent } from "#src/orders/events/shipping-failed.event";\n',
    ).replace(
      '    await step("report", () => ({ done: true }));\n',
      '    await step("check", () => schema);\n    await step("report", () => ({ done: true }));\n    return { schema };\n',
    );
    const result = edited(text, { kind: "remove", at: at(text, "check") });
    expect(result).not.toContain('step("check"');
    expect(result).toContain('import { schema } from "#src/orders/schema";');
  });

  it("keeps the default name of an import whose other names go", () => {
    const text = SHIP_ORDER.replace(
      'import { httpRequest } from "@repo/workflow/runtime";\n',
      'import { httpRequest } from "@repo/workflow/runtime";\nimport dayjs, { extend } from "dayjs";\n',
    ).replace(
      '    await step("report", () => ({ done: true }));\n',
      '    await step("stretch", () => extend(1));\n    await step("report", () => ({ done: dayjs() }));\n',
    );
    const result = edited(text, { kind: "remove", at: at(text, "stretch") });
    expect(result).toContain('import dayjs from "dayjs";\n');
    expect(result).not.toContain("extend");
  });

  it("takes out the whole of an import written on several lines", () => {
    const text = SHIP_ORDER.replace(
      'import { shippingFailedEvent } from "#src/orders/events/shipping-failed.event";\n',
      'import {\n  shippingFailedEventWithAVeryLongName,\n  shippingFailedEventWithAnEvenLongerName,\n} from "#src/orders/events/shipping-failed-with-long-names.event";\n',
    ).replace(
      "        await emit(shippingFailedEvent, { order_id: input.order_id });\n",
      "        await emit(shippingFailedEventWithAVeryLongName, {});\n        await emit(shippingFailedEventWithAnEvenLongerName, {});\n",
    );
    const emission = (current: string) =>
      workflowOf(current)
        .outline.flatMap((node) => (node.kind === "group" ? node.body : []))
        .flatMap((node) => (node.kind === "try" ? node.catch : []))
        .find((node) => node.kind === "emit") as OutlineNode;
    // One name goes: the other stays, on lines of its own as the formatter would have it.
    let result = edited(text, { kind: "remove", at: emission(text).at.from });
    expect(result).toContain(
      'import {\n  shippingFailedEventWithAnEvenLongerName,\n} from "#src/orders/events/shipping-failed-with-long-names.event";\n',
    );
    result = edited(result, { kind: "remove", at: emission(result).at.from });
    expect(result).not.toContain("WithAVeryLongName");
    expect(result).not.toContain("WithAnEvenLongerName");
    expect(result).toContain(
      'import { orderDeliveredEvent } from "#src/orders/events/order-delivered.event";\n\n@Workflow',
    );
  });

  it("takes out two imports that share a line without breaking it", () => {
    const text = SHIP_ORDER.replace(
      'import { httpRequest } from "@repo/workflow/runtime";\n',
      'import { httpRequest } from "@repo/workflow/runtime";\nimport { a } from "#src/a"; import { b } from "#src/b";\n',
    ).replace(
      '    await step("report", () => ({ done: true }));\n',
      '    await step("both", () => a + b);\n    await step("report", () => ({ done: true }));\n',
    );
    const result = edited(text, { kind: "remove", at: at(text, "both") });
    expect(result).not.toContain('"#src/a"');
    expect(result).not.toContain('"#src/b"');
  });

  it("takes the comment above a removed method and the comment after a removed call", () => {
    const commented = SHIP_ORDER.replace(
      "  @Step({ attempts: 5 })\n  async cancelLabel",
      "  /** Undoes label: given what it gave. */\n  @Step({ attempts: 5 })\n  async cancelLabel",
    )
      .replace("  @Step()\n  async notify", "  // Tells the customer.\n  @Step()\n  async notify")
      .replace(
        'await sleep("1h", { key: "cool_down" });',
        'await sleep("1h", { key: "cool_down" }); // rests a bit',
      );
    const withoutNotify = edited(commented, { kind: "remove", at: at(commented, "notify") });
    const text = edited(withoutNotify, { kind: "remove", at: at(withoutNotify, "label") });
    expect(text).not.toContain("Undoes label");
    expect(text).not.toContain("Tells the customer");
    expect(text).toMatch(/report", \(\) => \(\{ done: true \}\)\);\n {2}\}\n\}\n$/);
    const rested = edited(commented, { kind: "remove", at: at(commented, "cool_down") });
    expect(rested).not.toContain("rests a bit");
    expect(rested).toContain(
      "        const label = await this.label(input.order_id);\n        await this.notify(label);\n",
    );
  });
});

describe("renaming a part", () => {
  it("renames a step written as a method: the method, and the calls to it", () => {
    const text = edited(SHIP_ORDER, { kind: "rename", at: at(SHIP_ORDER, "label"), name: "print" });
    expect(text).toContain("const label = await this.print(input.order_id);");
    expect(text).toContain('@Step({ attempts: 3, undo: "cancelLabel" })\n  async print(orderId');
    expect(text).not.toContain("this.label(");
    const keys: string[] = [];
    walkOutline(workflowOf(text).outline, (node) => {
      if ("fullKey" in node) keys.push(node.fullKey);
    });
    expect(keys).toContain("shipping.print");
  });

  it("renames only the undo of a @Step, not an undo property of the data a step gives", () => {
    const data = SHIP_ORDER.replace(
      'return httpRequest({ method: "POST", url: "https://mail.example/send", body: { label } });',
      'return { undo: "label" };',
    ).replace(
      'return httpRequest({ method: "POST", url: "https://carrier.example/labels", body: { orderId } });',
      'return { undo: "notify" };',
    );
    const text = edited(data, { kind: "rename", at: at(data, "label"), name: "print" });
    expect(text).toContain('return { undo: "label" };');
    expect(text).toContain('@Step({ attempts: 3, undo: "cancelLabel" })\n  async print(orderId');
    // Nor does such a property keep a method that nothing calls any more.
    const removed = edited(data, { kind: "remove", at: at(data, "notify") });
    expect(removed).not.toContain("async notify(");
    expect(removed).toContain('return { undo: "notify" };');
  });

  it("renames the key of a sleep, a wait, a group and a step written in place", () => {
    let text = edited(SHIP_ORDER, {
      kind: "rename",
      at: at(SHIP_ORDER, "cool_down"),
      name: "pause",
    });
    expect(text).toContain('await sleep("1h", { key: "pause" });');
    text = edited(text, { kind: "rename", at: at(text, "delivered"), name: "arrived" });
    expect(text).toContain('waitFor(orderDeliveredEvent, { key: "arrived" });');
    text = edited(text, { kind: "rename", at: at(text, "shipping"), name: "delivery" });
    expect(text).toContain('await group("delivery", async () => {');
    text = edited(text, { kind: "rename", at: at(text, "report"), name: "summary" });
    expect(text).toContain('await step("summary", () => ({ done: true }));');
  });

  it("refuses a name the class has, a name that is not one, a key with quotes", () => {
    expect(
      refused(SHIP_ORDER, { kind: "rename", at: at(SHIP_ORDER, "label"), name: "notify" }),
    ).toBe("La classe a déjà une méthode notify.");
    expect(refused(SHIP_ORDER, { kind: "rename", at: at(SHIP_ORDER, "label"), name: "a b" })).toBe(
      "« a b » n'est pas un identifiant : des lettres, des chiffres, _ et $.",
    );
    expect(
      refused(SHIP_ORDER, { kind: "rename", at: at(SHIP_ORDER, "cool_down"), name: 'a"b' }),
    ).toBe("Une clé est un texte, sans guillemets ni barre oblique inverse.");
    expect(
      refused(SHIP_ORDER, { kind: "rename", at: at(SHIP_ORDER, "label"), name: "delete" }),
    ).toBe("« delete » est un mot réservé de TypeScript.");
    expect(
      refused(SHIP_ORDER, { kind: "rename", at: at(SHIP_ORDER, "label"), name: "constructor" }),
    ).toBe("La classe a déjà un membre constructor.");
  });

  it("refuses the name of a field of the class", () => {
    const text = SHIP_ORDER.replace(
      "  async run(input: Input) {\n",
      "  private readonly cache = new Map();\n\n  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}\n\n  async run(input: Input) {\n",
    );
    expect(refused(text, { kind: "rename", at: at(text, "notify"), name: "db" })).toBe(
      "La classe a déjà un membre db.",
    );
    expect(refused(text, { kind: "rename", at: at(text, "notify"), name: "cache" })).toBe(
      "La classe a déjà un membre cache.",
    );
  });

  it("refuses a key written in code, as a template", () => {
    const text = SHIP_ORDER.replace(
      '        await sleep("1h", { key: "cool_down" });\n',
      "        for (const day of input.days) {\n          await sleep(day, { key: `remind-${day}` });\n        }\n",
    );
    const loop = workflowOf(text)
      .outline.flatMap((node) => (node.kind === "group" ? node.body : []))
      .flatMap((node) => (node.kind === "try" ? node.try : []))
      .find((node) => node.kind === "for");
    const reminder = loop?.kind === "for" ? loop.body[0] : undefined;
    expect(reminder).toMatchObject({ kind: "sleep", asCode: { duration: "day" } });
    expect(refused(text, { kind: "rename", at: reminder!.at.from, name: "remind" })).toBe(
      "Cette clé n'est pas écrite telle quelle : changez-la dans le code.",
    );
  });

  it("refuses the key another part of the same block has, which would number it again", () => {
    const text = SHIP_ORDER.replace(
      '        await sleep("1h", { key: "cool_down" });\n',
      '        await sleep("1h", { key: "cool_down" });\n        await sleep("2h", { key: "rest" });\n',
    );
    expect(refused(text, { kind: "rename", at: at(text, "cool_down"), name: "rest" })).toBe(
      "Une autre partie de ce bloc s'appelle déjà rest.",
    );
    expect(refused(text, { kind: "rename", at: at(text, "rest"), name: "cool_down" })).toBe(
      "Une autre partie de ce bloc s'appelle déjà cool_down.",
    );
    expect(refused(text, { kind: "rename", at: at(text, "notify"), name: "rest" })).toBe(
      "Une autre partie de ce bloc s'appelle déjà rest.",
    );
    // Elsewhere, the name is free: a key is numbered in its own block only.
    expect(edited(text, { kind: "rename", at: at(text, "delivered"), name: "rest" })).toContain(
      '{ key: "rest" }',
    );
  });

  it("refuses a key with a dot or a number at its end, which would take another part's full key", () => {
    const reason =
      "Une clé ne contient pas de point et ne finit pas par un numéro (#2) : le moteur les ajoute lui-même.";
    const text = SHIP_ORDER.replace(
      '        await sleep("1h", { key: "cool_down" });\n',
      '        await sleep("1h", { key: "cool_down" });\n        await sleep("2h", { key: "cool_down" });\n',
    );
    // `shipping.cool_down#2` is the full key of the second sleep of the group.
    for (const name of ["shipping.cool_down#2", "shipping.cool_down", "cool_down#2", "#3"]) {
      expect(refused(text, { kind: "rename", at: at(text, "delivered"), name }), name).toBe(reason);
    }
    expect(refused(text, { kind: "rename", at: at(text, "shipping"), name: "a.b" })).toBe(reason);
    // A number inside a key, or a # not followed by digits only, is the person's own.
    expect(edited(text, { kind: "rename", at: at(text, "delivered"), name: "step#2b" })).toContain(
      '{ key: "step#2b" }',
    );
  });
});

describe("adding a part", () => {
  it("adds a step after a part: the call at its indentation, its method after the last step", () => {
    const text = edited(SHIP_ORDER, {
      kind: "insert",
      place: { after: at(SHIP_ORDER, "cool_down") },
      part: { kind: "step", name: "pack", does: "code" },
    });
    expect(text).toContain(
      '        await sleep("1h", { key: "cool_down" });\n        await this.pack();\n',
    );
    expect(text).toMatch(/\n {2}@Step\(\)\n {2}async pack\(\) \{\}\n\}\n$/);
    const keys: string[] = [];
    walkOutline(workflowOf(text).outline, (node) => {
      if ("fullKey" in node) keys.push(node.fullKey);
    });
    expect(keys).toContain("shipping.pack");
  });

  it("adds an HTTP step, importing httpRequest when the file does not", () => {
    const text = SHIP_ORDER.replace('import { httpRequest } from "@repo/workflow/runtime";\n', "");
    const result = edited(text, {
      kind: "insert",
      place: { first: "run" },
      part: {
        kind: "step",
        name: "ping",
        does: "http",
        method: "GET",
        url: "https://ping.example",
      },
    });
    expect(result).toContain(
      'import { emit, group, rollback, sleep, step, Step, waitFor, WorkflowError } from "@repo/workflow";\nimport { httpRequest } from "@repo/workflow/runtime";\n',
    );
    expect(result).toContain("  async run(input: Input) {\n    await this.ping();\n");
    expect(result).toContain(
      '  async ping() {\n    return httpRequest({ method: "GET", url: "https://ping.example" });\n  }\n',
    );
  });

  it("adds a wait, an emission and a failure, with what they import", () => {
    let text = edited(SHIP_ORDER, {
      kind: "insert",
      place: { after: at(SHIP_ORDER, "report") },
      part: {
        kind: "wait",
        key: "returned",
        event: { local: "orderReturnedEvent", from: "#src/orders/events/order-returned.event" },
        timeout: "30d",
      },
    });
    expect(text).toContain(
      'const returned = await waitFor(orderReturnedEvent, { key: "returned", timeout: "30d" });',
    );
    expect(text).toContain(
      'import { orderDeliveredEvent } from "#src/orders/events/order-delivered.event";\nimport { orderReturnedEvent } from "#src/orders/events/order-returned.event";\nimport { shippingFailedEvent }',
    );
    text = edited(text, {
      kind: "insert",
      place: { first: at(text, "if"), branch: "else" },
      part: { kind: "fail", status: 409, message: "Too late" },
    });
    expect(text).toContain(
      '      throw new WorkflowError(504, "Never delivered");\n    } else {\n      throw new WorkflowError(409, "Too late");\n    }\n',
    );
    text = edited(text, {
      kind: "insert",
      place: { first: at(text, "if") },
      part: {
        kind: "emit",
        event: { local: "orderLostEvent", from: "#src/orders/events/order-lost.event" },
      },
    });
    expect(text).toContain(
      '    if (delivered === null) {\n      await emit(orderLostEvent, {});\n      throw new WorkflowError(504, "Never delivered");\n',
    );
    expect(text).toContain(
      'import { orderDeliveredEvent } from "#src/orders/events/order-delivered.event";\nimport { orderLostEvent } from "#src/orders/events/order-lost.event";\n',
    );
  });

  it("adds an emission first in a loop and in a try, and a catch to a try that has none", () => {
    const text = SHIP_ORDER.replace(
      '    await step("report", () => ({ done: true }));\n',
      '    await step("report", () => ({ done: true }));\n    for (const item of input.items) {\n      await this.notify(item);\n    }\n    try {\n      await this.notify(2);\n    } finally {\n      await rollback();\n    }\n',
    );
    const loop = workflowOf(text).outline.find((node) => node.kind === "for");
    const tried = workflowOf(text).outline.findLast((node) => node.kind === "try");
    const event = { local: "itemSeenEvent", from: "#src/orders/events/item-seen.event" };
    let result = edited(text, {
      kind: "insert",
      place: { first: loop!.at.from },
      part: { kind: "emit", event },
    });
    expect(result).toContain(
      "    for (const item of input.items) {\n      await emit(itemSeenEvent, {});\n      await this.notify(item);\n",
    );
    result = edited(text, {
      kind: "insert",
      place: { first: tried!.at.from, branch: "try" },
      part: { kind: "emit", event },
    });
    expect(result).toContain(
      "    try {\n      await emit(itemSeenEvent, {});\n      await this.notify(2);\n",
    );
    result = edited(text, {
      kind: "insert",
      place: { first: tried!.at.from, branch: "catch" },
      part: { kind: "sleep", key: "settle", duration: "5s" },
    });
    expect(result).toContain(
      '      await this.notify(2);\n    } catch {\n      await sleep("5s", { key: "settle" });\n    } finally {\n',
    );
  });

  it("adds a part first in a loop that repeats while a condition holds, and removes the loop (J36)", () => {
    const text = SHIP_ORDER.replace(
      '    await step("report", () => ({ done: true }));\n',
      '    await step("report", () => ({ done: true }));\n    let left = 2;\n    while (left > 0) {\n      await this.notify(left);\n      left -= 1;\n    }\n    do {\n      await this.notify(0);\n    } while (left > 0);\n',
    );
    const [repeat, again] = workflowOf(text).outline.filter((node) => node.kind === "for");
    expect(repeat).toMatchObject({ while: "left > 0" });
    expect(again).toMatchObject({ while: "left > 0" });
    const event = { local: "itemSeenEvent", from: "#src/orders/events/item-seen.event" };
    let result = edited(text, {
      kind: "insert",
      place: { first: repeat!.at.from },
      part: { kind: "emit", event },
    });
    expect(result).toContain(
      "    while (left > 0) {\n      await emit(itemSeenEvent, {});\n      await this.notify(left);\n",
    );
    result = edited(text, {
      kind: "insert",
      place: { first: again!.at.from },
      part: { kind: "sleep", key: "settle", duration: "5s" },
    });
    expect(result).toContain(
      '    do {\n      await sleep("5s", { key: "settle" });\n      await this.notify(0);\n    } while (left > 0);\n',
    );
    // A loop is a part of its own: it goes whole.
    result = edited(text, { kind: "remove", at: again!.at.from });
    expect(result).not.toContain("do {");
    expect(result).toContain("    while (left > 0) {\n");
  });

  it("adds no pause and no wait to an HTTP workflow, which runs in the request", () => {
    const http = SHIP_ORDER.replace(
      'trigger: { type: "manual" }',
      'trigger: { type: "http" }, route: { method: "POST", path: "/ship" }',
    );
    expect(http).not.toBe(SHIP_ORDER);
    const sleep = { kind: "sleep", key: "settle", duration: "5s" } as const;
    const wait = {
      kind: "wait",
      key: "paid",
      event: { local: "orderDeliveredEvent", from: "#src/orders/events/order-delivered.event" },
    } as const;

    expect(refused(http, { kind: "insert", place: { first: "run" }, part: sleep })).toMatch(
      /^Un workflow HTTP s'exécute dans la requête : il ne fait pas de pause/,
    );
    expect(refused(http, { kind: "insert", place: { first: "run" }, part: wait })).toMatch(
      /^Un workflow HTTP s'exécute dans la requête : il n'attend pas d'événement/,
    );
    // Durable, it may.
    expect(refused(SHIP_ORDER, { kind: "insert", place: { first: "run" }, part: sleep })).toBe(
      undefined,
    );
  });

  it("adds a condition, a try and a loop that the plan shows as such, empty", () => {
    const parts = [
      { kind: "if", condition: "input.express" },
      { kind: "try" },
      { kind: "for", item: "line", over: "input.lines" },
    ] as const;
    for (const part of parts) {
      const first = edited(SHIP_ORDER, { kind: "insert", place: { first: "run" }, part });
      expect(workflowOf(first).outline[0]?.kind).toBe(part.kind);
      const after = edited(SHIP_ORDER, {
        kind: "insert",
        place: { after: at(SHIP_ORDER, "report") },
        part,
      });
      expect(workflowOf(after).outline.at(-1)?.kind).toBe(part.kind);
    }
  });

  it("adds a part at the end of run, before the return or the failure that ends it", () => {
    const sleep = { kind: "sleep", key: "settle", duration: "5s" } as const;
    expect(edited(SHIP_ORDER, { kind: "insert", place: { last: "run" }, part: sleep })).toContain(
      '    await step("report", () => ({ done: true }));\n    await sleep("5s", { key: "settle" });\n  }\n',
    );
    const answering = SHIP_ORDER.replace(
      '    await step("report", () => ({ done: true }));\n',
      '    await step("report", () => ({ done: true }));\n    // The answer.\n    return { ok: true };\n',
    );
    expect(edited(answering, { kind: "insert", place: { last: "run" }, part: sleep })).toContain(
      '    await step("report", () => ({ done: true }));\n    await sleep("5s", { key: "settle" });\n    // The answer.\n    return { ok: true };\n',
    );
    const failing = SHIP_ORDER.replace(
      '    await step("report", () => ({ done: true }));\n',
      '    throw new WorkflowError(500, "Not yet");\n',
    );
    expect(edited(failing, { kind: "insert", place: { last: "run" }, part: sleep })).toContain(
      '    await sleep("5s", { key: "settle" });\n    throw new WorkflowError(500, "Not yet");\n',
    );
    const empty = SHIP_ORDER.replace(
      /  async run\(input: Input\) \{\n[\s\S]*?\n  \}\n\n  @Step\(\{ attempts: 3/,
      "  async run(input: Input) {}\n\n  @Step({ attempts: 3",
    );
    expect(edited(empty, { kind: "insert", place: { last: "run" }, part: sleep })).toContain(
      '  async run(input: Input) {\n    await sleep("5s", { key: "settle" });\n  }\n',
    );
  });

  it("refuses a part after a return or a failure: it would never run", () => {
    const answering = SHIP_ORDER.replace(
      '    await step("report", () => ({ done: true }));\n',
      '    await step("report", () => ({ done: true }));\n    return { ok: true };\n',
    );
    const sleep = { kind: "sleep", key: "settle", duration: "5s" } as const;
    for (const [text, name] of [
      [answering, "return"],
      [SHIP_ORDER, "fail"],
    ] as const) {
      expect(refused(text, { kind: "insert", place: { after: at(text, name) }, part: sleep })).toBe(
        "Rien ne s'exécute après un return, un échec, un break ou un continue : ajoutez la partie avant.",
      );
    }
  });

  it("refuses a part after code that ends with a continue or a break: it would never run", () => {
    const sleep = { kind: "sleep", key: "settle", duration: "5s" } as const;
    for (const end of ["continue;", "break;"]) {
      const text = SHIP_ORDER.replace(
        '    await step("report", () => ({ done: true }));\n',
        `    await step("report", () => ({ done: true }));\n    for (const item of input.items) {\n      await sleep("1s", { key: "s" });\n      console.log(item);\n      ${end}\n    }\n`,
      );
      const loop = workflowOf(text).outline.find((node) => node.kind === "for");
      const code =
        loop?.kind === "for" ? loop.body.find((node) => node.kind === "code") : undefined;
      expect(code, end).toBeDefined();
      expect(
        refused(text, { kind: "insert", place: { after: code!.at.from }, part: sleep }),
        end,
      ).toBe(
        "Rien ne s'exécute après un return, un échec, un break ou un continue : ajoutez la partie avant.",
      );
    }
  });

  it("adds first in a block under the comment of its opening line, which stays there", () => {
    const sleep = { kind: "sleep", key: "settle", duration: "5s" } as const;
    const text = SHIP_ORDER.replace(
      "      try {\n",
      "      try { // only the carrier part can fail\n",
    );
    expect(
      edited(text, { kind: "insert", place: { first: at(text, "try") }, part: sleep }),
    ).toContain(
      '      try { // only the carrier part can fail\n        await sleep("5s", { key: "settle" });\n        // The label first',
    );
    // A block that holds only that comment.
    const lone = SHIP_ORDER.replace(
      '    await step("report", () => ({ done: true }));\n',
      '    await step("report", () => ({ done: true }));\n    for (const item of input.items) { // later\n    }\n',
    );
    const loop = workflowOf(lone).outline.find((node) => node.kind === "for");
    expect(
      edited(lone, { kind: "insert", place: { first: loop!.at.from }, part: sleep }),
    ).toContain(
      '    for (const item of input.items) { // later\n      await sleep("5s", { key: "settle" });\n    }\n',
    );
  });

  it("adds after a part on a line that closes its block, inside the block", () => {
    const text = SHIP_ORDER.replace(
      '    if (delivered === null) {\n      throw new WorkflowError(504, "Never delivered");\n    }\n',
      "    if (delivered === null) { await this.notify(delivered); }\n",
    );
    const condition = workflowOf(text).outline.find((node) => node.kind === "if");
    const inside = condition?.kind === "if" ? condition.whenTrue[0] : undefined;
    const result = edited(text, {
      kind: "insert",
      place: { after: inside!.at.from },
      part: { kind: "sleep", key: "settle", duration: "5s" },
    });
    expect(result).toContain(
      '    if (delivered === null) { await this.notify(delivered);\n    await sleep("5s", { key: "settle" }); }\n',
    );
    const read = workflowOf(result).outline.find((node) => node.kind === "if");
    expect(read?.kind === "if" && read.whenTrue.map((node) => node.kind)).toEqual([
      "step",
      "sleep",
    ]);
  });

  it("adds first in the run of the class, not in another function named run", () => {
    const text = SHIP_ORDER.replace(
      "  async run(input: Input) {\n",
      "  private readonly hooks = { run: () => {} };\n\n  async run(input: Input) {\n",
    );
    const result = edited(text, {
      kind: "insert",
      place: { first: "run" },
      part: { kind: "sleep", key: "settle", duration: "5s" },
    });
    expect(result).toContain("  private readonly hooks = { run: () => {} };\n");
    expect(result).toContain(
      '  async run(input: Input) {\n    await sleep("5s", { key: "settle" });\n    await group(',
    );
  });

  it("indents by what run is indented by, a comment of the file aside", () => {
    const path = "apps/api/src/ops/workflows/sync.workflow.ts";
    const text = `import { defineWorkflow, sleep, step } from "@repo/workflow";
import { z } from "zod";

/**
 * Its comment comes first.
 */
export const syncWorkflow = defineWorkflow({
  slug: "sync",
  trigger: { type: "manual" },
  input: z.object({ run: z.string() }),
  run: async (_ctx, input) => {
    await step("export", () => input);
  },
});
`;
    const result = editWorkflow(path, text, {
      kind: "insert",
      place: { first: "run" },
      part: { kind: "group", key: "pick" },
    });
    expect("changes" in result && applyChanges(text, result.changes)).toContain(
      '  run: async (_ctx, input) => {\n    await group("pick", async () => {});\n    await step("export"',
    );
  });

  it("adds a part first in a group, a try, its catch or its finally", () => {
    let text = edited(SHIP_ORDER, {
      kind: "insert",
      place: { first: at(SHIP_ORDER, "try"), branch: "finally" },
      part: { kind: "sleep", key: "settle", duration: "5s" },
    });
    expect(text).toContain(
      '      } catch {\n        await rollback();\n        await emit(shippingFailedEvent, { order_id: input.order_id });\n      } finally {\n        await sleep("5s", { key: "settle" });\n      }\n',
    );
    text = edited(text, {
      kind: "insert",
      place: { first: at(text, "shipping") },
      part: { kind: "group", key: "pick" },
    });
    expect(text).toContain(
      '    await group("shipping", async () => {\n      await group("pick", async () => {});\n      try {',
    );
    // And first in that empty group: its block opens.
    text = edited(text, {
      kind: "insert",
      place: { first: at(text, "pick") },
      part: { kind: "step", name: "pick", does: "code" },
    });
    expect(text).toContain(
      '      await group("pick", async () => {\n        await this.pick();\n      });\n',
    );
  });

  it("refuses a name the class or run already has, and what is not a name", () => {
    expect(
      refused(SHIP_ORDER, {
        kind: "insert",
        place: { first: "run" },
        part: { kind: "step", name: "notify", does: "code" },
      }),
    ).toBe("La classe a déjà une méthode notify.");
    expect(
      refused(SHIP_ORDER, {
        kind: "insert",
        place: { first: "run" },
        part: { kind: "for", item: "delivered", over: "input.items" },
      }),
    ).toBe("run a déjà une variable delivered.");
    expect(
      refused(SHIP_ORDER, {
        kind: "insert",
        place: { first: "run" },
        part: { kind: "step", name: "send mail", does: "code" },
      }),
    ).toBe("« send mail » n'est pas un identifiant : des lettres, des chiffres, _ et $.");
  });

  it("adds to a workflow of defineWorkflow, but never a step written as a method", () => {
    const path = "apps/api/src/ops/workflows/sync.workflow.ts";
    const text = `import { defineWorkflow, step } from "@repo/workflow";

export const syncWorkflow = defineWorkflow({
  slug: "sync",
  trigger: { type: "manual" },
  async run(_ctx, input) {
    await step("export", () => input);
  },
});
`;
    const exported = readFile(path, text).elements[0] as IndexedWorkflow;
    const after = exported.outline[0]!.at.from;
    const result = editWorkflow(path, text, {
      kind: "insert",
      place: { after },
      part: { kind: "sleep", key: "pause", duration: "1m" },
    });
    expect("changes" in result && applyChanges(text, result.changes)).toBe(
      text
        .replace("import { defineWorkflow, step }", "import { defineWorkflow, sleep, step }")
        .replace(
          '    await step("export", () => input);\n',
          '    await step("export", () => input);\n    await sleep("1m", { key: "pause" });\n',
        ),
    );
    expect(
      editWorkflow(path, text, {
        kind: "insert",
        place: { first: "run" },
        part: { kind: "step", name: "pack", does: "code" },
      }),
    ).toEqual({
      refused: "Une étape en méthode s'ajoute à un workflow écrit en classe, pas à defineWorkflow.",
    });
  });

  it("refuses a branch the part does not have", () => {
    const sleep: NewPart = { kind: "sleep", key: "settle", duration: "5s" };
    const cases: [string, PartPlace & { first: number }][] = [
      ["catch", { first: at(SHIP_ORDER, "if"), branch: "catch" }],
      ["else", { first: at(SHIP_ORDER, "try"), branch: "else" }],
      ["then", { first: at(SHIP_ORDER, "shipping"), branch: "then" }],
    ];
    for (const [branch, place] of cases) {
      expect(refused(SHIP_ORDER, { kind: "insert", place, part: sleep })).toBe(
        `Cette partie n'a pas de branche ${branch}.`,
      );
    }
  });

  it("refuses a part whose text changed since it was read", () => {
    expect(refused(SHIP_ORDER, { kind: "remove", at: 3 })).toBe(
      "Cette partie n'est plus dans le code : il a changé depuis.",
    );
  });
});

describe("what a new part may be called and hold", () => {
  const add = (text: string, part: NewPart, place: PartPlace = { first: "run" }) =>
    refused(text, { kind: "insert", place, part });
  const event = { local: "orderReturnedEvent", from: "#src/orders/events/order-returned.event" };

  it("refuses a reserved word as a variable or a method", () => {
    expect(add(SHIP_ORDER, { kind: "wait", key: "class", event })).toBe(
      "« class » est un mot réservé de TypeScript.",
    );
    expect(add(SHIP_ORDER, { kind: "for", item: "new", over: "input.items" })).toBe(
      "« new » est un mot réservé de TypeScript.",
    );
    expect(add(SHIP_ORDER, { kind: "wait", key: "arguments", event })).toBe(
      "« arguments » est un mot réservé de TypeScript.",
    );
    expect(add(SHIP_ORDER, { kind: "step", name: "constructor", does: "code" })).toBe(
      "La classe a déjà un membre constructor.",
    );
  });

  it("refuses a variable named as what the file imports or declares", () => {
    expect(add(SHIP_ORDER, { kind: "wait", key: "sleep", event })).toBe(
      "sleep est déjà un nom du fichier.",
    );
    expect(add(SHIP_ORDER, { kind: "wait", key: "orderDeliveredEvent", event })).toBe(
      "orderDeliveredEvent est déjà un nom du fichier.",
    );
    expect(add(SHIP_ORDER, { kind: "wait", key: "orderReturnedEvent", event })).toBe(
      "orderReturnedEvent est déjà un nom du fichier.",
    );
    expect(add(SHIP_ORDER, { kind: "for", item: "ShipOrderWorkflow", over: "input.items" })).toBe(
      "ShipOrderWorkflow est déjà un nom du fichier.",
    );
    // An enum is a value of the file too: run would read the variable in its place.
    for (const declared of ["enum", "export enum", "const enum"]) {
      const text = SHIP_ORDER.replace(
        "\n@Workflow",
        `\n${declared} Carrier {\n  Ups = "ups",\n}\n\n@Workflow`,
      );
      expect(add(text, { kind: "wait", key: "Carrier", event }), declared).toBe(
        "Carrier est déjà un nom du fichier.",
      );
      expect(add(text, { kind: "for", item: "Carrier", over: "input.items" }), declared).toBe(
        "Carrier est déjà un nom du fichier.",
      );
    }
  });

  it("refuses each name « Référence » gives as the file's: the two read its top alike", () => {
    const top = [
      'import Carrier from "#src/carrier";',
      'import * as carriers from "#src/carriers";',
      'import { type Label, labelOf } from "#src/labels";',
      'import type { Box } from "#src/boxes";',
      "",
      "const { width, size: [height] } = dimensions();",
      "let depth = 1, weight;",
      "export function pack() {}",
      "export default class Parcel {}",
      "enum Zone { North }",
      "export const enum Speed { Fast }",
      "type Route = string;",
      "interface Stop {}",
    ].join("\n");
    const text = SHIP_ORDER.replace("\n@Workflow", `\n${top}\n\n@Workflow`);
    const offered = namesAt(text, text.indexOf("await group"))
      .filter(({ origin }) => origin === "module")
      .map(({ name }) => name);
    expect(offered).toEqual(
      expect.arrayContaining(["Carrier", "carriers", "labelOf", "width", "height", "depth"]),
    );
    expect(offered).toEqual(
      expect.arrayContaining(["weight", "pack", "Parcel", "Zone", "Speed", "ShipOrderWorkflow"]),
    );
    for (const type of ["Label", "Box", "size", "Route", "Stop"]) {
      expect(offered).not.toContain(type);
    }
    for (const name of offered) {
      expect(add(text, { kind: "wait", key: name, event }), name).toBe(
        `${name} est déjà un nom du fichier.`,
      );
    }
  });

  it("takes a name only a method of a constant of the file has: the file declares the constant", () => {
    const text = SHIP_ORDER.replace(
      "\n@Workflow",
      "\nconst helpers = { line(item: string) { const each = item; return each; } };\n\n@Workflow",
    );
    for (const item of ["item", "each"]) {
      expect(
        edited(text, {
          kind: "insert",
          place: { first: "run" },
          part: { kind: "for", item, over: "input.items" },
        }),
        item,
      ).toContain(`    for (const ${item} of input.items) {\n    }\n`);
    }
    expect(add(text, { kind: "for", item: "helpers", over: "input.items" })).toBe(
      "helpers est déjà un nom du fichier.",
    );
  });

  it("refuses a step named as a field the class injects", () => {
    const text = SHIP_ORDER.replace(
      "  async run(input: Input) {\n",
      "  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}\n\n  async run(input: Input) {\n",
    );
    expect(add(text, { kind: "step", name: "db", does: "code" })).toBe(
      "La classe a déjà un membre db.",
    );
  });

  it("takes a name another block of run has: only the names it would see count", () => {
    const text = SHIP_ORDER.replace(
      '    await step("report", () => ({ done: true }));\n',
      '    await step("report", () => ({ done: true }));\n    for (const item of input.a) {\n      await this.notify(item);\n    }\n',
    );
    const loop = workflowOf(text).outline.find((node) => node.kind === "for");
    const second = edited(text, {
      kind: "insert",
      place: { after: loop!.at.from },
      part: { kind: "for", item: "item", over: "input.b" },
    });
    expect(second).toContain("    for (const item of input.b) {\n    }\n");
    // `label` is a variable of the try, which run's own block does not see.
    expect(
      edited(SHIP_ORDER, {
        kind: "insert",
        place: { first: "run" },
        part: { kind: "wait", key: "label", event },
      }),
    ).toContain('    const label = await waitFor(orderReturnedEvent, { key: "label" });\n');
    // In the try, it would be declared twice.
    expect(
      add(
        SHIP_ORDER,
        { kind: "wait", key: "label", event },
        { after: at(SHIP_ORDER, "cool_down") },
      ),
    ).toBe("run a déjà une variable label.");
  });

  it("takes a name only a function in run binds: a method's parameter, a callback's in a loop's list", () => {
    const text = SHIP_ORDER.replace(
      '    await step("report", () => ({ done: true }));\n',
      [
        '    await step("report", () => ({ done: true }));',
        "    const fmt = { line(item: string) { const each = item; return each; } };",
        "    for (const order of input.orders.filter((line) => line.paid)) {",
        '      await sleep("1h", { key: "pause" });',
        "    }",
        "",
      ].join("\n"),
    );
    const inLoop = { after: at(text, "pause") };
    for (const item of ["line", "item", "each"]) {
      expect(
        edited(text, {
          kind: "insert",
          place: inLoop,
          part: { kind: "for", item, over: "order.lines" },
        }),
        item,
      ).toContain(`for (const ${item} of order.lines) {`);
    }
    // What run's block, the loop and run itself bind is seen there.
    for (const item of ["fmt", "order", "input", "delivered"]) {
      expect(add(text, { kind: "for", item, over: "order.lines" }, inLoop), item).toBe(
        `run a déjà une variable ${item}.`,
      );
    }
    // A plain loop declares as a statement does: each name, not the parameter of its value.
    const counted = SHIP_ORDER.replace(
      '    await step("report", () => ({ done: true }));\n',
      [
        '    await step("report", () => ({ done: true }));',
        "    const { a, b: [c] } = input;",
        "    for (let i = 0, j = (k: number) => k; i < 2; i++) {",
        '      await sleep("1h", { key: "pause" });',
        "    }",
        "",
      ].join("\n"),
    );
    const inCounted = { after: at(counted, "pause") };
    for (const item of ["a", "c", "i", "j"]) {
      expect(add(counted, { kind: "for", item, over: "input.lines" }, inCounted), item).toBe(
        `run a déjà une variable ${item}.`,
      );
    }
    for (const item of ["b", "k"]) {
      expect(add(counted, { kind: "for", item, over: "input.lines" }, inCounted), item).toBe(
        undefined,
      );
    }
    // A catch binds its error, destructured too.
    const caught = SHIP_ORDER.replace("      } catch {\n", "      } catch ({ message }) {\n");
    expect(
      add(
        caught,
        { kind: "wait", key: "message", event },
        { first: at(caught, "try"), branch: "catch" },
      ),
    ).toBe("run a déjà une variable message.");
  });

  it("refuses the key or the step another part of its block has, first in it or after a part", () => {
    const taken = (name: string) => `Une autre partie de ce bloc s'appelle déjà ${name}.`;
    // The try opens no block of keys: its parts are those of the group shipping.
    const inTheTry = [{ first: at(SHIP_ORDER, "try") }, { after: at(SHIP_ORDER, "label") }];
    const inRun = [{ first: "run" }, { after: at(SHIP_ORDER, "delivered") }] as const;
    for (const place of inTheTry) {
      expect(add(SHIP_ORDER, { kind: "sleep", key: "cool_down", duration: "5s" }, place)).toBe(
        taken("cool_down"),
      );
      expect(add(SHIP_ORDER, { kind: "wait", key: "cool_down", event }, place)).toBe(
        taken("cool_down"),
      );
      expect(add(SHIP_ORDER, { kind: "group", key: "label" }, place)).toBe(taken("label"));
    }
    for (const place of inRun) {
      expect(add(SHIP_ORDER, { kind: "group", key: "shipping" }, place)).toBe(taken("shipping"));
      expect(add(SHIP_ORDER, { kind: "step", name: "report", does: "code" }, place)).toBe(
        taken("report"),
      );
      expect(add(SHIP_ORDER, { kind: "wait", key: "report", event }, place)).toBe(taken("report"));
      expect(add(SHIP_ORDER, { kind: "sleep", key: "delivered", duration: "5s" }, place)).toBe(
        taken("delivered"),
      );
    }
    // First in the group, among its parts; after it, back in run.
    expect(
      add(
        SHIP_ORDER,
        { kind: "sleep", key: "cool_down", duration: "5s" },
        {
          first: at(SHIP_ORDER, "shipping"),
        },
      ),
    ).toBe(taken("cool_down"));
    expect(
      add(
        SHIP_ORDER,
        { kind: "sleep", key: "report", duration: "5s" },
        {
          after: at(SHIP_ORDER, "shipping"),
        },
      ),
    ).toBe(taken("report"));
    // In another block, the key is free: the full keys differ.
    const free = edited(SHIP_ORDER, {
      kind: "insert",
      place: { first: "run" },
      part: { kind: "sleep", key: "cool_down", duration: "5s" },
    });
    const keys: string[] = [];
    walkOutline(workflowOf(free).outline, (node) => {
      if ("fullKey" in node) keys.push(node.fullKey);
    });
    expect(keys).toEqual(expect.arrayContaining(["cool_down", "shipping.cool_down"]));
    expect(keys.filter((key) => key.includes("#"))).toEqual([]);
    expect(
      edited(SHIP_ORDER, {
        kind: "insert",
        place: { first: at(SHIP_ORDER, "shipping") },
        part: { kind: "group", key: "shipping" },
      }),
    ).toContain(
      'await group("shipping", async () => {\n      await group("shipping", async () => {});',
    );
  });

  it("refuses a key with a dot or a number at its end for a new part", () => {
    const reason =
      "Une clé ne contient pas de point et ne finit pas par un numéro (#2) : le moteur les ajoute lui-même.";
    expect(add(SHIP_ORDER, { kind: "sleep", key: "shipping.cool_down", duration: "5s" })).toBe(
      reason,
    );
    expect(add(SHIP_ORDER, { kind: "group", key: "shipping#2" })).toBe(reason);
  });

  it("refuses a condition or a list that is not one expression, naming the field", () => {
    for (const condition of ["input.a // later", "input.items >", "a) || (b", ""]) {
      expect(add(SHIP_ORDER, { kind: "if", condition }), condition).toBe(
        "La condition ne se lit pas comme une expression.",
      );
    }
    for (const over of ["input.items)", "input.items) { evil(); } for (const y of ["]) {
      expect(add(SHIP_ORDER, { kind: "for", item: "item", over }), over).toBe(
        "La liste ne se lit pas comme une expression.",
      );
    }
  });

  it("refuses a failure whose status is not one, and an empty key", () => {
    for (const status of [Number.NaN, 0, 600]) {
      expect(add(SHIP_ORDER, { kind: "fail", status, message: "x" })).toBe(
        "Le code d'un échec est un statut HTTP, de 100 à 599.",
      );
    }
    expect(add(SHIP_ORDER, { kind: "sleep", key: " ", duration: "5s" })).toBe(
      "Une clé est un texte, sans guillemets ni barre oblique inverse.",
    );
    expect(add(SHIP_ORDER, { kind: "group", key: 'a"b' })).toBe(
      "Une clé est un texte, sans guillemets ni barre oblique inverse.",
    );
    expect(add(SHIP_ORDER, { kind: "sleep", key: "settle", duration: "1w" })).toBe(
      "Une durée s'écrit 500ms, 5s, 10m, 2h ou 7d.",
    );
  });

  it("uses an event the file already imports, from wherever it imports it", () => {
    const relative = SHIP_ORDER.replace(
      '"#src/orders/events/order-delivered.event"',
      '"../events/order-delivered.event"',
    );
    const text = edited(relative, {
      kind: "insert",
      place: { after: at(relative, "report") },
      part: {
        kind: "wait",
        key: "again",
        event: { local: "orderDeliveredEvent", from: "#src/orders/events/order-delivered.event" },
      },
    });
    expect(text.match(/import \{ orderDeliveredEvent \}/g)).toHaveLength(1);
  });

  it("imports as a value an event imported as a type, or refuses", () => {
    const delivered = {
      local: "orderDeliveredEvent",
      from: "#src/orders/events/order-delivered.event",
    };
    const inline = SHIP_ORDER.replace(
      "import { orderDeliveredEvent }",
      "import { type orderDeliveredEvent }",
    );
    expect(
      edited(inline, {
        kind: "insert",
        place: { after: at(inline, "report") },
        part: { kind: "emit", event: delivered },
      }),
    ).toContain('import { orderDeliveredEvent } from "#src/orders/events/order-delivered.event";');
    const typeOnly = SHIP_ORDER.replace(
      "import { orderDeliveredEvent }",
      "import type { orderDeliveredEvent }",
    );
    expect(add(typeOnly, { kind: "emit", event: delivered })).toBe(
      "Ce fichier importe déjà orderDeliveredEvent comme type.",
    );
  });

  it("refuses an engine name the file takes from elsewhere", () => {
    const path = "apps/api/src/ops/workflows/sync.workflow.ts";
    const text = [
      'import { defineWorkflow, step } from "@repo/workflow";',
      "",
      'import { sleep } from "#src/helpers/sleep";',
      "",
      "export const syncWorkflow = defineWorkflow({",
      '  slug: "sync",',
      '  trigger: { type: "manual" },',
      "  async run(_ctx, input) {",
      '    await step("export", () => sleep(1));',
      "  },",
      "});",
      "",
    ].join("\n");
    expect(
      editWorkflow(path, text, {
        kind: "insert",
        place: { first: "run" },
        part: { kind: "sleep", key: "pause", duration: "1m" },
      }),
    ).toEqual({ refused: "Ce fichier a déjà un nom sleep, importé d'ailleurs." });
  });

  it("adds to an import whose names have a comment, without breaking it", () => {
    const text = SHIP_ORDER.replace(
      'import { emit, group, rollback, sleep, step, Step, waitFor, WorkflowError } from "@repo/workflow";',
      'import {\n  emit,\n  rollback,\n  sleep, // pauses\n  step,\n  Step,\n  waitFor,\n  WorkflowError,\n} from "@repo/workflow";\nimport { group } from "@repo/workflow";',
    );
    const stepAdded = edited(text, {
      kind: "insert",
      place: { first: "run" },
      part: { kind: "step", name: "pack", does: "code" },
    });
    expect(stepAdded.match(/\bStep,/g)).toHaveLength(1);
    const withoutGroup = text.replace('\nimport { group } from "@repo/workflow";', "");
    const grouped = edited(withoutGroup, {
      kind: "insert",
      place: { after: at(withoutGroup, "report") },
      part: { kind: "group", key: "pick" },
    });
    expect(grouped).toContain("  sleep, // pauses\n");
    expect(grouped).toContain('import { group } from "@repo/workflow";');
  });
});

describe("the name a new part is given", () => {
  const event = { local: "orderReturnedEvent", from: "#src/orders/events/order-returned.event" };
  const named = (part: NewPart, place: PartPlace = { first: "run" }, text = SHIP_ORDER) =>
    freeNamed(PATH, text, place, part);

  it("keeps a name that is free where the part goes", () => {
    const part: NewPart = {
      kind: "step",
      name: "callHttp",
      does: "http",
      method: "POST",
      url: "https://",
    };
    expect(named(part)).toBe(part);
  });

  it("numbers from 2 a name the class, run or the file already has", () => {
    expect(named({ kind: "step", name: "label", does: "code" })).toEqual({
      kind: "step",
      name: "label2",
      does: "code",
    });
    const withLabel2 = edited(SHIP_ORDER, {
      kind: "insert",
      place: { first: "run" },
      part: { kind: "step", name: "label2", does: "code" },
    });
    expect(
      named({ kind: "step", name: "label", does: "code" }, { first: "run" }, withLabel2),
    ).toMatchObject({ name: "label3" });
    // A variable of run, and a name the file imports.
    expect(named({ kind: "wait", key: "delivered", event })).toMatchObject({ key: "delivered2" });
    expect(named({ kind: "wait", key: "sleep", event })).toMatchObject({ key: "sleep2" });
  });

  it("numbers a key only in its own block of keys", () => {
    const sleep: NewPart = { kind: "sleep", key: "cool_down", duration: "1h" };
    expect(named(sleep, { after: at(SHIP_ORDER, "cool_down") })).toMatchObject({
      key: "cool_down2",
    });
    // In run, out of the group shipping: its key is run's own, and free there.
    expect(named(sleep)).toBe(sleep);
  });

  it("numbers the item of a loop inside a loop of that item, not beside it", () => {
    const loop: NewPart = { kind: "for", item: "item", over: "input.items" };
    const text = edited(SHIP_ORDER, { kind: "insert", place: { first: "run" }, part: loop });
    expect(named(loop, { first: at(text, "for") }, text)).toMatchObject({ item: "item2" });
    expect(named(loop, { first: "run" }, text)).toBe(loop);
  });

  it("gives back as it is a part with no name, or one refused for its place", () => {
    const fail: NewPart = { kind: "fail", status: 500, message: "" };
    expect(named(fail)).toBe(fail);
    const label: NewPart = { kind: "step", name: "label", does: "code" };
    // Nothing runs after a failure: no name would do.
    expect(named(label, { after: at(SHIP_ORDER, "fail") })).toBe(label);
  });
});

describe("the code of a block of code", () => {
  const COUNT = `import { step } from "@repo/workflow";

@Workflow({ slug: "count", trigger: { type: "manual" } })
export class CountWorkflow {
  async run(input: Input) {
    const items = input.items.filter((item) => item.quantity > 0);
    let total = 0;
    for (const item of items) {
      total += item.quantity;
    }
    const note = \`\${total} items:
  counted\`;
    await step("report", () => ({ total, note }));
  }
}
`;
  const BLOCK = `const items = input.items.filter((item) => item.quantity > 0);
    let total = 0;
    for (const item of items) {
      total += item.quantity;
    }
    const note = \`\${total} items:
  counted\`;`;

  it("shows the code of a block without the indentation of its block, a template's lines as they are", () => {
    const code = workflowOf(COUNT).outline[0]!;
    expect(code.kind).toBe("code");
    expect(blockCode(COUNT, code.at))
      .toBe(`const items = input.items.filter((item) => item.quantity > 0);
let total = 0;
for (const item of items) {
  total += item.quantity;
}
const note = \`\${total} items:
  counted\`;`);
  });

  it("writes the code typed for a block in its place, at the indentation of its block", () => {
    const typed =
      "const items = input.items;\nlet total = 0;\nfor (const item of items) {\n  total += 1;\n}";
    expect(edited(COUNT, { kind: "code", at: at(COUNT, "code"), code: typed })).toBe(
      COUNT.replace(
        BLOCK,
        "const items = input.items;\n    let total = 0;\n    for (const item of items) {\n      total += 1;\n    }",
      ),
    );
  });

  it("gives back the same file for the code it shows, and keeps the spaces of a template", () => {
    const at0 = at(COUNT, "code");
    const shown = blockCode(COUNT, workflowOf(COUNT).outline[0]!.at);
    expect(edited(COUNT, { kind: "code", at: at0, code: shown })).toBe(COUNT);
  });

  it("takes off the blank lines around the code and the indentation all its lines share", () => {
    const typed = "\n\n    let total = 0;\n      total += 1;\n\n    total += 2;\n\n";
    expect(edited(COUNT, { kind: "code", at: at(COUNT, "code"), code: typed })).toBe(
      COUNT.replace(BLOCK, "let total = 0;\n      total += 1;\n\n    total += 2;"),
    );
  });

  it("refuses empty code, code that does not read or closes its block, and a part that is no block of code", () => {
    const at0 = at(COUNT, "code");
    expect(refused(COUNT, { kind: "code", at: at0, code: " \n " })).toBe(
      "Un bloc de code ne peut pas être vide : supprimez-le.",
    );
    expect(refused(COUNT, { kind: "code", at: at0, code: "let total = ;" })).toBe(
      "Ce code ne se lit pas : corrigez-le, ou écrivez-le dans la vue Code.",
    );
    // It reads, but it would end run and start a function of its own.
    expect(
      refused(COUNT, { kind: "code", at: at0, code: "let total = 0;\n}\nfunction more() {" }),
    ).toBe("Ce code sort de son bloc (une accolade le ferme) : écrivez-le dans la vue Code.");
    expect(refused(COUNT, { kind: "code", at: at(COUNT, "report"), code: "let total = 0;" })).toBe(
      "Cette partie n'est pas un bloc de code.",
    );
  });
});

describe("the guard on what the writer writes", () => {
  it("refuses changes that would leave the file with more errors than it had", () => {
    const text = "const a = 1;\n";
    expect(guarded(text, [{ from: 10, to: 11, insert: "(" }])).toEqual({
      refused: "Cette modification casserait le code : faites-la dans la vue Code.",
    });
    expect(guarded(text, [{ from: 10, to: 11, insert: "2" }])).toEqual({
      changes: [{ from: 10, to: 11, insert: "2" }],
    });
    expect(
      guarded(text, [
        { from: 0, to: 5, insert: "let" },
        { from: 4, to: 6, insert: "b" },
      ]),
    ).toEqual({ refused: "Cette modification casserait le code : faites-la dans la vue Code." });
  });
});

describe("a call to a function's step the writer adds (V3-ajouter-etape)", () => {
  const invoices = { local: "Invoices", from: "#src/billing/functions/invoices.function" };
  const call = (field = "invoices", method = "send"): NewPart => ({
    kind: "call",
    function: invoices,
    field,
    method,
  });
  const IMPORT = 'import { Invoices } from "#src/billing/functions/invoices.function";\n';

  it("calls the step, the function injected by a constructor added before run and imported as a value", () => {
    const text = edited(SHIP_ORDER, {
      kind: "insert",
      place: { after: at(SHIP_ORDER, "cool_down") },
      part: call(),
    });
    expect(text).toContain(
      '        await sleep("1h", { key: "cool_down" });\n        await this.invoices.send();\n',
    );
    expect(text).toContain(
      "export class ShipOrderWorkflow {\n  constructor(private readonly invoices: Invoices) {}\n\n  async run(input: Input) {\n",
    );
    // Nest reads the class of the parameter when the code runs: not an `import type`.
    expect(text).toContain(
      `\n${IMPORT}import { orderDeliveredEvent } from "#src/orders/events/order-delivered.event";\n`,
    );
    let read: OutlineNode | undefined;
    walkOutline(workflowOf(text).outline, (node) => {
      if (node.kind === "step" && node.calls) read = node;
    });
    expect(read).toMatchObject({
      kind: "step",
      does: "function",
      fullKey: "shipping.invoices.send",
      calls: { field: "invoices", method: "send", reference: invoices },
    });
  });

  it("calls through the field the class already holds the function in, and adds a parameter to its own constructor", () => {
    const holding = SHIP_ORDER.replace(
      "import { orderDeliveredEvent }",
      `${IMPORT}import { orderDeliveredEvent }`,
    ).replace(
      "  async run(input: Input) {",
      "  constructor(private readonly billing: Invoices) {}\n\n  async run(input: Input) {",
    );
    const through = edited(holding, { kind: "insert", place: { first: "run" }, part: call() });
    expect(through).toContain("  async run(input: Input) {\n    await this.billing.send();\n");
    expect(through).toContain("  constructor(private readonly billing: Invoices) {}\n");
    expect(through.split(IMPORT)).toHaveLength(2);

    const other = SHIP_ORDER.replace(
      "  async run(input: Input) {",
      "  constructor(private readonly mailer: Mailer) {}\n\n  async run(input: Input) {",
    );
    expect(edited(other, { kind: "insert", place: { first: "run" }, part: call() })).toContain(
      "  constructor(private readonly mailer: Mailer, private readonly invoices: Invoices) {}\n",
    );
  });

  it("numbers a field whose name the class has for something else, and refuses a step that is no name and a workflow of defineWorkflow", () => {
    expect(
      refused(SHIP_ORDER, { kind: "insert", place: { first: "run" }, part: call("notify") }),
    ).toBe("La classe a déjà une méthode notify.");
    expect(freeNamed(PATH, SHIP_ORDER, { first: "run" }, call("notify"))).toMatchObject({
      field: "notify2",
    });
    expect(
      refused(SHIP_ORDER, {
        kind: "insert",
        place: { first: "run" },
        part: call("invoices", "send-it"),
      }),
    ).toBe("« Invoices.send-it » n'est pas une étape de fonction.");
    const path = "apps/api/src/ops/workflows/sync.workflow.ts";
    const sync = `import { defineWorkflow, step } from "@repo/workflow";

export const syncWorkflow = defineWorkflow({
  slug: "sync",
  trigger: { type: "manual" },
  async run(_ctx, input) {
    await step("export", () => input);
  },
});
`;
    expect(
      editWorkflow(path, sync, { kind: "insert", place: { first: "run" }, part: call() }),
    ).toEqual({
      refused:
        "Une fonction s'appelle depuis un workflow écrit en classe, pas depuis defineWorkflow.",
    });
  });
});
