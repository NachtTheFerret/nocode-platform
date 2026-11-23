import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import { indexProject } from "./index";
import type { IndexedWorkflow, OutlineNode } from "./types";

// A project written by hand, as a person would (fixtures/demo, a shop that compiles against the
// generated base): the reader must find every workflow, its trigger and its outline, and nothing
// wrong but what the demo gets wrong on purpose.

const ROOT = join(import.meta.dirname, "../fixtures/demo");
const walk = (folder: string): string[] =>
  readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
const index = indexProject(
  walk(ROOT).map((path) => ({
    path: relative(ROOT, path).replaceAll("\\", "/"),
    text: readFileSync(path, "utf8"),
  })),
);
const workflow = (slug: string, version = 1) => {
  const found = index.elements.find(
    (element): element is IndexedWorkflow =>
      element.kind === "workflow" && element.slug === slug && element.version === version,
  );
  if (!found) throw new Error(`No workflow ${slug} v${version}`);
  return found;
};

/** Every key of an outline, at any depth, in the order of the code. */
function keysOf(outline: OutlineNode[]): string[] {
  return outline.flatMap((node) => {
    const own = "fullKey" in node && node.fullKey !== undefined ? [node.fullKey] : [];
    switch (node.kind) {
      case "step":
        return [...own, ...keysOf(node.undo)];
      case "try":
        return [...own, ...keysOf(node.try), ...keysOf(node.catch), ...keysOf(node.finally)];
      case "if":
        return [...keysOf(node.checks), ...keysOf(node.whenTrue), ...keysOf(node.whenFalse)];
      case "for":
        return keysOf(node.body);
      case "group":
        return [...own, ...keysOf(node.body)];
      default:
        return own;
    }
  });
}

describe("a project written by hand", () => {
  it("has only the problems the demo makes on purpose", () => {
    expect(index.problems.map((problem) => [problem.code, problem.path])).toEqual([
      ["slug-not-literal", "apps/api/src/ops/workflows/promote-products.workflow.ts"],
      ["workflow-in-no-module", "apps/api/src/ops/workflows/legacy-sync.workflow.ts"],
      ["declared-emits-unused", "apps/api/src/ops/workflows/promote-products.workflow.ts"],
    ]);
  });

  it("finds ten workflows, the kept version and defineWorkflow included, each with its trigger", () => {
    const workflows = index.elements.filter((element) => element.kind === "workflow");

    expect(workflows).toHaveLength(10);
    expect(workflow("fulfill-order", 1).declaredAs).toBe("FulfillOrderWorkflowV1");
    expect(workflow("legacy-sync").declaredAs).toBe("legacySync");
    expect(workflow("checkout").trigger).toEqual({
      type: "http",
      method: "POST",
      path: "/checkout",
    });
    for (const found of workflows) {
      if (found.trigger.type === "event")
        expect(found.trigger.event, found.path).toMatch(/^[a-z_.]+$/);
    }
    expect(index.elements.filter((element) => element.kind === "event")).toHaveLength(15);
    expect(index.elements.filter((element) => element.kind === "table")).toHaveLength(4);
  });

  it("keys the steps of an article's group in a loop, and their undo, as the journal does", () => {
    expect(keysOf(workflow("fulfill-order", 2).outline)).toEqual([
      "items[*]",
      "items[*].reserveSlot",
      "undo:items[*].reserveSlot.freeSlot",
      "items[*].log",
      "label",
      "pickupWindow",
      "wait:order.delivered",
      "claim",
      "complete",
    ]);
  });

  it("reads what a group gives as leaving the group, the run going on after the loop", () => {
    const [, , loop, suspend] = workflow("renew-subscription").outline;

    expect(loop?.kind === "for" && loop.body[0]).toMatchObject({
      kind: "group",
      fullKey: "tries[*]",
      body: [
        { kind: "step", fullKey: "tries[*].charge", skipWith: "{ status: 0, body: null }" },
        {
          kind: "if",
          whenTrue: [
            { kind: "step", fullKey: "tries[*].extend", does: "transaction" },
            { kind: "return", value: "true", leaves: "tries[*]" },
          ],
        },
        { kind: "emit", event: "payment.failed" },
        { kind: "if", whenTrue: [{ kind: "sleep", fullKey: "tries[*].coolDown" }] },
        { kind: "return", value: "false", leaves: "tries[*]" },
      ],
    });
    expect(suspend).toMatchObject({ kind: "step", fullKey: "suspend", does: "transaction" });
  });

  it("reads a checkout, its comments left out: a transaction, a payment tried, then the answers", () => {
    const { outline } = workflow("checkout");

    expect(outline.map((node) => node.kind)).toEqual([
      "step",
      "if",
      "code",
      "step",
      "code",
      "try",
      "if",
      "step",
      "return",
    ]);
    expect(outline[3]).toMatchObject({
      kind: "step",
      key: "reserve",
      does: "transaction",
      emits: ["order.placed"],
    });
    const payment = outline[5];
    expect(payment?.kind === "try" && payment.try[0]).toMatchObject({
      kind: "step",
      key: "charge",
      undo: [{ kind: "step", fullKey: "undo:charge.refund" }],
    });
    expect(payment?.kind === "try" && payment.catch.map((node) => node.kind)).toEqual([
      "rollback",
      "step",
      "fail",
    ]);
    const answer = outline[6];
    expect(answer).toMatchObject({ kind: "if", whenTrue: [{ kind: "fail", status: 402 }] });
    expect(answer?.kind === "if" && answer.whenFalse[0]).toMatchObject({
      kind: "if",
      whenTrue: [{ kind: "step", key: "hold", does: "transaction" }, { kind: "return" }],
    });
  });

  it("reads a chain of else if as conditions in their else, down to the last failure", () => {
    let node: OutlineNode | undefined = workflow("cancel-order").outline[1];
    const conditions: string[] = [];
    while (node?.kind === "if") {
      conditions.push(node.condition);
      node = node.whenFalse[0];
    }

    expect(conditions).toEqual([
      'order.status === "pending"',
      'order.status === "paid" || order.status === "review"',
      'order.status === "shipped"',
    ]);
    expect(node).toMatchObject({ kind: "fail", status: 409, message: "Too late to cancel" });
  });

  it("shows code that does nothing the tool knows as code, its loop and its condition included", () => {
    const kinds = workflow("nightly-report").outline.map((node) => node.kind);

    expect(kinds).not.toContain("for");
    expect(kinds).toEqual(["code", "step", "step", "code", "if", "step", "return"]);
  });
});
