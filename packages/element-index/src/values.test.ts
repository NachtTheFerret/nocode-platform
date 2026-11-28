import { describe, expect, it } from "vitest";

import { namesAt, readFile } from "./index";
import { demoFiles } from "./test-corpus";
import type { IndexedWorkflow, OutlineNode } from "./types";

// The values the reader gives the editor (V3-valeur): each read as a reference, a fixed value or
// an expression, field by field when an object is written as plain properties.

const outlineOf = (text: string, path = "apps/api/src/x/x.workflow.ts") =>
  (readFile(path, text).elements[0] as IndexedWorkflow).outline;

const all = (nodes: OutlineNode[]): OutlineNode[] =>
  nodes.flatMap((node) => [
    node,
    ...("body" in node ? all(node.body) : []),
    ...(node.kind === "try" ? [...all(node.try), ...all(node.catch), ...all(node.finally)] : []),
    ...(node.kind === "if" ? [...all(node.whenTrue), ...all(node.whenFalse)] : []),
    ...(node.kind === "step" ? all(node.undo) : []),
  ]);

const workflow = (
  run: string,
  methods = "",
) => `import { emit, Step, waitFor } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { paidEvent } from "#src/x/paid.event";

@Workflow({ slug: "x", name: "X", version: 1, trigger: { type: "manual" } })
export class XWorkflow implements WorkflowRun<{ id: string }> {
  async run(input: { id: string; total: number }) {
${run}
  }
${methods}
}
`;

describe("the values of a workflow", () => {
  it("reads each value of an emission as a reference, a fixed value or an expression", () => {
    const [node] = outlineOf(
      workflow(`    await emit(paidEvent, {
      id: input.id,
      owner: input?.customer.id,
      label: "a\\"b",
      plain: \`plain\`,
      escaped: \`no \\\${} here\`,
      count: 3,
      below: -2.5,
      paid: true,
      none: null,
      missing: undefined,
      total: input.total * 2,
      greeting: \`hello \${input.id}\`,
      input,
    });`),
    );
    expect(node).toMatchObject({
      kind: "emit",
      payload: {
        fields: [
          { name: "id", value: { kind: "reference", code: "input.id" } },
          { name: "owner", value: { kind: "reference", code: "input?.customer.id" } },
          { name: "label", value: { kind: "fixed", code: '"a\\"b"', fixed: 'a"b' } },
          { name: "plain", value: { kind: "fixed", code: "`plain`", fixed: "plain" } },
          { name: "escaped", value: { kind: "expression", code: "`no \\${} here`" } },
          { name: "count", value: { kind: "fixed", code: "3", fixed: 3 } },
          { name: "below", value: { kind: "fixed", code: "-2.5", fixed: -2.5 } },
          { name: "paid", value: { kind: "fixed", fixed: true } },
          { name: "none", value: { kind: "fixed", code: "null", fixed: null } },
          { name: "missing", value: { kind: "expression", code: "undefined" } },
          { name: "total", value: { kind: "expression", code: "input.total * 2" } },
          { name: "greeting", value: { kind: "expression", code: "`hello ${input.id}`" } },
          // A shorthand reads the name it is.
          { name: "input", value: { kind: "reference", code: "input" } },
        ],
      },
    });
  });

  it("gives an object it cannot read field by field as code, and none when there is none", () => {
    const nodes = outlineOf(
      workflow(`    const extra = { b: 2 };
    await emit(paidEvent, { ...extra, a: 1 });
    await emit(paidEvent, { [input.id]: 1 });
    await emit(paidEvent, { at() { return 1; } });
    await emit(paidEvent, extra);
    await emit(paidEvent);`),
    ).filter((node) => node.kind === "emit");
    expect(nodes.map((node) => node.kind === "emit" && node.payload)).toEqual([
      { code: "{ ...extra, a: 1 }" },
      { code: "{ [input.id]: 1 }" },
      { code: "{ at() { return 1; } }" },
      { code: "extra" },
      undefined,
    ]);
  });

  it("reads what a wait matches, and the condition of an if", () => {
    const nodes = outlineOf(
      workflow(`    const paid = await waitFor(paidEvent, { match: { id: input.id, "order-id": "x" } });
    if (paid === null) {
      return;
    }
    if (input.total) {
      return;
    }`),
    );
    expect(nodes[0]).toMatchObject({
      kind: "wait",
      match: {
        fields: [
          { name: "id", value: { kind: "reference", code: "input.id" } },
          { name: "order-id", value: { kind: "fixed", code: '"x"', fixed: "x" } },
        ],
      },
    });
    expect(nodes[1]).toMatchObject({
      kind: "if",
      condition: "paid === null",
      test: { kind: "expression", code: "paid === null" },
    });
    expect(nodes[2]).toMatchObject({
      kind: "if",
      test: { kind: "reference", code: "input.total" },
    });
  });

  it("reads what an HTTP step sends: its method, its address, its headers and its body", () => {
    const nodes = outlineOf(
      workflow(
        `    await this.charge(input.id);
    await this.notify(input);`,
        `  @Step()
  async charge(id: string) {
    return httpRequest({
      method: "POST",
      url: \`https://pay.example/charges/\${id}\`,
      headers: { "Idempotency-Key": id, Accept: "application/json" },
      body: { id, amount: 100 },
    });
  }

  @Step()
  async notify(order: { id: string }) {
    return httpRequest({ method: "PUT", url: "https://notify.example", body: order });
  }`,
      ),
    );
    expect(nodes[0]).toMatchObject({
      kind: "step",
      does: "http",
      request: {
        method: "POST",
        url: { kind: "expression", code: "`https://pay.example/charges/${id}`" },
        headers: {
          fields: [
            { name: "Idempotency-Key", value: { kind: "reference", code: "id" } },
            { name: "Accept", value: { kind: "fixed", fixed: "application/json" } },
          ],
        },
        body: {
          fields: [
            { name: "id", value: { kind: "reference", code: "id" } },
            { name: "amount", value: { kind: "fixed", fixed: 100 } },
          ],
        },
      },
    });
    expect(nodes[1]).toMatchObject({
      kind: "step",
      request: {
        method: "PUT",
        url: { kind: "fixed", fixed: "https://notify.example" },
        body: { value: { kind: "reference", code: "order" } },
      },
    });
  });

  it("reads the values of the demo's fulfill-order", () => {
    const file = demoFiles().find((one) =>
      one.path.endsWith("orders/workflows/fulfill-order.workflow.ts"),
    );
    const nodes = all(outlineOf(file?.text ?? "", file?.path));
    const emit = nodes.find((node) => node.kind === "emit");
    expect(emit).toMatchObject({
      payload: {
        fields: [
          { name: "order_id", value: { kind: "reference", code: "input.order_id" } },
          { name: "product_id", value: { kind: "reference", code: "item.product_id" } },
        ],
      },
    });
    expect(nodes.find((node) => node.kind === "wait")).toMatchObject({
      match: { fields: [{ name: "order_id", value: { code: "input.order_id" } }] },
    });
    expect(nodes.find((node) => node.kind === "step" && node.key === "reserveSlot")).toMatchObject({
      request: {
        method: "POST",
        url: { kind: "fixed", fixed: "https://warehouse.example/reservations" },
        body: {
          fields: [
            { name: "product", value: { kind: "reference", code: "item.product_id" } },
            { name: "quantity", value: { kind: "reference", code: "item.quantity" } },
          ],
        },
      },
    });
    expect(
      nodes.filter((node) => node.kind === "if").map((node) => node.kind === "if" && node.test),
    ).toEqual([
      { kind: "expression", code: "slot.status === 409" },
      { kind: "expression", code: "delivered === null" },
    ]);
  });
});

describe("the names a value can refer to", () => {
  const at = (text: string, marker: string) => text.indexOf(marker);

  it("gives the input, then what the blocks around declare before the place, in order", () => {
    const text = workflow(`    const first = await this.charge(input.id);
    const paid = await waitFor(paidEvent, { match: { id: input.id } });
    const total: number = input.total;
    for (const [index, item] of [1, 2].entries()) {
      const inner = item * 2;
      try {
        await emit(paidEvent, { id: "HERE" });
      } catch (error) {
        await emit(paidEvent, { id: "CAUGHT" });
      }
    }
    const later = 1;
    await emit(paidEvent, { id: "AFTER" });`);
    expect(namesAt(text, at(text, '"HERE"'))).toEqual([
      { name: "input", origin: "input", type: "{ id: string; total: number }" },
      { name: "first", origin: "step" },
      { name: "paid", origin: "wait" },
      { name: "total", origin: "variable", type: "number" },
      { name: "index", origin: "loop" },
      { name: "item", origin: "loop" },
      { name: "inner", origin: "variable" },
    ]);
    expect(namesAt(text, at(text, '"CAUGHT"')).map(({ name }) => name)).toContain("error");
    // Out of the loop, its names are gone; a name declared later is not there yet.
    const after = namesAt(text, at(text, '"AFTER"')).map(({ name }) => name);
    expect(after).toEqual(["input", "first", "paid", "total", "later"]);
    expect(namesAt(text, at(text, "match:")).map(({ name }) => name)).toEqual(["input", "first"]);
  });

  it("gives a step written as a method its own parameters, not what run declares", () => {
    const text = workflow(
      `    const first = await this.charge(input.id);`,
      `  @Step()
  async charge(id: string, { amount }: { amount: number } = { amount: 1 }) {
    return httpRequest({ method: "POST", url: "https://pay.example", body: { id } });
  }`,
    );
    expect(namesAt(text, at(text, "httpRequest({"))).toEqual([
      { name: "id", origin: "parameter", type: "string" },
      { name: "amount", origin: "parameter" },
    ]);
  });

  it("goes into the functions of group and step, and stops at run of defineWorkflow", () => {
    const text = `import { defineWorkflow, group, step } from "@repo/workflow";
const outside = 1;
export const xWorkflow = defineWorkflow({
  slug: "x",
  run: async (input) => {
    const before = 1;
    await group("g", async () => {
      await step("s", async () => "HERE");
    });
  },
});
`;
    expect(namesAt(text, at(text, '"HERE"'))).toEqual([
      { name: "input", origin: "input" },
      { name: "before", origin: "variable" },
    ]);
  });
});
