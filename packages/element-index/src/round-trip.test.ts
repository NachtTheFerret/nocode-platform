import { readFileSync } from "node:fs";
import { join } from "node:path";

import { generate, readDefinition } from "@repo/generator";
import { describe, expect, it } from "vitest";

import { indexProject } from "./index";
import type { IndexedEvent, IndexedTable, IndexedWorkflow, OutlineNode } from "./types";

// The reader reads what the generator writes: every fixture of the generator is generated, then
// read back, and what the reader finds must be what the definition says.

// The documents are loose JSON here, as in the generator's tests.
type Json = any;

const FIXTURES = join(import.meta.dirname, "../../generator/fixtures");
const BOUTIQUE = join(import.meta.dirname, "../../definition/src/fixtures/boutique");

/** The boutique, the operations and the app shipping, as check-project puts them together. */
function fixtures(): Json {
  const boutique = readDefinition(BOUTIQUE).documents as Json;
  const operations = readDefinition(join(FIXTURES, "operations")).documents as Json;
  const both = (kind: string) => [...boutique[kind], ...operations[kind]];
  return {
    project: boutique.project,
    apps: [...both("apps"), JSON.parse(readFileSync(join(FIXTURES, "shipping.json"), "utf8"))],
    tables: both("tables"),
    events: both("events"),
    workflows: both("workflows"),
    blocks: both("blocks"),
  };
}

const documents = fixtures();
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
