import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { formatFiles, generate, readDefinition } from "@repo/generator";
import { describe, expect, it } from "vitest";

import { applyChanges, type Edit, editWorkflow } from "./edit";
import { kindOfPath, readFile } from "./read-file";
import { Source } from "./syntax";
import type { IndexedWorkflow, OutlineNode } from "./types";

// The round trip of the writer (ADR 0019, revised 2026-11-25), on every workflow of the demo
// written by hand and of the generator's fixtures: each part has a setting changed, is removed and
// has a part added after it. Read again, the outline holds that change and nothing else; the file
// is as the formatter leaves it, and parses as it did.

// The documents are loose JSON here, as in the generator's tests.
type Json = any;

const DEMO = join(import.meta.dirname, "../fixtures/demo");
const ROOT_CONFIG = readFileSync(join(import.meta.dirname, "../../../.oxfmtrc.json"), "utf8");
const BASE_CONFIG = readFileSync(
  join(import.meta.dirname, "../../generator/base/.oxfmtrc.json"),
  "utf8",
);

const walk = (folder: string): string[] =>
  readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

/** The boutique, the operations and the app shipping, as check-project puts them together. */
function generatorFixtures(): Json {
  const fixtures = join(import.meta.dirname, "../../generator/fixtures");
  const boutique = readDefinition(
    join(import.meta.dirname, "../../definition/src/fixtures/boutique"),
  ).documents as Json;
  const operations = readDefinition(join(fixtures, "operations")).documents as Json;
  const both = (kind: string) => [...boutique[kind], ...operations[kind]];
  return {
    project: boutique.project,
    apps: [...both("apps"), JSON.parse(readFileSync(join(fixtures, "shipping.json"), "utf8"))],
    tables: both("tables"),
    events: both("events"),
    workflows: both("workflows"),
    blocks: both("blocks"),
  };
}

interface Corpus {
  path: string;
  text: string;
  /** The configuration of the formatter the file is kept by. */
  config: string;
}

const demo: Corpus[] = walk(DEMO)
  .map((path) => relative(DEMO, path).replaceAll("\\", "/"))
  .filter((path) => kindOfPath(path) === "workflow")
  .map((path) => ({ path, text: readFileSync(join(DEMO, path), "utf8"), config: ROOT_CONFIG }));

// What the generator writes, formatted as a project has it.
const generated: Corpus[] = (
  await formatFiles([
    { path: ".oxfmtrc.json", content: BASE_CONFIG },
    ...generate(generatorFixtures()).files.filter((file) => kindOfPath(file.path) === "workflow"),
  ])
)
  .filter((file) => file.path !== ".oxfmtrc.json")
  .map((file) => ({ path: file.path, text: file.content, config: BASE_CONFIG }));

/** The file as the formatter leaves it, as the API gives it back to the editor after an edit. */
const formatted = async (file: Corpus, text: string) => {
  const [, result] = await formatFiles([
    { path: ".oxfmtrc.json", content: file.config },
    { path: file.path, content: text },
  ]);
  return result?.content ?? "";
};

/** The nodes the parser could not read: an edit leaves as many as there were. */
const errorsIn = (text: string) => {
  let count = 0;
  new Source(text).top.cursor().iterate((node) => {
    if (node.type.isError) count += 1;
  });
  return count;
};

const workflowsOf = (path: string, text: string) =>
  readFile(path, text).elements.filter(
    (element): element is IndexedWorkflow => element.kind === "workflow",
  );

/**
 * An outline by its shape, places aside: the kind and key of each part, what it holds, blocks of
 * code that follow each other as one, and a block whose parts are all code as code (as the reader
 * reads it).
 */
type Shape = string | { head: string; parts: Shape[][] };

function shapeOf(nodes: OutlineNode[]): Shape[] {
  return normalize(
    nodes.map((node): Shape => {
      const head = `${node.kind}${"key" in node ? `:${node.key}` : ""}`;
      switch (node.kind) {
        case "group":
        case "for":
          return { head, parts: [shapeOf(node.body)] };
        case "try":
          return { head, parts: [shapeOf(node.try), shapeOf(node.catch), shapeOf(node.finally)] };
        case "if":
          return {
            head,
            parts: [shapeOf(node.checks), shapeOf(node.whenTrue), shapeOf(node.whenFalse)],
          };
        default:
          return head;
      }
    }),
  );
}

function normalize(shapes: Shape[]): Shape[] {
  const result: Shape[] = [];
  for (const shape of shapes) {
    let current = shape;
    if (typeof shape !== "string") {
      const { head, parts } = shape;
      const kind = head.split(":")[0];
      const inner = parts.map(normalize);
      const all = inner.slice(kind === "if" ? 1 : 0).flat();
      const plain =
        (kind === "if" || kind === "for" || kind === "try") &&
        (kind !== "if" || (inner[0]?.length ?? 0) === 0) &&
        all.length > 0 &&
        all.every((item) => item === "code");
      current = plain ? "code" : { head, parts: inner };
    }
    if (current === "code" && result.at(-1) === "code") continue;
    result.push(current);
  }
  return result;
}

/** The parts of an outline that are statements of their block: what undoes a step aside. */
function partsOf(nodes: OutlineNode[]): OutlineNode[] {
  return nodes.flatMap((node) => {
    switch (node.kind) {
      case "group":
      case "for":
        return [node, ...partsOf(node.body)];
      case "try":
        return [node, ...partsOf(node.try), ...partsOf(node.catch), ...partsOf(node.finally)];
      case "if":
        return [node, ...partsOf(node.whenTrue), ...partsOf(node.whenFalse)];
      default:
        return [node];
    }
  });
}

/** The outline without one part. */
function without(nodes: OutlineNode[], gone: OutlineNode): OutlineNode[] {
  return nodes
    .filter((node) => node !== gone)
    .map((node) => {
      switch (node.kind) {
        case "group":
        case "for":
          return { ...node, body: without(node.body, gone) };
        case "try":
          return {
            ...node,
            try: without(node.try, gone),
            catch: without(node.catch, gone),
            finally: without(node.finally, gone),
          };
        case "if":
          return {
            ...node,
            whenTrue: without(node.whenTrue, gone),
            whenFalse: without(node.whenFalse, gone),
          };
        default:
          return node;
      }
    });
}

/** The outline with a part after another. */
function withAfter(nodes: OutlineNode[], anchor: OutlineNode, added: OutlineNode): OutlineNode[] {
  return nodes.flatMap((node): OutlineNode[] => {
    const inner = (() => {
      switch (node.kind) {
        case "group":
        case "for":
          return { ...node, body: withAfter(node.body, anchor, added) };
        case "try":
          return {
            ...node,
            try: withAfter(node.try, anchor, added),
            catch: withAfter(node.catch, anchor, added),
            finally: withAfter(node.finally, anchor, added),
          };
        case "if":
          return {
            ...node,
            whenTrue: withAfter(node.whenTrue, anchor, added),
            whenFalse: withAfter(node.whenFalse, anchor, added),
          };
        default:
          return node;
      }
    })();
    return node === anchor ? [inner, added] : [inner];
  });
}

/** Makes an edit, and checks what any edit must leave: a formatted file that parses as before. */
/**
 * Makes an edit as the editor does: the writer's changes, then the formatter. What the writer
 * writes parses as the file did; `raw` is it before the formatter.
 */
async function apply(file: Corpus, edit: Edit) {
  const result = editWorkflow(file.path, file.text, edit);
  if ("refused" in result) return { refused: result.refused };
  const raw = applyChanges(file.text, result.changes);
  expect(errorsIn(raw), `${file.path}: ${JSON.stringify(edit)}`).toBe(errorsIn(file.text));
  return { raw, text: await formatted(file, raw) };
}

const SLEEP: OutlineNode = {
  kind: "sleep",
  key: "settle",
  fullKey: "settle",
  at: { from: 0, to: 0, line: 0, endLine: 0 },
};

describe.each([
  ["the demo written by hand", demo],
  ["what the generator writes", generated],
])("the writer on %s", (_name, corpus) => {
  it("reads a corpus that is formatted, with workflows to edit", async () => {
    expect(corpus.length).toBeGreaterThan(5);
    for (const file of corpus) expect(await formatted(file, file.text)).toBe(file.text);
  });

  it("changes the attempts of each step, and nothing else", async () => {
    let edits = 0;
    for (const file of corpus) {
      for (const [index, workflow] of workflowsOf(file.path, file.text).entries()) {
        for (const part of partsOf(workflow.outline)) {
          if (part.kind !== "step" || part.calls) continue;
          const result = await apply(file, { kind: "attempts", at: part.at.from, attempts: 7 });
          expect(result.refused, `${file.path} ${part.key}`).toBeUndefined();
          const after = workflowsOf(file.path, result.text as string)[index] as IndexedWorkflow;
          expect(shapeOf(after.outline)).toEqual(shapeOf(workflow.outline));
          const changed = partsOf(after.outline).find(
            (node) => node.kind === "step" && node.fullKey === part.fullKey,
          );
          expect(changed, `${file.path} ${part.key}`).toMatchObject({ attempts: 7 });
          // In a decorator, the writer already writes it as the formatter would.
          if (part.method) expect(result.raw, `${file.path} ${part.key}`).toBe(result.text);
          edits += 1;
        }
      }
    }
    expect(edits).toBeGreaterThan(10);
  });

  it("removes each part it can, and nothing else; what it refuses, it says why", async () => {
    let removed = 0;
    for (const file of corpus) {
      for (const [index, workflow] of workflowsOf(file.path, file.text).entries()) {
        for (const part of partsOf(workflow.outline)) {
          if (part.kind === "code") continue;
          const result = await apply(file, { kind: "remove", at: part.at.from });
          if (result.refused !== undefined) {
            expect(result.refused).toMatch(/sert plus loin|dans une autre expression/);
            continue;
          }
          const after = workflowsOf(file.path, result.text as string)[index] as IndexedWorkflow;
          expect(shapeOf(after.outline), `${file.path} ${part.kind}@${part.at.line}`).toEqual(
            shapeOf(without(workflow.outline, part)),
          );
          removed += 1;
        }
      }
    }
    expect(removed).toBeGreaterThan(10);
  });

  it("renames each part with a name, and nothing else", async () => {
    let renamed = 0;
    const keysOf = (outline: OutlineNode[]) =>
      partsOf(outline).flatMap((node) => ("key" in node ? [node.key] : []));
    /** The shape with the names aside: a rename changes names only. */
    const unnamed = (outline: OutlineNode[]) =>
      JSON.stringify(shapeOf(outline)).replaceAll(/"(step|sleep|wait|group):[^"]*"/g, '"$1"');
    for (const file of corpus) {
      for (const [index, workflow] of workflowsOf(file.path, file.text).entries()) {
        for (const part of partsOf(workflow.outline)) {
          if (!("key" in part)) continue;
          const name = `${part.key.replaceAll(/\W/g, "")}Renamed`;
          const result = await apply(file, { kind: "rename", at: part.at.from, name });
          if (result.refused !== undefined) {
            expect(result.refused).toMatch(/fonction|écrite telle quelle|clé à elle/);
            continue;
          }
          const after = workflowsOf(file.path, result.text as string)[index] as IndexedWorkflow;
          expect(unnamed(after.outline), `${file.path} ${part.key}`).toBe(
            unnamed(workflow.outline),
          );
          expect(keysOf(after.outline), `${file.path} ${part.key}`).toContain(name);
          renamed += 1;
        }
      }
    }
    expect(renamed).toBeGreaterThan(10);
  });

  it("adds a sleep after each part, and nothing else", async () => {
    let added = 0;
    for (const file of corpus) {
      for (const [index, workflow] of workflowsOf(file.path, file.text).entries()) {
        for (const part of partsOf(workflow.outline)) {
          const result = await apply(file, {
            kind: "insert",
            place: { after: part.at.from },
            part: { kind: "sleep", key: "settle", duration: "5s" },
          });
          if (result.refused !== undefined) {
            expect(result.refused).toMatch(/dans une autre expression|est une expression/);
            continue;
          }
          const after = workflowsOf(file.path, result.text as string)[index] as IndexedWorkflow;
          expect(shapeOf(after.outline), `${file.path} after ${part.kind}@${part.at.line}`).toEqual(
            shapeOf(withAfter(workflow.outline, part, SLEEP)),
          );
          added += 1;
        }
      }
    }
    expect(added).toBeGreaterThan(10);
  });
});
