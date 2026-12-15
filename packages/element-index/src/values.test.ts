import { describe, expect, it } from "vitest";

import { namesAt, readFile, toolNames } from "./index";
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

  it("reads a global, an escape JSON does not know and a BigInt as expressions", () => {
    const [node] = outlineOf(
      workflow(String.raw`    await emit(paidEvent, {
      nan: NaN,
      infinite: Infinity,
      global: globalThis.process,
      hex: "\x41",
      point: "\u{1F600}",
      nul: "\0",
      quote: "it\'s",
      single: 'a\"b',
      known: 'it\'s "A"\n',
      tab: "a${"\t"}b\n",
      big: 10n,
      below: -10n,
      huge: 1e400,
      undefined,
    });`),
    );
    expect(node).toMatchObject({
      kind: "emit",
      payload: {
        fields: [
          { name: "nan", value: { kind: "expression", code: "NaN" } },
          { name: "infinite", value: { kind: "expression", code: "Infinity" } },
          { name: "global", value: { kind: "expression", code: "globalThis.process" } },
          { name: "hex", value: { kind: "expression", code: String.raw`"\x41"` } },
          { name: "point", value: { kind: "expression" } },
          { name: "nul", value: { kind: "expression" } },
          { name: "quote", value: { kind: "expression" } },
          { name: "single", value: { kind: "expression" } },
          { name: "known", value: { kind: "fixed", fixed: 'it\'s "A"\n' } },
          // A tab typed in it, beside an escape: both read as JavaScript reads them.
          { name: "tab", value: { kind: "fixed", fixed: "a\tb\n" } },
          { name: "big", value: { kind: "expression", code: "10n" } },
          { name: "below", value: { kind: "expression", code: "-10n" } },
          { name: "huge", value: { kind: "expression", code: "1e400" } },
          // A shorthand reads the global as the colon form does: no name the writer takes.
          { name: "undefined", value: { kind: "expression", code: "undefined" } },
        ],
      },
    });
  });

  it("reads the value after a comment that follows the colon", () => {
    const [node] = outlineOf(
      workflow(`    await emit(paidEvent, {
      id: /* the order */ input.id,
      total: // how much
        1,
    });`),
    );
    expect(node).toMatchObject({
      kind: "emit",
      payload: {
        fields: [
          { name: "id", value: { kind: "reference", code: "input.id" } },
          { name: "total", value: { kind: "fixed", fixed: 1 } },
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
    // A test that calls nothing of the engine is free to edit.
    expect(nodes[1]).not.toHaveProperty("calls");
    expect(nodes[2]).not.toHaveProperty("calls");
  });

  it("marks the condition of an if that calls a step or the engine, even one read as code", () => {
    const nodes = outlineOf(
      workflow(
        `    if (await step(input.id, async () => 1)) {
      return;
    }
    if ((await this.charge(input.id)).ok) {
      return;
    }`,
        `  @Step()
  async charge(id: string) {
    return { ok: id !== "" };
  }`,
      ).replace("import { emit, Step,", "import { emit, step, Step,"),
    );
    // A step with a dynamic key is read as code: no check, but the test still calls it.
    expect(nodes[0]).toMatchObject({ kind: "if", checks: [], calls: true });
    expect(nodes[1]).toMatchObject({
      kind: "if",
      checks: [{ kind: "step", key: "charge" }],
      calls: true,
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

  it("reads a request and a match written as shorthands, a variable or code", () => {
    const nodes = outlineOf(
      workflow(
        `    await this.call("PUT", "https://x.example", {});
    await this.send({ url: "https://x.example" });
    const verb = "GET";
    await this.byName(verb);
    const match = { id: input.id };
    await waitFor(paidEvent, { match, timeout: "1d" });
    await waitFor(paidEvent, match);`,
        `  @Step()
  async call(method: string, url: string, headers: Record<string, string>) {
    return httpRequest({ method, url, headers, body: { a: 1 } });
  }

  @Step()
  async send(options: { url: string }) {
    return httpRequest(options);
  }

  @Step()
  async byName(verb: string) {
    const body = { a: 1 };
    return httpRequest({ method: verb, url: "https://x.example", body });
  }`,
      ),
    );
    const requests = nodes.flatMap((node) =>
      node.kind === "step" && node.request ? [node.request] : [],
    );
    expect(requests[0]).toMatchObject({
      methodCode: "method",
      url: { kind: "reference", code: "url" },
      headers: { code: "headers" },
      body: { fields: [{ name: "a" }] },
    });
    expect(requests[0]?.method).toBeUndefined();
    expect(requests[1]).toEqual({ at: expect.any(Object), code: "options" });
    expect(requests[2]).toMatchObject({
      methodCode: "verb",
      url: { kind: "fixed", fixed: "https://x.example" },
      body: { code: "body" },
    });
    const waits = nodes.filter((node) => node.kind === "wait");
    expect(waits.map((node) => node.kind === "wait" && node.match)).toEqual([
      { code: "match" },
      { code: "match" },
    ]);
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
  /** The names of the function and its blocks: those of the file aside. */
  const own = (text: string, offset: number, call?: number) =>
    namesAt(text, offset, call).filter((name) => name.origin !== "module");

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
    expect(own(text, at(text, '"HERE"'))).toEqual([
      { name: "input", origin: "input", type: "{ id: string; total: number }", whole: true },
      { name: "first", origin: "step" },
      { name: "paid", origin: "wait" },
      { name: "total", origin: "variable", type: "number" },
      { name: "index", origin: "loop" },
      { name: "item", origin: "loop" },
      { name: "inner", origin: "variable" },
    ]);
    expect(own(text, at(text, '"CAUGHT"')).map(({ name }) => name)).toContain("error");
    // Out of the loop, its names are gone; a name declared later is not there yet.
    const after = own(text, at(text, '"AFTER"')).map(({ name }) => name);
    expect(after).toEqual(["input", "first", "paid", "total", "later"]);
    expect(own(text, at(text, "match:")).map(({ name }) => name)).toEqual(["input", "first"]);
  });

  it("gives the counters of a classic for loop, and the functions a block declares", () => {
    const text = workflow(`    for (let index = 0, m: number = 1; index < input.total; index++) {
      await emit(paidEvent, { at: "CLASSIC" });
      function helper() {
        return 1;
      }
    }
    await emit(paidEvent, { at: "OUT" });`);
    expect(own(text, at(text, '"CLASSIC"'))).toEqual([
      { name: "input", origin: "input", type: "{ id: string; total: number }", whole: true },
      { name: "index", origin: "loop" },
      { name: "m", origin: "loop", type: "number" },
      // A function declared in the block is there from its start.
      { name: "helper", origin: "variable" },
    ]);
    expect(own(text, at(text, '"OUT"')).map(({ name }) => name)).toEqual(["input"]);
  });

  it("hides an outer name that a block declares again later, and reads each declarator alone", () => {
    const text = workflow(`    const item = input.id;
    const a1 = await this.charge(input.id), b1 = 1, c1: string = "x";
    const { d = (p: number) => p } = { d: undefined };
    for (const x of [1]) {
      await emit(paidEvent, { id: "HERE" });
      const item = 2;
    }`);
    expect(own(text, at(text, '"HERE"'))).toEqual([
      { name: "input", origin: "input", type: "{ id: string; total: number }", whole: true },
      { name: "a1", origin: "step" },
      { name: "b1", origin: "variable" },
      { name: "c1", origin: "variable", type: "string" },
      { name: "d", origin: "variable" },
      { name: "x", origin: "loop" },
    ]);
  });

  it("gives a var that the block declares again later: a var holds its value until then", () => {
    const text = workflow(`    var v = 1;
    await emit(paidEvent, { id: "HERE" });
    var v = 2;
    const outer = 1;
    await step("s", async () => {
      await emit(paidEvent, { id: "INNER" });
      var outer = 2;
    });`).replace("import { emit, Step,", "import { emit, step, Step,");
    expect(own(text, at(text, '"HERE"')).map(({ name }) => name)).toEqual(["input", "v"]);
    // A var a function declares later hides an outer name: it reads as undefined until then.
    expect(own(text, at(text, '"INNER"')).map(({ name }) => name)).not.toContain("outer");
  });

  it("gives what the file imports and declares at its top, its types left out", () => {
    const text = `import { emit, Step, type StepOptions } from "@repo/workflow";
import type { z } from "zod";
import * as path from "node:path";
import { type Shape as Renamed, kept } from "#src/x/shapes";
import { Workflow } from "#src/workflows/workflow.decorator";
import { paidEvent as paid } from "#src/x/paid.event";

const BASE = "https://x.example";
export const SOURCE = "web", OTHER = 2;
type Kind = "a";
enum Status { Paid }
function helper() {}

@Workflow({ slug: "x", name: "X", version: 1, trigger: { type: "manual" } })
export class XWorkflow {
  async run(input: { id: string }) {
    const BASE = 1;
    await emit(paid, { id: "HERE" });
  }
}
`;
    const names = namesAt(text, at(text, '"HERE"'));
    expect(names.filter((name) => name.origin !== "module")).toEqual([
      { name: "input", origin: "input", type: "{ id: string }", whole: true },
      { name: "BASE", origin: "variable" },
    ]);
    // In the order of the text, after the function's own; BASE is the inner one.
    expect(names.filter((name) => name.origin === "module").map(({ name }) => name)).toEqual([
      "emit",
      "Step",
      "path",
      // `type Shape as Renamed` imports a type under another name: left out too.
      "kept",
      "Workflow",
      "paid",
      "SOURCE",
      "OTHER",
      "Status",
      "helper",
      "XWorkflow",
    ]);
  });

  it("gives a step written as a method its own parameters, not what run declares", () => {
    const text = workflow(
      `    const first = await this.charge(input.id);`,
      `  @Step()
  async charge(id: string, { amount }: { amount: number } = { amount: 1 }) {
    return httpRequest({ method: "POST", url: "https://pay.example", body: { id } });
  }`,
    );
    expect(own(text, at(text, "httpRequest({"))).toEqual([
      { name: "id", origin: "parameter", type: "string" },
      { name: "amount", origin: "parameter" },
    ]);
  });

  it("gives a step what run has at its call, typed, to pass it (test of 2026-12-13, J13)", () => {
    const text = workflow(
      `    const first = await this.charge(input.id);
    const loose = 2;
    const row = await this.save();`,
      `  @Step()
  async charge(id: string) {
    return { id };
  }

  @Step()
  async save() {
    // Where a read's condition is: inside what declares its row.
    const [row] = await ["HERE"];
    return row;
  }`,
    );
    const call = text.indexOf("this.save()");
    // Its own names first, then what run has there that a parameter can take: not `loose`, which
    // has no type, nor `row`, which the method has already.
    expect(own(text, at(text, '"HERE"'))).toEqual([]);
    expect(own(text, text.indexOf('"HERE"'), call)).toEqual([
      {
        name: "input",
        origin: "input",
        type: "{ id: string; total: number }",
        whole: true,
        passed: true,
      },
      { name: "first", origin: "step", passed: true },
    ]);
    // Not from where the step is not called, nor for a step that undoes (no call).
    expect(own(text, text.indexOf('"HERE"'), text.indexOf("this.charge("))).toEqual([]);

    // Run with no input, as « Nouveau workflow » writes it: its input still, typed `Input`.
    const fresh = `import { Step } from "@repo/workflow";
import { z } from "zod";

export const xInput = z.object({ id: z.string() });
type Input = z.output<typeof xInput>;

@Workflow({ slug: "x", trigger: { type: "manual" }, input: xInput })
export class XWorkflow {
  async run() {
    await emit(paidEvent, { id: "RUN" });
    await this.charge();
  }

  @Step()
  async charge() {
    return "STEP";
  }
}
`;
    const input = { name: "input", origin: "input", type: "Input", whole: true, passed: true };
    expect(own(fresh, at(fresh, '"RUN"'))).toEqual([input]);
    expect(own(fresh, at(fresh, '"STEP"'), fresh.indexOf("this.charge()"))).toEqual([input]);
    // A file that does not declare `Input`: nothing to type it with.
    const untyped = fresh.replace("type Input = z.output<typeof xInput>;", "");
    expect(own(untyped, at(untyped, '"RUN"'))).toEqual([]);
  });

  it("gives run of defineWorkflow its input after the engine's context, in both its forms", () => {
    const text = `import { defineWorkflow, group, step, type WorkflowContext } from "@repo/workflow";
const outside = 1;
export const xWorkflow = defineWorkflow({
  slug: "x",
  run: async (ctx: WorkflowContext, input: { id: string }) => {
    const before = 1;
    await group("g", async () => {
      await step("s", async () => "HERE");
    });
  },
});
export const yWorkflow = defineWorkflow({
  slug: "y",
  async run(_ctx, { id }) {
    await step("s", async () => "THERE");
  },
});
const other = { run: (z: number) => "ELSE" };
`;
    expect(own(text, at(text, '"HERE"'))).toEqual([
      { name: "ctx", origin: "parameter", type: "WorkflowContext" },
      { name: "input", origin: "input", type: "{ id: string }", whole: true },
      { name: "before", origin: "variable" },
    ]);
    // A name taken out of the input is not the whole input.
    expect(own(text, at(text, '"THERE"'))).toEqual([
      { name: "_ctx", origin: "parameter" },
      { name: "id", origin: "input" },
    ]);
    // The run of anything else is a function like another.
    expect(own(text, at(text, '"ELSE"'))).toEqual([
      { name: "z", origin: "parameter", type: "number" },
    ]);
    expect(namesAt(text, at(text, '"HERE"')).filter((name) => name.origin === "module")).toEqual([
      { name: "defineWorkflow", origin: "module" },
      { name: "group", origin: "module" },
      { name: "step", origin: "module" },
      { name: "outside", origin: "module" },
      { name: "xWorkflow", origin: "module" },
      { name: "yWorkflow", origin: "module" },
      { name: "other", origin: "module" },
    ]);
  });

  it("tells the names of a file no value reads from its data (K13)", () => {
    const text = `import { Inject } from "@nestjs/common";
import { ordersTable } from "@repo/db";
import { defineWorkflow, Step } from "@repo/workflow";
import { z } from "zod";
import { RATES, TOKEN } from "#src/orders/rates";
import { orderPaidEvent } from "#src/orders/order-paid.event";
import { ShipWorkflow } from "#src/orders/ship.workflow";

export const LIMIT = 100;
const bounds = { min: 1 };
enum Status { Paid = "paid" }
const input = z.object({ id: z.uuid() }).strict();
const other = defineWorkflow({ slug: "other" });
function round(value: number) { return value; }

@Workflow({ slug: "x", input })
class XWorkflow {
  constructor(@Inject(TOKEN) private readonly db: Db) {}
}
`;
    const tools = toolNames(text);
    const left = namesAt(text, text.length).filter(
      (name) => name.origin === "module" && !tools.has(name.name),
    );
    expect(left.map((name) => name.name)).toEqual([
      "RATES",
      "orderPaidEvent",
      "LIMIT",
      "bounds",
      "Status",
    ]);
  });

  it("gives the input of the demo's legacy-sync, written as a method of defineWorkflow", () => {
    const file = demoFiles().find((one) =>
      one.path.endsWith("ops/workflows/legacy-sync.workflow.ts"),
    );
    const text = file?.text ?? "";
    expect(own(text, at(text, "httpRequest({"))).toEqual([
      { name: "_ctx", origin: "parameter" },
      { name: "input", origin: "input", whole: true },
    ]);
  });
});
