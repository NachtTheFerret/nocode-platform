import { describe, expect, it } from "vitest";

import { applyChanges, type Edit, editWorkflow, readFile } from "./index";
import { demoFiles } from "./test-corpus";
import type { IndexedWorkflow, OutlineNode } from "./types";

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
    // The method sees its parameter, not what run declares.
    expect(
      apply({
        kind: "field",
        at,
        in: "body",
        name: "order",
        value: { reference: "input.order_id" },
      }),
    ).toEqual({ refused: "Le champ order : input n'est pas un nom connu à cet endroit." });
    expect(
      apply({
        kind: "field",
        at,
        in: "headers",
        name: "Idempotency-Key",
        value: { reference: "item.product_id" },
      }),
    ).toContain('    headers: { "Idempotency-Key": item.product_id },\n    });');
    // The step that undoes reserveSlot is an HTTP step of its own.
    const undo = apply({ kind: "request", at, undo: true, method: "POST" });
    expect(undo).toContain(
      'method: "POST",\n      url: `https://warehouse.example/reservations/${reserved.body.id}`,',
    );
    expect(apply({ kind: "request", at: atOf(FULFILL, emitted), method: "GET" })).toEqual({
      refused: "Une requête est celle d'une étape HTTP.",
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
