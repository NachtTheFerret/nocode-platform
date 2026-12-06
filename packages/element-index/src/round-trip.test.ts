import { generate } from "@repo/generator";
import { describe, expect, it } from "vitest";

import { indexProject, walkOutline } from "./index";
import { generatorDocuments } from "./test-corpus";
import type { IndexedEvent, IndexedTable, IndexedWorkflow, OutlineNode } from "./types";

// The reader reads what the generator writes: every fixture of the generator is generated, then
// read back, and what the reader finds must be what the definition says.

// The documents are loose JSON here, as in the generator's tests.
type Json = any;

/**
 * The steps of the database outside a transaction, which the fixtures hardly have: each is a
 * method of its own, the operation the editor shows. A read with its failure and one with « est
 * vide » (`null`) and « n'est pas vide » (`ne: null`), an insert, an update.
 */
const DATABASE_STEPS = {
  id: "database-steps",
  version: 1,
  module: "orders",
  label: "Étapes en base",
  trigger: { type: "http", method: "POST", path: "/database-steps" },
  input: { product_id: { type: "uuid" }, quantity: { type: "int", min: 1 } },
  steps: [
    {
      id: "found",
      op: "db.get",
      table: "products",
      where: { id: { ref: "input.product_id" }, stock: { gte: { ref: "input.quantity" } } },
      or_fail: { status: 409, message: "Not enough stock" },
    },
    {
      id: "pending",
      op: "db.get",
      table: "orders",
      where: { product_id: { ref: "input.product_id" }, quantity: null, status: { ne: null } },
    },
    {
      id: "saved",
      op: "db.insert",
      table: "orders",
      values: { product_id: { ref: "found.id" }, quantity: { ref: "input.quantity" } },
    },
    {
      id: "taken",
      op: "db.update",
      table: "products",
      where: { id: { ref: "found.id" } },
      set: { stock: { decrement: { ref: "input.quantity" } } },
    },
  ],
  response: { ref: "saved" },
};

const corpus = generatorDocuments();
const documents = { ...corpus, workflows: [...corpus.workflows, DATABASE_STEPS] };
const generated = generate(documents).files.filter((file) => file.path.endsWith(".ts"));
const index = indexProject(generated.map((file) => ({ path: file.path, text: file.content })));
const workflows = index.elements.filter(
  (element): element is IndexedWorkflow => element.kind === "workflow",
);

/** What the outline should hold for the steps of the definition, outside transactions. */
function expectedOf(steps: Json[]): { key?: string; kind: string; event?: string }[] {
  return steps.flatMap((step: Json): { key?: string; kind: string; event?: string }[] => {
    switch (step.op) {
      case "http.request":
        return [{ key: step.id, kind: "http" }];
      case "custom":
        return [{ key: step.id, kind: "function" }];
      case "transaction":
      // A write on its own is one with its checkpoint: a transaction of one step.
      case "db.insert":
      case "db.update":
        return [{ key: step.id, kind: "transaction" }];
      case "sleep":
        return [{ key: step.id, kind: "sleep" }];
      case "wait_for":
        return [{ key: step.id, kind: "wait", event: step.event }];
      case "emit":
        return [{ kind: "emit", event: step.event }];
      case "try":
        // In a group of its own, so that a rollback in its catch undoes what it tried.
        return [
          { key: step.id, kind: "group" },
          { kind: "try" },
          ...expectedOf(step.steps),
          ...expectedOf(step.catch ?? []),
          ...expectedOf(step.finally ?? []),
        ];
      case "if":
        return [...expectedOf(step.then), ...expectedOf(step.else ?? [])];
      case "loop":
        return expectedOf(step.steps);
      default:
        return [];
    }
  });
}

/** What the outline holds, the same way. */
function foundOf(outline: OutlineNode[]): { key?: string; kind: string; event?: string }[] {
  return outline.flatMap((node): { key?: string; kind: string; event?: string }[] => {
    switch (node.kind) {
      case "step":
        return node.does === "code" ? [] : [{ key: node.key, kind: node.does }];
      case "sleep":
        return [{ key: node.key, kind: "sleep" }];
      case "wait":
        return [{ key: node.key, kind: "wait", ...(node.event ? { event: node.event } : {}) }];
      case "emit":
        return [{ kind: "emit", ...(node.event ? { event: node.event } : {}) }];
      case "try":
        return [
          { kind: "try" },
          ...foundOf(node.try),
          ...foundOf(node.catch),
          ...foundOf(node.finally),
        ];
      case "group":
        // A round of a loop, `rounds[*]`, is the loop's: only a try's group stands for a step.
        return node.key.endsWith("[*]")
          ? foundOf(node.body)
          : [{ key: node.key, kind: "group" }, ...foundOf(node.body)];
      case "if":
        return [...foundOf(node.whenTrue), ...foundOf(node.whenFalse)];
      case "for":
        return foundOf(node.body);
      default:
        return [];
    }
  });
}

/** Every key of an outline, at any depth. */
function keysOf(outline: OutlineNode[]): string[] {
  return outline.flatMap((node) => {
    const own = "key" in node && node.key !== undefined ? [node.key] : [];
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
        // `rounds[*]`: the group of a round of the loop `rounds`.
        return [node.key.replace(/\[\*\]$/, ""), ...keysOf(node.body)];
      default:
        return own;
    }
  });
}

/** Every step id of the definition, undos included. */
function idsOf(steps: Json[]): string[] {
  return steps.flatMap((step: Json) => [
    step.id,
    ...idsOf(step.steps ?? []),
    ...idsOf(step.then ?? []),
    ...idsOf(step.else ?? []),
    ...idsOf(step.catch ?? []),
    ...idsOf(step.finally ?? []),
    ...idsOf(step.undo?.steps ?? []),
  ]);
}

describe("the generator's code read back", () => {
  it("finds no problem in a generated project", () => {
    expect(index.problems).toEqual([]);
  });

  const cases: { id: string; definition: Json }[] = documents.workflows.map((workflow: Json) => ({
    id: workflow.id,
    definition: workflow,
  }));
  it.each(cases)("finds the workflow $id as its definition says it", ({ definition }) => {
    const found = workflows.find(
      (workflow) => workflow.slug === definition.id && workflow.version === definition.version,
    );
    expect(found, "the workflow, by its slug and version").toBeDefined();
    if (!found) return;
    expect(found.name).toBe(definition.label);
    expect(found.trigger.type).toBe(definition.trigger.type);
    if (definition.trigger.type === "event") {
      expect(found.trigger).toMatchObject({ event: definition.trigger.event });
    }
    if (definition.trigger.type === "http") {
      expect(found.trigger).toMatchObject({
        method: definition.trigger.method,
        path: definition.trigger.path,
      });
    }
    expect(foundOf(found.outline)).toEqual(expectedOf(definition.steps));
    // A key the reader finds is always a step of the definition: none is made up.
    const ids = new Set(idsOf(definition.steps));
    for (const key of keysOf(found.outline)) expect(ids, key).toContain(key);
  });

  it("reads each database step outside a transaction as its operation, its table named", () => {
    const OPERATIONS: Record<string, string> = {
      "db.get": "read",
      "db.insert": "insert",
      "db.update": "update",
    };
    const COMPARISONS = new Set(["ne", "gt", "gte", "lt", "lte"]);
    const databaseSteps = (steps: Json[]): Json[] =>
      steps.flatMap((step: Json) =>
        step.op in OPERATIONS
          ? [step]
          : step.op === "transaction"
            ? []
            : databaseSteps([
                ...(step.steps ?? []),
                ...(step.then ?? []),
                ...(step.else ?? []),
                ...(step.catch ?? []),
                ...(step.finally ?? []),
              ]),
      );
    /**
     * A test the editor writes: a value (`eq`), one comparison with a value, `null` (« est vide »)
     * or `ne: null` (« n'est pas vide »); another comparison with `null` is not one.
     */
    const operatorOf = (test: Json) => {
      if (test === null) return "isNull";
      const [key, operand] = typeof test === "object" ? (Object.entries(test)[0] ?? []) : [];
      if (key === "ne" && operand === null) return "isNotNull";
      if (key !== undefined && COMPARISONS.has(key)) return operand === null ? undefined : key;
      return "eq";
    };
    let read = 0;
    for (const definition of documents.workflows) {
      const workflow = workflows.find(
        (found) => found.slug === definition.id && found.version === definition.version,
      );
      const steps = new Map<string, Extract<OutlineNode, { kind: "step" }>>();
      walkOutline(workflow?.outline ?? [], (node) => {
        if (node.kind === "step") steps.set(node.key, node);
      });
      for (const step of databaseSteps(definition.steps)) {
        read += 1;
        const database = steps.get(step.id)?.database;
        expect(database, step.id).toMatchObject({
          operation: OPERATIONS[step.op],
          tableName: step.table,
        });
        const where = Object.entries(step.where ?? {});
        const operators = where.map(([, test]) => operatorOf(test));
        if (step.op !== "db.insert") {
          expect(database?.where, step.id).toEqual(
            operators.every((operator) => operator !== undefined)
              ? {
                  connective: "and",
                  conditions: where.map(([column], index) =>
                    expect.objectContaining({ column, operator: operators[index] }),
                  ),
                }
              : { code: expect.any(String) },
          );
        }
        const written = step.values ?? step.set;
        expect(database?.values, step.id).toEqual(
          written
            ? { fields: Object.keys(written).map((name) => expect.objectContaining({ name })) }
            : undefined,
        );
        expect(database?.noRow, step.id).toEqual(
          step.or_fail ? { status: step.or_fail.status, message: step.or_fail.message } : undefined,
        );
      }
    }
    // The workflow above and the fixtures': none left out unseen.
    expect(read).toBeGreaterThanOrEqual(5);
  });

  it("finds every event and every table, with their fields and columns", () => {
    const events = index.elements.filter(
      (element): element is IndexedEvent => element.kind === "event",
    );
    const tables = index.elements.filter(
      (element): element is IndexedTable => element.kind === "table",
    );

    for (const definition of documents.events) {
      const event = events.find((candidate) => candidate.name === definition.id);
      expect(event, definition.id).toBeDefined();
      expect(event?.fields.toSorted()).toEqual(Object.keys(definition.payload ?? {}).toSorted());
    }
    for (const definition of documents.tables) {
      const table = tables.find((candidate) => candidate.name === definition.id);
      expect(table, definition.id).toBeDefined();
      expect(table?.columns.map((column) => column.name)).toEqual(
        expect.arrayContaining(Object.keys(definition.columns ?? {})),
      );
    }
  });
});
