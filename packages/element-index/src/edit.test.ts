import { describe, expect, it } from "vitest";

import { applyChanges, type Edit, editWorkflow } from "./edit";
import { readFile } from "./read-file";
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

  it("refuses the settings of a function's step, and what is not a number of attempts", () => {
    expect(
      refused(SHIP_ORDER, { kind: "attempts", at: at(SHIP_ORDER, "label"), attempts: 0 }),
    ).toBe("Le nombre d'essais est un entier, au moins 1.");
    expect(
      refused(SHIP_ORDER, { kind: "backoff", at: at(SHIP_ORDER, "label"), backoff: "soon" }),
    ).toBe("Un délai s'écrit 500ms, 5s, 10m, 2h ou 7d.");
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

  it("refuses a part whose text changed since it was read", () => {
    expect(refused(SHIP_ORDER, { kind: "remove", at: 3 })).toBe(
      "Cette partie n'est plus dans le code : il a changé depuis.",
    );
  });
});
