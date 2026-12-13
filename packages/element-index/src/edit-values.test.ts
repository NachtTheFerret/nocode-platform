import { describe, expect, it } from "vitest";

import type { FieldsIn, ValueInput } from "./edit";
import { applyChanges, type Edit, editWorkflow, readFile } from "./index";
import { demoFiles } from "./test-corpus";
import type { IndexedWorkflow, OutlineNode } from "./types";
import { walkOutline } from "./workflow";

// What the writer makes of a value given in the drawer (V3-valeur): the condition of an if, the
// fields of an emission, of a wait's match and of an HTTP request, its method and its address.

const PATH = "apps/api/src/orders/workflows/fulfill-order.workflow.ts";
const FULFILL = demoFiles().find((file) => file.path === PATH)?.text ?? "";

const nodes = (text: string) => {
  const all: OutlineNode[] = [];
  const walk = (list: OutlineNode[]) => {
    for (const node of list) {
      all.push(node);
      if ("body" in node) walk(node.body);
      if (node.kind === "try") [node.try, node.catch, node.finally].forEach(walk);
      if (node.kind === "if") [node.whenTrue, node.whenFalse].forEach(walk);
      if (node.kind === "step") walk(node.undo);
    }
  };
  walk((readFile(PATH, text).elements[0] as IndexedWorkflow).outline);
  return all;
};

const partOf = (text: string, match: (node: OutlineNode) => boolean) => {
  const found = nodes(text).find(match);
  if (!found) throw new Error("no such part");
  return found;
};
const atOf = (text: string, match: (node: OutlineNode) => boolean) => partOf(text, match).at.from;

/** The text once the edit is made, or why it was refused. */
const apply = (edit: Edit, text = FULFILL) => {
  const result = editWorkflow(PATH, text, edit);
  return "refused" in result ? { refused: result.refused } : applyChanges(text, result.changes);
};

const firstIf = (node: OutlineNode) => node.kind === "if";
const emitted = (node: OutlineNode) => node.kind === "emit";
const waited = (node: OutlineNode) => node.kind === "wait";
const reserve = (node: OutlineNode) => node.kind === "step" && node.key === "reserveSlot";

describe("the values the writer writes", () => {
  it("writes the condition of an if as a reference, a fixed value or an expression", () => {
    const at = atOf(FULFILL, firstIf);
    const expression = apply({
      kind: "condition",
      at,
      value: { expression: "slot.status >= 400" },
    });
    expect(expression).toContain("if (slot.status >= 400) {");
    expect(partOf(expression as string, firstIf)).toMatchObject({
      test: { kind: "expression", code: "slot.status >= 400" },
    });
    expect(apply({ kind: "condition", at, value: { reference: "slot.ok" } })).toContain(
      "if (slot.ok) {",
    );
    expect(apply({ kind: "condition", at, value: { fixed: true } })).toContain("if (true) {");
  });

  it("refuses a reference to a name the code does not have there, and code that is no expression", () => {
    const at = atOf(FULFILL, firstIf);
    // `label` is declared after the loop.
    expect(apply({ kind: "condition", at, value: { reference: "label.ok" } })).toEqual({
      refused: "La condition : label n'est pas un nom connu à cet endroit.",
    });
    expect(apply({ kind: "condition", at, value: { reference: "slot.status === 1" } })).toEqual({
      refused: "La condition : une référence est un nom suivi de ses champs, comme input.order_id.",
    });
    expect(apply({ kind: "condition", at, value: { expression: "a) || (b" } })).toEqual({
      refused: "La condition ne se lit pas comme une expression.",
    });
    expect(
      apply({ kind: "condition", at: atOf(FULFILL, emitted), value: { fixed: true } }),
    ).toEqual({ refused: "Une condition est celle d'un Si." });
  });

  it("sets, adds and takes off the fields of what an emission sends", () => {
    const at = atOf(FULFILL, emitted);
    const fixed = apply({
      kind: "field",
      at,
      in: "payload",
      name: "order_id",
      value: { fixed: "x" },
    });
    expect(fixed).toContain('order_id: "x",');
    const added = apply({
      kind: "field",
      at,
      in: "payload",
      name: "reason",
      value: { fixed: "out of stock" },
    }) as string;
    expect(added).toContain(
      '            product_id: item.product_id,\n            reason: "out of stock",\n',
    );
    // A name with a dash is written as a string.
    expect(
      apply({ kind: "field", at, in: "payload", name: "item-id", value: { reference: "item" } }),
    ).toContain('"item-id": item,');
    // The loop's item is there; the label, declared after the loop, is not.
    expect(
      apply({ kind: "field", at, in: "payload", name: "x", value: { reference: "label.body" } }),
    ).toEqual({ refused: "Le champ x : label n'est pas un nom connu à cet endroit." });
    const removed = apply({
      kind: "field",
      at,
      in: "payload",
      name: "product_id",
      value: undefined,
    });
    expect(removed).toContain(
      "await emit(itemBackorderedEvent, {\n            order_id: input.order_id,\n          });",
    );
    const both = apply(
      {
        kind: "field",
        at: atOf(removed as string, emitted),
        in: "payload",
        name: "order_id",
        value: undefined,
      },
      removed as string,
    );
    expect(both).toContain("await emit(itemBackorderedEvent, {});");
    expect(partOf(added, emitted)).toMatchObject({
      payload: {
        fields: [
          { name: "order_id" },
          { name: "product_id" },
          { name: "reason", value: { kind: "fixed", fixed: "out of stock" } },
        ],
      },
    });
  });

  it("writes what an emission sends when it sends nothing, and turns a shorthand into a field", () => {
    const text = FULFILL.replace(
      /await emit\(itemBackorderedEvent, \{[^}]*\}\);/,
      "await emit(itemBackorderedEvent);",
    );
    const at = atOf(text, emitted);
    const shorthand = FULFILL.replace(
      /await emit\(itemBackorderedEvent, \{[^}]*\}\);/,
      "await emit(itemBackorderedEvent, { item });",
    );
    expect(
      apply(
        {
          kind: "field",
          at: atOf(shorthand, emitted),
          in: "payload",
          name: "item",
          value: { reference: "item.product_id" },
        },
        shorthand,
      ),
    ).toContain("await emit(itemBackorderedEvent, { item: item.product_id });");
    expect(
      apply(
        {
          kind: "field",
          at,
          in: "payload",
          name: "order_id",
          value: { reference: "input.order_id" },
        },
        text,
      ),
    ).toContain("await emit(itemBackorderedEvent, { order_id: input.order_id });");
  });

  it("sets and adds what a wait matches, and takes it off with its last field", () => {
    const at = atOf(FULFILL, waited);
    expect(
      apply({
        kind: "field",
        at,
        in: "match",
        name: "order_id",
        value: { reference: "label.body.order" },
      }),
    ).toContain("match: { order_id: label.body.order },");
    expect(
      apply({ kind: "field", at, in: "match", name: "carrier", value: { fixed: "dhl" } }),
    ).toContain('match: { order_id: input.order_id, carrier: "dhl" },');
    const gone = apply({ kind: "field", at, in: "match", name: "order_id", value: undefined });
    expect(gone).toContain(
      'const delivered = await waitFor(orderDeliveredEvent, {\n      timeout: "10d",\n    });',
    );
    // A wait with no match gets one.
    const added = apply(
      {
        kind: "field",
        at: atOf(gone as string, waited),
        in: "match",
        name: "order_id",
        value: { reference: "input.order_id" },
      },
      gone as string,
    );
    expect(added).toContain('timeout: "10d",\n      match: { order_id: input.order_id },\n    });');
  });

  it("writes the method, the address, the headers and the body of an HTTP step, with its parameters", () => {
    const at = atOf(FULFILL, reserve);
    expect(apply({ kind: "request", at, method: "PUT" })).toContain(
      'method: "PUT",\n      url: "https://warehouse.example/reservations",',
    );
    expect(apply({ kind: "request", at, method: "FETCH" })).toEqual({
      refused: "FETCH n'est pas une méthode HTTP.",
    });
    expect(
      apply({
        kind: "request",
        at,
        url: { expression: "`https://warehouse.example/${item.product_id}`" },
      }),
    ).toContain("url: `https://warehouse.example/${item.product_id}`,");
    expect(
      apply({ kind: "field", at, in: "body", name: "quantity", value: { fixed: 1 } }),
    ).toContain("body: { product: item.product_id, quantity: 1 },");
    // The method sees its parameter, not what run declares: what run has at its call is passed
    // to it (test of 2026-12-13, J13).
    const passed = apply({
      kind: "field",
      at,
      in: "body",
      name: "order",
      value: { reference: "input.order_id" },
    });
    expect(passed).toContain("          const slot = await this.reserveSlot(item, input);\n");
    expect(passed).toContain("  async reserveSlot(item: Item, input: Input) {\n");
    expect(passed).toContain(
      "body: { product: item.product_id, quantity: item.quantity, order: input.order_id },",
    );
    expect(
      apply({
        kind: "field",
        at,
        in: "headers",
        name: "Idempotency-Key",
        value: { reference: "item.product_id" },
      }),
    ).toContain('    headers: { "Idempotency-Key": item.product_id },\n    });');
    // The whole body as one value (« Champs | JSON »): an object the fields cannot say, nested.
    expect(
      apply({
        kind: "request",
        at,
        body: { expression: "{ product: { id: item.product_id }, lines: [1, 2] }" },
      }),
    ).toContain("body: { product: { id: item.product_id }, lines: [1, 2] },");
    expect(apply({ kind: "request", at, body: { reference: "item" } })).toContain("body: item,");
    expect(FULFILL).toContain("body: { product: item.product_id, quantity: item.quantity },");
    expect(apply({ kind: "request", at, body: null })).not.toContain(
      "body: { product: item.product_id, quantity: item.quantity },",
    );
    expect(apply({ kind: "request", at, body: { expression: "{ a: 1 " } })).toEqual({
      refused: "Le corps ne se lit pas comme une expression.",
    });
    // A name neither the method nor run has; one in the step that undoes it, which the engine
    // calls with what the step gave.
    expect(apply({ kind: "request", at, body: { reference: "nowhere.order_id" } })).toEqual({
      refused: "Le corps : nowhere n'est pas un nom connu à cet endroit.",
    });
    expect(apply({ kind: "request", at, undo: true, url: { reference: "input.url" } })).toEqual({
      refused: "L'adresse : input n'est pas un nom connu à cet endroit.",
    });
    // The step that undoes reserveSlot is an HTTP step of its own.
    const undo = apply({ kind: "request", at, undo: true, method: "POST" });
    expect(undo).toContain(
      'method: "POST",\n      url: `https://warehouse.example/reservations/${reserved.body.id}`,',
    );
    expect(apply({ kind: "request", at: atOf(FULFILL, emitted), method: "GET" })).toEqual({
      refused: "Une requête est celle d'une étape HTTP.",
    });
  });

  it("writes what an emission sends, what a wait matches and the headers whole, as one value", () => {
    const emit = atOf(FULFILL, emitted);
    const whole = (where: "payload" | "match" | "headers", value: ValueInput | null, at = emit) =>
      apply({ kind: "whole", at, in: where, value });
    expect(
      whole("payload", {
        expression: "{ order_id: input.order_id, item: { id: item.product_id } }",
      }),
    ).toContain(
      "await emit(itemBackorderedEvent, { order_id: input.order_id, item: { id: item.product_id } });",
    );
    expect(whole("payload", { reference: "item" })).toContain(
      "await emit(itemBackorderedEvent, item);",
    );
    // Taken off, an emission still sends something.
    expect(whole("payload", null)).toContain("await emit(itemBackorderedEvent, {});");
    expect(whole("payload", { expression: "{ a: " })).toEqual({
      refused: "Les données ne se lisent pas comme une expression.",
    });
    expect(whole("payload", { reference: "label.body" })).toEqual({
      refused: "Les données : label n'est pas un nom connu à cet endroit.",
    });
    // An emission that sends nothing gets it; nothing is written when it is taken off.
    const bare = FULFILL.replace(
      /await emit\(itemBackorderedEvent, \{[^}]*\}\);/,
      "await emit(itemBackorderedEvent);",
    );
    expect(
      apply(
        { kind: "whole", at: atOf(bare, emitted), in: "payload", value: { reference: "item" } },
        bare,
      ),
    ).toContain("await emit(itemBackorderedEvent, item);");
    expect(
      apply({ kind: "whole", at: atOf(bare, emitted), in: "payload", value: null }, bare),
    ).toBe(bare);

    const wait = atOf(FULFILL, waited);
    expect(
      whole("match", { expression: '{ order_id: input.order_id, carrier: "dhl" }' }, wait),
    ).toContain('match: { order_id: input.order_id, carrier: "dhl" },\n      timeout: "10d",');
    const unmatched = whole("match", null, wait);
    expect(unmatched).toContain(
      'const delivered = await waitFor(orderDeliveredEvent, {\n      timeout: "10d",\n    });',
    );
    // A wait with no match gets one, beside its other options.
    expect(
      apply(
        {
          kind: "whole",
          at: atOf(unmatched as string, waited),
          in: "match",
          value: { reference: "input" },
        },
        unmatched as string,
      ),
    ).toContain('timeout: "10d",\n      match: input,\n    });');

    const reserved = atOf(FULFILL, reserve);
    const headers = whole(
      "headers",
      { expression: '{ "Idempotency-Key": item.product_id, Accept: "application/json" }' },
      reserved,
    ) as string;
    expect(headers).toContain(
      '    headers: { "Idempotency-Key": item.product_id, Accept: "application/json" },\n    });',
    );
    expect(
      apply({ kind: "whole", at: atOf(headers, reserve), in: "headers", value: null }, headers),
    ).toBe(FULFILL);
    // A name neither the method nor run has.
    expect(whole("headers", { reference: "nowhere.headers" }, reserved)).toEqual({
      refused: "Les en-têtes : nowhere n'est pas un nom connu à cet endroit.",
    });
    expect(whole("headers", { fixed: 1 }, emit)).toEqual({
      refused: "Une requête est celle d'une étape HTTP.",
    });
    expect(whole("match", { fixed: 1 }, emit)).toEqual({
      refused: "Une correspondance est celle d'un Attendre.",
    });
  });

  it("refuses a value it cannot write, and an object not written field by field", () => {
    const at = atOf(FULFILL, emitted);
    expect(
      apply({ kind: "field", at, in: "payload", name: "n", value: { fixed: Number.NaN } }),
    ).toEqual({ refused: "Le champ n : ce nombre ne s'écrit pas." });
    expect(apply({ kind: "field", at, in: "payload", name: " ", value: { fixed: 1 } })).toEqual({
      refused: "Un champ a un nom, sur une ligne.",
    });
    const spread = FULFILL.replace(
      "order_id: input.order_id,\n            product_id",
      "...input,\n            product_id",
    );
    expect(
      apply(
        { kind: "field", at: atOf(spread, emitted), in: "payload", name: "x", value: { fixed: 1 } },
        spread,
      ),
    ).toEqual({
      refused: "Ces données ne sont pas écrites champ par champ : modifiez-les dans la vue Code.",
    });
  });
});

/** A workflow written in a class, with `run` and its methods. */
const X_PATH = "apps/api/src/x/x.workflow.ts";
const workflowOf = (
  run: string,
  methods = "",
  top = "",
) => `import { emit, Step, waitFor } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import { Workflow } from "#src/workflows/workflow.decorator";
import { paidEvent } from "#src/x/paid.event";
${top}
@Workflow({ slug: "x", name: "X", version: 1, trigger: { type: "manual" } })
export class XWorkflow {
  async run(input: { id: string; total: number }) {
${run}
  }

  @Step()
  async label(id: string) {
    return { id };
  }
${methods}
}
`;

/** Every part of the first workflow of a file, at any depth. */
const partsIn = (path: string, text: string) => {
  const found: OutlineNode[] = [];
  walkOutline((readFile(path, text).elements[0] as IndexedWorkflow).outline, (node) =>
    found.push(node),
  );
  return found;
};

/** The text once the edit of the part `match` finds is made, or why it was refused. */
const editIn = (
  text: string,
  match: (node: OutlineNode) => boolean,
  edit: (at: number) => Edit,
  path = X_PATH,
) => {
  const part = partsIn(path, text).find(match);
  if (!part) throw new Error("no such part");
  const result = editWorkflow(path, text, edit(part.at.from));
  return "refused" in result ? { refused: result.refused } : applyChanges(text, result.changes);
};

const field =
  (name: string, value: ValueInput | undefined, where: FieldsIn = "payload") =>
  (at: number): Edit => ({ kind: "field", at, in: where, name, value });

describe("the names the writer takes as references", () => {
  it("takes the input of run of defineWorkflow, written as its method (the demo's legacy-sync)", () => {
    const path = "apps/api/src/ops/workflows/legacy-sync.workflow.ts";
    const text = demoFiles().find((file) => file.path === path)?.text ?? "";
    const written = editIn(
      text,
      (node) => node.kind === "step" && node.key === "export",
      (at) => ({ kind: "request", at, url: { reference: "input.since" } }),
      path,
    );
    expect(written).toContain('httpRequest({ method: "GET", url: input.since }),');
  });

  it("takes the counter of a classic for loop, a function of run, and a name of the file", () => {
    const text = workflowOf(
      `    function helper() {
      return 1;
    }
    for (let index = 0; index < input.total; index++) {
      await emit(paidEvent, { id: "x" });
    }`,
      "",
      `const SOURCE = "web";`,
    );
    const emitted = (node: OutlineNode) => node.kind === "emit";
    expect(editIn(text, emitted, field("id", { reference: "index" }))).toContain(
      "await emit(paidEvent, { id: index });",
    );
    expect(editIn(text, emitted, field("id", { reference: "helper" }))).toContain(
      "await emit(paidEvent, { id: helper });",
    );
    expect(editIn(text, emitted, field("id", { reference: "SOURCE" }))).toContain(
      "await emit(paidEvent, { id: SOURCE });",
    );
    // A name with a letter that is not ASCII, and a reference as the reader reads it, spaced.
    const accented = text.replace("const SOURCE", "const café");
    expect(editIn(accented, emitted, field("id", { reference: "café" }))).toContain(
      "await emit(paidEvent, { id: café });",
    );
    expect(editIn(text, emitted, field("id", { reference: "input .id" }))).toContain(
      "await emit(paidEvent, { id: input .id });",
    );
    // A global is no name: it is written as an expression.
    expect(editIn(text, emitted, field("id", { reference: "NaN" }))).toEqual({
      refused: "Le champ id : une référence est un nom suivi de ses champs, comme input.order_id.",
    });
  });

  it("refuses an outer name that the block declares again after the place", () => {
    const text = workflowOf(`    const item = input.id;
    for (const x of [1]) {
      await emit(paidEvent, { id: x });
      const item = 2;
    }`);
    expect(
      editIn(text, (node) => node.kind === "emit", field("id", { reference: "item" })),
    ).toEqual({ refused: "Le champ id : item n'est pas un nom connu à cet endroit." });
  });
});

describe("the values the writer leaves to the code view", () => {
  it("refuses a condition or a value that calls a step, which would go with it", () => {
    const text = workflowOf(`    if (await this.label(input.id)) {
      return;
    }
    await emit(paidEvent, { id: input.id, label: (await this.label(input.id)).id });`);
    expect(
      editIn(
        text,
        (node) => node.kind === "if",
        (at) => ({ kind: "condition", at, value: { fixed: true } }),
      ),
    ).toEqual({ refused: "Cette condition appelle une étape : modifiez-la dans la vue Code." });
    // A step with a dynamic key, which the reader reads as code: marked, and refused all the same.
    const dynamic = text
      .replace("if (await this.label(input.id))", "if (await step(input.id, async () => 1))")
      .replace("import { emit, Step,", "import { emit, step, Step,");
    expect(partsIn(X_PATH, dynamic).find((node) => node.kind === "if")).toMatchObject({
      checks: [],
      calls: true,
    });
    expect(
      editIn(
        dynamic,
        (node) => node.kind === "if",
        (at) => ({ kind: "condition", at, value: { fixed: true } }),
      ),
    ).toEqual({ refused: "Cette condition appelle une étape : modifiez-la dans la vue Code." });
    const emitted = (node: OutlineNode) => node.kind === "emit";
    const refused = { refused: "Cette valeur appelle une étape : modifiez-la dans la vue Code." };
    expect(editIn(text, emitted, field("label", { fixed: "x" }))).toEqual(refused);
    expect(editIn(text, emitted, field("label", undefined))).toEqual(refused);
    // The other fields are free.
    expect(editIn(text, emitted, field("id", { fixed: "x" }))).toContain('{ id: "x", label:');
    // Written whole, the step would go with it.
    expect(
      editIn(text, emitted, (at) => ({ kind: "whole", at, in: "payload", value: { fixed: 1 } })),
    ).toEqual(refused);
    expect(
      editIn(text, emitted, (at) => ({ kind: "whole", at, in: "payload", value: null })),
    ).toEqual(refused);
  });

  it("turns a shorthand address or method into a property, and leaves shorthand objects and options to the code", () => {
    const text = workflowOf(
      `    await this.call("PUT", "https://x.example", {});
    await this.send({ url: "https://x.example" });
    await this.label(input.id);
    const match = { id: input.id };
    await waitFor(paidEvent, { match, timeout: "1d" });`,
      `
  @Step()
  async call(method: string, url: string, headers: Record<string, string>) {
    return httpRequest({ method, url, headers });
  }

  @Step()
  async send(options: { url: string }) {
    return httpRequest(options);
  }`,
    );
    const call = (node: OutlineNode) => node.kind === "step" && node.key === "call";
    expect(editIn(text, call, (at) => ({ kind: "request", at, method: "PATCH" }))).toContain(
      'httpRequest({ method: "PATCH", url, headers });',
    );
    expect(
      editIn(text, call, (at) => ({ kind: "request", at, url: { reference: "url" } })),
    ).toContain("httpRequest({ method, url: url, headers });");
    expect(editIn(text, call, field("Accept", { fixed: "x" }, "headers"))).toEqual({
      refused: "Ces en-têtes ne sont pas écrits champ par champ : modifiez-les dans la vue Code.",
    });
    expect(
      editIn(
        text,
        (node) => node.kind === "step" && node.key === "send",
        (at) => ({ kind: "request", at, url: { fixed: "https://y.example" } }),
      ),
    ).toEqual({
      refused: "Cette requête n'est pas écrite option par option : modifiez-la dans la vue Code.",
    });
    expect(
      editIn(text, (node) => node.kind === "wait", field("id", { fixed: "x" }, "match")),
    ).toEqual({
      refused:
        "Cette correspondance n'est pas écrite champ par champ : modifiez-la dans la vue Code.",
    });
    expect(editIn(text, call, (at) => ({ kind: "request", at }))).toEqual({
      refused: "Donnez à cette requête une méthode, une adresse ou un corps.",
    });
    // Written whole (« Champs | JSON »), a shorthand becomes a property.
    expect(
      editIn(text, call, (at) => ({
        kind: "whole",
        at,
        in: "headers",
        value: { expression: '{ ...headers, Accept: "x" }' },
      })),
    ).toContain('httpRequest({ method, url, headers: { ...headers, Accept: "x" } });');
    expect(
      editIn(
        text,
        (node) => node.kind === "wait",
        (at) => ({ kind: "whole", at, in: "match", value: { reference: "input" } }),
      ),
    ).toContain('await waitFor(paidEvent, { match: input, timeout: "1d" });');
    expect(
      editIn(
        text,
        (node) => node.kind === "step" && node.key === "label",
        (at) => ({ kind: "request", at, method: "GET" }),
      ),
    ).toEqual({ refused: "Cette étape n'est pas un appel HTTP." });
  });

  it("refuses a header the runtime could not send, and a method it does not know at insertion too", () => {
    const at = atOf(FULFILL, reserve);
    expect(
      apply({ kind: "field", at, in: "headers", name: "Content Type", value: { fixed: "x" } }),
    ).toEqual({
      refused:
        "Un en-tête s'écrit avec des lettres, des chiffres et des tirets, comme Content-Type.",
    });
    expect(
      apply({ kind: "field", at, in: "headers", name: "Content-Type", value: { fixed: "x" } }),
    ).toContain('headers: { "Content-Type": "x" },');
    expect(
      apply({
        kind: "insert",
        place: { after: at },
        part: { kind: "step", name: "ping", does: "http", method: "FETCH", url: "https://x" },
      }),
    ).toEqual({ refused: "FETCH n'est pas une méthode HTTP." });
  });

  it("sets and takes off a header already written whatever its name, and checks one it adds", () => {
    const text = workflowOf(
      `    await this.call();`,
      `
  @Step()
  async call() {
    return httpRequest({ method: "GET", url: "https://x.example", headers: { "Content Type": "a", ok: "b" } });
  }`,
    );
    const call = (node: OutlineNode) => node.kind === "step" && node.key === "call";
    // Taking the bad header off is the very fix the check is there for.
    expect(editIn(text, call, field("Content Type", undefined, "headers"))).toContain(
      'headers: { ok: "b" } });',
    );
    expect(editIn(text, call, field("Content Type", { fixed: "c" }, "headers"))).toContain(
      'headers: { "Content Type": "c", ok: "b" } });',
    );
    expect(editIn(text, call, field("Bad Name", { fixed: "c" }, "headers"))).toEqual({
      refused:
        "Un en-tête s'écrit avec des lettres, des chiffres et des tirets, comme Content-Type.",
    });
    expect(editIn(text, call, field("Accept", { fixed: "c" }, "headers"))).toContain(
      'headers: { "Content Type": "a", ok: "b", Accept: "c" } });',
    );
  });
});

describe("the fields the writer takes off, and their comments", () => {
  const emitted = (node: OutlineNode) => node.kind === "emit";

  it("takes off a field with its own comments, and leaves those of the others", () => {
    const text = workflowOf(`    await emit(paidEvent, {
      // what the order is
      id: input.id,
      // how much it costs
      total: input.total,
    });`);
    expect(editIn(text, emitted, field("id", undefined))).toContain(
      "    await emit(paidEvent, {\n      // how much it costs\n      total: input.total,\n    });",
    );
    const trailing = workflowOf(`    await emit(paidEvent, {
      id: input.id, // the order
      total: input.total, // its price
    });`);
    expect(editIn(trailing, emitted, field("total", undefined))).toContain(
      "    await emit(paidEvent, {\n      id: input.id, // the order\n    });",
    );
  });

  it("writes the value after a comment that follows the colon, and finds a key as written", () => {
    const text = workflowOf(
      `    await emit(paidEvent, { id: /* the order */ input.id, " id": 1 });`,
    );
    expect(editIn(text, emitted, field("id", { fixed: "x" }))).toContain(
      'await emit(paidEvent, { id: /* the order */ "x", " id": 1 });',
    );
    expect(editIn(text, emitted, field(" id", { fixed: 2 }))).toContain('" id": 2 });');
    expect(editIn(text, emitted, field(" id", undefined))).toContain(
      "await emit(paidEvent, { id: /* the order */ input.id });",
    );
  });
});

describe("the inputs the writer writes", () => {
  const labelled = (node: OutlineNode) => node.kind === "step" && node.key === "label";
  const input =
    (index: number, value: ValueInput) =>
    (at: number): Edit => ({ kind: "argument", at, index, value });

  it("sets an input of a step as a reference, a fixed value or an expression, the others kept", () => {
    const at = atOf(FULFILL, labelled);
    const expression = apply({
      kind: "argument",
      at,
      index: 1,
      value: { expression: "missing.slice(1)" },
    });
    expect(expression).toContain("await this.label(input.order_id, missing.slice(1));");
    expect(partOf(expression as string, labelled)).toMatchObject({
      inputs: {
        values: [
          { name: "orderId", value: { kind: "reference", code: "input.order_id" } },
          { name: "leaveOut", value: { kind: "expression", code: "missing.slice(1)" } },
        ],
      },
    });
    expect(apply({ kind: "argument", at, index: 0, value: { fixed: "o-1" } })).toContain(
      'await this.label("o-1", missing);',
    );
    expect(apply({ kind: "argument", at, index: 1, value: { reference: "missing" } })).toBe(
      FULFILL,
    );
  });

  it("gives an input the call leaves out after the last it gives, or inside its empty parentheses", () => {
    const text = workflowOf(
      `    await this.label();
    await this.ship(input.id);`,
      `
  @Step()
  async ship(id: string, express?: boolean) {}`,
    );
    const shipped = (node: OutlineNode) => node.kind === "step" && node.key === "ship";
    const first = editIn(text, labelled, input(0, { reference: "input.id" }));
    expect(first).toContain("await this.label(input.id);");
    const second = editIn(text, shipped, input(1, { fixed: true }));
    expect(second).toContain("await this.ship(input.id, true);");
    expect(partsIn(X_PATH, second as string).find(shipped)).toMatchObject({
      inputs: {
        values: [{ name: "id" }, { name: "express", value: { kind: "fixed", fixed: true } }],
      },
    });
  });

  it("refuses an input after one still to give, one the step does not take, and a name the call does not have there", () => {
    const text = workflowOf(
      `    await this.ship();
    const later = 1;`,
      `
  @Step()
  async ship(id: string, express?: boolean) {}`,
    );
    const shipped = (node: OutlineNode) => node.kind === "step" && node.key === "ship";
    expect(editIn(text, shipped, input(1, { fixed: true }))).toEqual({
      refused: "Donnez d'abord les entrées d'avant.",
    });
    expect(editIn(text, shipped, input(2, { fixed: true }))).toEqual({
      refused: "Cette étape n'a pas cette entrée.",
    });
    expect(editIn(text, shipped, input(-1, { fixed: true }))).toEqual({
      refused: "Cette étape n'a pas cette entrée.",
    });
    // The names of the call's place: not those of the method, nor what run declares after it.
    expect(editIn(text, shipped, input(0, { reference: "later" }))).toEqual({
      refused: "L'entrée id : later n'est pas un nom connu à cet endroit.",
    });
    expect(editIn(text, shipped, input(0, { expression: "input.id +" }))).toEqual({
      refused: "L'entrée id ne se lit pas comme une expression.",
    });
  });

  it("writes the inputs of a function by their place: those its call gives, and the one after, whose parameter only the index names", () => {
    const text = workflowOf(
      `    await this.invoices.send(input.id);
    await this.invoices.cancel();`,
      `
  constructor(private readonly invoices: Invoices) {}`,
      'import { Invoices } from "#src/billing/functions/invoices.function";\n',
    );
    const sent = (node: OutlineNode) => node.kind === "step" && node.key === "send";
    const cancelled = (node: OutlineNode) => node.kind === "step" && node.key === "cancel";
    expect(editIn(text, sent, input(0, { expression: "input.id.trim()" }))).toContain(
      "await this.invoices.send(input.id.trim());",
    );
    // Its parameters are in its own file: the editor offers those the index names.
    expect(editIn(text, sent, input(1, { fixed: 2 }))).toContain(
      "await this.invoices.send(input.id, 2);",
    );
    expect(editIn(text, cancelled, input(0, { reference: "input.id" }))).toContain(
      "await this.invoices.cancel(input.id);",
    );
    expect(editIn(text, sent, input(2, { fixed: 2 }))).toEqual({
      refused: "Donnez d'abord les entrées d'avant.",
    });
    expect(editIn(text, cancelled, input(-1, { fixed: 2 }))).toEqual({
      refused: "Cette étape n'a pas cette entrée.",
    });
  });
});

describe("the inputs the writer leaves to the code view", () => {
  const input =
    (index: number, value: ValueInput) =>
    (at: number): Edit => ({ kind: "argument", at, index, value });

  it("refuses inputs written otherwise than one by one, an input that calls a step, and a part that takes none", () => {
    const text = workflowOf(
      `    await this.label(...[input.id]);
    await this.ship(await this.label(input.id));
    await this.none();
    if (input.total > 0) {
      return;
    }`,
      `
  @Step()
  async ship(id: string) {}

  @Step({ undo: "cancel" })
  async none() {}

  @Step()
  async cancel(id: string) {}`,
    );
    const step = (key: string) => (node: OutlineNode) => node.kind === "step" && node.key === key;
    expect(editIn(text, step("label"), input(0, { reference: "input.id" }))).toEqual({
      refused: "Ces entrées ne sont pas écrites une par une : modifiez-les dans la vue Code.",
    });
    expect(editIn(text, step("ship"), input(0, { reference: "input.id" }))).toEqual({
      refused: "Cette valeur appelle une étape : modifiez-la dans la vue Code.",
    });
    expect(editIn(text, step("none"), input(0, { reference: "input.id" }))).toEqual({
      refused: "Cette étape ne prend pas d'entrée.",
    });
    // The step that undoes is called by the engine, with what it gives.
    expect(
      editIn(text, step("none"), (at) => ({
        kind: "argument",
        at,
        undo: true,
        index: 0,
        value: { reference: "input.id" },
      })),
    ).toEqual({ refused: "Cette étape ne prend pas d'entrée." });
    expect(editIn(text, (node) => node.kind === "if", input(0, { reference: "input.id" }))).toEqual(
      { refused: "Une entrée est celle d'une étape." },
    );
  });
});
