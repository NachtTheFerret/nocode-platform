import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { SyntaxNode } from "@lezer/common";
import { formatFiles, generate } from "@repo/generator";
import { describe, expect, it } from "vitest";

import { applyChanges, type Edit, editWorkflow, type NewPart, type PartPlace } from "./edit";
import { kindOfPath, readFile } from "./read-file";
import { children, findAll, parseErrors, Source } from "./syntax";
import { demoFiles, generatorDocuments } from "./test-corpus";
import type { IndexedWorkflow, OutlineNode } from "./types";
import { walkOutline } from "./workflow";

// The round trip of the writer (ADR 0019, revised 2026-11-25), on every workflow of the demo
// written by hand and of the generator's fixtures: each part has a setting changed, is renamed,
// removed, has a part added after it, and first in each of its blocks; each workflow has parts
// added first and last in run, a step and a wait. Read again, the outline holds that change and
// nothing else, whole nodes compared, places aside; the file is as the formatter leaves it, and
// parses as it did.

const ROOT_CONFIG = readFileSync(join(import.meta.dirname, "../../../.oxfmtrc.json"), "utf8");
const BASE_CONFIG = readFileSync(
  join(import.meta.dirname, "../../generator/base/.oxfmtrc.json"),
  "utf8",
);

interface Corpus {
  path: string;
  text: string;
  /** The configuration of the formatter the file is kept by. */
  config: string;
}

const demo: Corpus[] = demoFiles()
  .filter((file) => kindOfPath(file.path) === "workflow")
  .map((file) => ({ ...file, config: ROOT_CONFIG }));

// What the generator writes, formatted as a project has it.
const generated: Corpus[] = (
  await formatFiles([
    { path: ".oxfmtrc.json", content: BASE_CONFIG },
    ...generate(generatorDocuments()).files.filter((file) => kindOfPath(file.path) === "workflow"),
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

const errorsIn = (text: string) => parseErrors(new Source(text));

const workflowsOf = (path: string, text: string) =>
  readFile(path, text).elements.filter(
    (element): element is IndexedWorkflow => element.kind === "workflow",
  );

/** What a node holds or where it is: everything else of it is its settings. */
const PLACES_AND_PARTS = new Set([
  "at",
  "method",
  "undo",
  "body",
  "try",
  "catch",
  "finally",
  "checks",
  "whenTrue",
  "whenFalse",
]);

/** The settings of a node, in the order of their names: all of it but its place and its parts. */
function settingsOf(node: OutlineNode, omit: readonly string[]) {
  const settings = Object.entries(node)
    .filter(([name, value]) => value !== undefined && !PLACES_AND_PARTS.has(name))
    .filter(([name]) => !omit.includes(name))
    .toSorted(([a], [b]) => a.localeCompare(b));
  // A place inside a setting (where an HTTP step's call is) is a place too.
  return JSON.stringify(Object.fromEntries(settings), (key, value: unknown) =>
    key === "at" ? undefined : value,
  );
}

/**
 * An outline by its shape, places aside: each part with all its settings (but those `omit`
 * names), what it holds, blocks of code that follow each other as one, and a block whose parts
 * are all code as code (as the reader reads it).
 */
type Shape = string | { kind: string; head: string; parts: Shape[][] };

function shapeOf(nodes: OutlineNode[], omit: readonly string[] = []): Shape[] {
  const inner = (list: OutlineNode[]) => shapeOf(list, omit);
  return normalize(
    nodes.map((node): Shape => {
      if (node.kind === "code") return "code";
      const head = settingsOf(node, omit);
      const shape = (parts: Shape[][]) => ({ kind: node.kind, head, parts });
      switch (node.kind) {
        case "step":
          return shape([inner(node.undo)]);
        case "group":
        case "for":
          return shape([inner(node.body)]);
        case "try":
          return shape([inner(node.try), inner(node.catch), inner(node.finally)]);
        case "if":
          return shape([inner(node.checks), inner(node.whenTrue), inner(node.whenFalse)]);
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
      const { kind, head, parts } = shape;
      const inner = parts.map(normalize);
      const all = inner.slice(kind === "if" ? 1 : 0).flat();
      const plain =
        (kind === "if" || kind === "for" || kind === "try") &&
        (kind !== "if" || (inner[0]?.length ?? 0) === 0) &&
        all.length > 0 &&
        all.every((item) => item === "code");
      current = plain ? "code" : { kind, head, parts: inner };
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

/** A node with what it holds made again by `map`. */
function withParts(node: OutlineNode, map: (nodes: OutlineNode[]) => OutlineNode[]): OutlineNode {
  switch (node.kind) {
    case "step":
      return { ...node, undo: map(node.undo) };
    case "group":
    case "for":
      return { ...node, body: map(node.body) };
    case "try":
      return { ...node, try: map(node.try), catch: map(node.catch), finally: map(node.finally) };
    case "if":
      return {
        ...node,
        checks: map(node.checks),
        whenTrue: map(node.whenTrue),
        whenFalse: map(node.whenFalse),
      };
    default:
      return node;
  }
}

/** The outline with each node (as read, at any depth) made into what `change` gives for it. */
function mapOutline(
  nodes: OutlineNode[],
  change: (node: OutlineNode) => OutlineNode[],
): OutlineNode[] {
  return nodes.flatMap((node) =>
    change(node).map((changed) => withParts(changed, (inner) => mapOutline(inner, change))),
  );
}

/** Every node of an outline, at any depth, in the order of its code. */
function allOf(outline: OutlineNode[]) {
  const nodes: OutlineNode[] = [];
  walkOutline(outline, (node) => nodes.push(node));
  return nodes;
}

/** The full key of the one node an edit added: none of the outline before had it. */
function addedKey(before: OutlineNode[], after: OutlineNode[], key: string) {
  const keysOf = (outline: OutlineNode[]) =>
    allOf(outline).flatMap((node) => ("key" in node && node.key === key ? [node.fullKey] : []));
  const old = keysOf(before);
  return keysOf(after).find((fullKey) => !old.includes(fullKey)) ?? key;
}

/** The names a file binds at its top: what it imports, and declares. */
function boundIn(text: string) {
  const source = new Source(text);
  const names = new Set<string>();
  for (const statement of children(source.top)) {
    const node =
      statement.name === "ExportDeclaration"
        ? (children(statement).find((child) => child.name.endsWith("Declaration")) ?? statement)
        : statement;
    const definitions =
      node.name === "ImportDeclaration"
        ? findAll(node, (child) => child.name === "VariableDefinition")
        : node.getChildren("VariableDefinition");
    for (const definition of definitions) names.add(source.of(definition));
  }
  return names;
}

/** The names a file reads: `x`, and the shorthand `{ x }`. */
function readIn(text: string) {
  const source = new Source(text);
  const reads = (node: SyntaxNode) =>
    node.name === "VariableName" ||
    (node.name === "PropertyDefinition" &&
      node.parent?.name === "Property" &&
      node.parent.parent?.name === "ObjectExpression" &&
      children(node.parent).length === 1);
  return new Set(findAll(source.top, reads).map((node) => source.of(node)));
}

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

const NOWHERE = { from: 0, to: 0, line: 0, endLine: 0 };
const SETTLE: NewPart = { kind: "sleep", key: "settle", duration: "5s" };

/** The sleep the round trip adds, with the full key the engine gives it there. */
const settle = (fullKey: string): OutlineNode => ({
  kind: "sleep",
  key: "settle",
  fullKey,
  at: NOWHERE,
  duration: "5s",
});

/** The branches a part holds others in, as the drawer offers them. */
function branchesOf(node: OutlineNode): (Extract<PartPlace, { first: number }>["branch"] | null)[] {
  switch (node.kind) {
    case "group":
    case "for":
      return [null];
    case "try":
      return ["try", "catch", "finally"];
    case "if":
      return ["then", "else"];
    default:
      return [];
  }
}

/** A node with a part first in one of its branches. */
function withFirst(
  node: OutlineNode,
  branch: string | null | undefined,
  added: OutlineNode,
): OutlineNode {
  switch (node.kind) {
    case "group":
    case "for":
      return { ...node, body: [added, ...node.body] };
    case "try":
      return branch === "catch"
        ? { ...node, catch: [added, ...node.catch] }
        : branch === "finally"
          ? { ...node, finally: [added, ...node.finally] }
          : { ...node, try: [added, ...node.try] };
    case "if":
      return branch === "else"
        ? { ...node, whenFalse: [added, ...node.whenFalse] }
        : { ...node, whenTrue: [added, ...node.whenTrue] };
    default:
      return node;
  }
}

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
          // The step, and every other call of its method: the setting is that of the method.
          const expected = mapOutline(workflow.outline, (node) => {
            const changed =
              node.kind === "step" &&
              (part.method ? node.method?.from === part.method.from : node === part);
            if (!changed) return [node];
            const { attempts: _attempts, ...asCode } = node.asCode ?? {};
            return [
              {
                ...node,
                attempts: 7,
                asCode: Object.keys(asCode).length > 0 ? asCode : undefined,
              },
            ];
          });
          expect(shapeOf(after.outline), `${file.path} ${part.key}`).toEqual(shapeOf(expected));
          // In a decorator, the writer already writes it as the formatter would.
          if (part.method) expect(result.raw, `${file.path} ${part.key}`).toBe(result.text);
          edits += 1;
        }
      }
    }
    expect(edits).toBeGreaterThan(10);
  });

  it("writes each value it reads, and nothing else", async () => {
    let edits = 0;
    const fixed = { kind: "fixed", code: '"x"', fixed: "x" } as const;
    for (const file of corpus) {
      for (const [index, workflow] of workflowsOf(file.path, file.text).entries()) {
        for (const part of partsOf(workflow.outline)) {
          let edit: Edit | undefined;
          let changed: (node: OutlineNode) => OutlineNode | undefined = () => undefined;
          if (part.kind === "if" && part.test) {
            edit = { kind: "condition", at: part.at.from, value: { fixed: true } };
            changed = (node) =>
              node === part
                ? {
                    ...part,
                    condition: "true",
                    test: { kind: "fixed", code: "true", fixed: true },
                    checks: [],
                  }
                : undefined;
          } else if (
            (part.kind === "emit" && part.payload && "fields" in part.payload) ||
            (part.kind === "wait" && part.match && "fields" in part.match)
          ) {
            const fields = part.kind === "emit" ? part.payload : part.match;
            const first = fields && "fields" in fields ? fields.fields[0] : undefined;
            if (!first) continue;
            const where = part.kind === "emit" ? "payload" : "match";
            edit = {
              kind: "field",
              at: part.at.from,
              in: where,
              name: first.name,
              value: { fixed: "x" },
            };
            changed = (node) => {
              if (node !== part || !fields || !("fields" in fields)) return undefined;
              const set = {
                fields: fields.fields.map((field) =>
                  field === first ? { name: field.name, value: fixed } : field,
                ),
              };
              return { ...part, [where]: set } as OutlineNode;
            };
          } else if (part.kind === "step" && part.request && !part.calls) {
            edit = { kind: "request", at: part.at.from, method: "PATCH" };
            const same = (node: OutlineNode) =>
              node.kind === "step" &&
              (part.method ? node.method?.from === part.method.from : node === part);
            changed = (node) =>
              same(node) && node.kind === "step" && node.request
                ? {
                    ...node,
                    detail: node.request.method
                      ? node.detail?.replace(/^\S+/, "PATCH")
                      : `PATCH ${node.detail ?? ""}`.trim(),
                    request: { ...node.request, method: "PATCH" },
                  }
                : undefined;
          }
          // A return holds its value as text: one that gives the part changes with it.
          const inReturn = partsOf(workflow.outline).some(
            (node) =>
              node.kind === "return" && node.at.from <= part.at.from && part.at.to <= node.at.to,
          );
          if (!edit || inReturn) continue;
          const where = `${file.path} ${JSON.stringify(edit)}`;
          const result = await apply(file, edit);
          if (result.refused !== undefined) {
            // A request written in code, or an option shorthand: the code view changes them.
            expect(result.refused, where).toMatch(/vue Code|telle quelle/);
            continue;
          }
          const after = workflowsOf(file.path, result.text as string)[index] as IndexedWorkflow;
          const expected = mapOutline(workflow.outline, (node) => [changed(node) ?? node]);
          expect(shapeOf(after.outline), where).toEqual(shapeOf(expected));
          edits += 1;
        }
      }
    }
    expect(edits).toBeGreaterThan(10);
  });

  it("removes each part it can, and nothing else, every name it leaves still bound", async () => {
    let removed = 0;
    const bound = boundIn;
    for (const file of corpus) {
      const before = bound(file.text);
      for (const [index, workflow] of workflowsOf(file.path, file.text).entries()) {
        for (const part of partsOf(workflow.outline)) {
          if (part.kind === "code") continue;
          const result = await apply(file, { kind: "remove", at: part.at.from });
          if (result.refused !== undefined) {
            expect(result.refused).toMatch(/sert plus loin|dans une autre expression/);
            continue;
          }
          const text = result.text as string;
          const after = workflowsOf(file.path, text)[index] as IndexedWorkflow;
          const where = `${file.path} ${part.kind}@${part.at.line}`;
          // Keys of a block may be numbered again once a part goes: they are compared alone.
          expect(shapeOf(after.outline, ["fullKey"]), where).toEqual(
            shapeOf(
              mapOutline(workflow.outline, (node) => (node === part ? [] : [node])),
              ["fullKey"],
            ),
          );
          const still = bound(text);
          const lost = [...readIn(text)].filter((name) => before.has(name) && !still.has(name));
          expect(lost, where).toEqual([]);
          removed += 1;
        }
      }
    }
    expect(removed).toBeGreaterThan(10);
  });

  it("renames each part with a name, and nothing else", async () => {
    let renamed = 0;
    const keysOf = (outline: OutlineNode[]) =>
      allOf(outline).flatMap((node) => ("key" in node ? [node.key] : []));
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
          // The part, and every other call of its method; the keys under it follow its own.
          const isRenamed = (node: OutlineNode) =>
            node === part ||
            (part.kind === "step" &&
              part.method !== undefined &&
              node.kind === "step" &&
              node.method?.from === part.method.from);
          const expectedKeys = allOf(workflow.outline).flatMap((node) =>
            "key" in node ? [isRenamed(node) ? name : node.key] : [],
          );
          const where = `${file.path} ${part.key}`;
          expect(keysOf(after.outline), where).toEqual(expectedKeys);
          // A return's value is its code as written: a part it returns says its new name there.
          const names = ["key", "fullKey", "value"];
          expect(shapeOf(after.outline, names), where).toEqual(shapeOf(workflow.outline, names));
          renamed += 1;
        }
      }
    }
    expect(renamed).toBeGreaterThan(10);
  });

  it("adds a sleep after each part, as the formatter writes it, and nothing else", async () => {
    let added = 0;
    for (const file of corpus) {
      for (const [index, workflow] of workflowsOf(file.path, file.text).entries()) {
        for (const part of partsOf(workflow.outline)) {
          const result = await apply(file, {
            kind: "insert",
            place: { after: part.at.from },
            part: SETTLE,
          });
          const where = `${file.path} after ${part.kind}@${part.at.line}`;
          if (result.refused !== undefined) {
            expect(result.refused, where).toMatch(
              /dans une autre expression|est une expression|Rien ne s'exécute après/,
            );
            // Nothing runs after what ends its block: only that is refused for it.
            if (part.kind === "return" || part.kind === "fail") {
              expect(result.refused, where).toMatch(/Rien ne s'exécute après/);
            }
            continue;
          }
          expect(part.kind, where).not.toMatch(/^(return|fail)$/);
          const after = workflowsOf(file.path, result.text as string)[index] as IndexedWorkflow;
          const sleep = settle(addedKey(workflow.outline, after.outline, "settle"));
          expect(shapeOf(after.outline), where).toEqual(
            shapeOf(
              mapOutline(workflow.outline, (node) => (node === part ? [node, sleep] : [node])),
            ),
          );
          expect(result.raw, where).toBe(result.text);
          added += 1;
        }
      }
    }
    expect(added).toBeGreaterThan(10);
  });

  it("adds a sleep first in each block of each part, as the formatter writes it", async () => {
    let added = 0;
    for (const file of corpus) {
      for (const [index, workflow] of workflowsOf(file.path, file.text).entries()) {
        for (const part of partsOf(workflow.outline)) {
          for (const branch of branchesOf(part)) {
            const result = await apply(file, {
              kind: "insert",
              place: { first: part.at.from, ...(branch === null ? {} : { branch }) },
              part: SETTLE,
            });
            const where = `${file.path} first in ${part.kind}@${part.at.line} ${branch}`;
            if (result.refused !== undefined) {
              expect(result.refused, where).toMatch(/n'a pas de bloc|est une expression|autre Si/);
              continue;
            }
            const after = workflowsOf(file.path, result.text as string)[index] as IndexedWorkflow;
            const sleep = settle(addedKey(workflow.outline, after.outline, "settle"));
            expect(shapeOf(after.outline), where).toEqual(
              shapeOf(
                mapOutline(workflow.outline, (node) =>
                  node === part ? [withFirst(node, branch, sleep)] : [node],
                ),
              ),
            );
            expect(result.raw, where).toBe(result.text);
            added += 1;
          }
        }
      }
    }
    expect(added).toBeGreaterThan(10);
  });

  it("adds a sleep first and last in run, at the indentation of the file", async () => {
    for (const file of corpus) {
      const workflows = workflowsOf(file.path, file.text);
      const [workflow] = workflows;
      if (!workflow) continue;
      for (const place of [{ first: "run" }, { last: "run" }] as const) {
        const result = await apply(file, { kind: "insert", place, part: SETTLE });
        const where = `${file.path} ${JSON.stringify(place)}`;
        expect(result.refused, where).toBeUndefined();
        expect(result.raw, where).toBe(result.text);
        const outline = (workflowsOf(file.path, result.text as string)[0] as IndexedWorkflow)
          .outline;
        const at = outline.findIndex((node) => node.kind === "sleep" && node.key === "settle");
        const added = outline[at] as OutlineNode;
        // Without it, the outline is as it was.
        expect(shapeOf(outline.filter((node) => node !== added)), where).toEqual(
          shapeOf(workflow.outline),
        );
        if ("first" in place) {
          expect(at, where).toBe(0);
          continue;
        }
        // Last: only the answer or the failure that ends run comes after it, and what it calls.
        const end = outline.slice(at + 1).find((node) => node.kind !== "code");
        const ending = outline.slice(at + 1).find((node) => /^(return|fail)$/.test(node.kind));
        if (end) {
          expect(ending, where).toBeDefined();
          expect(end.at.from, where).toBeGreaterThanOrEqual((ending as OutlineNode).at.from);
        }
      }
    }
  });

  it("adds a step, an HTTP step and a wait on a new event to each workflow of a class", async () => {
    let added = 0;
    const event = { local: "addedEvent", from: "#src/added/events/added.event" };
    for (const file of corpus) {
      for (const [index, workflow] of workflowsOf(file.path, file.text).entries()) {
        const anchor = partsOf(workflow.outline).find(
          (node) => node.kind === "step" && node.method !== undefined,
        );
        if (!anchor) continue;
        const parts: [NewPart, (fullKey: string) => OutlineNode][] = [
          [
            { kind: "step", name: "addedStep", does: "code" },
            (fullKey) => ({
              kind: "step",
              key: "addedStep",
              fullKey,
              at: NOWHERE,
              does: "code",
              undo: [],
            }),
          ],
          [
            {
              kind: "step",
              name: "addedStep",
              does: "http",
              method: "GET",
              url: "https://example.test/ping",
            },
            (fullKey) => ({
              kind: "step",
              key: "addedStep",
              fullKey,
              at: NOWHERE,
              does: "http",
              detail: "GET https://example.test/ping",
              request: {
                at: NOWHERE,
                method: "GET",
                url: {
                  kind: "fixed",
                  code: '"https://example.test/ping"',
                  fixed: "https://example.test/ping",
                },
              },
              undo: [],
            }),
          ],
          [
            { kind: "wait", key: "addedWait", event, timeout: "1d" },
            (fullKey) => ({
              kind: "wait",
              key: "addedWait",
              fullKey,
              at: NOWHERE,
              reference: event,
              timeout: "1d",
            }),
          ],
        ];
        for (const [part, node] of parts) {
          const result = await apply(file, {
            kind: "insert",
            place: { after: anchor.at.from },
            part,
          });
          const where = `${file.path} ${part.kind} after ${"key" in anchor ? anchor.key : ""}`;
          if (result.refused !== undefined) {
            expect(result.refused, where).toMatch(/dans une autre expression/);
            continue;
          }
          const text = result.text as string;
          const after = workflowsOf(file.path, text)[index] as IndexedWorkflow;
          const key = part.kind === "wait" ? part.key : part.kind === "step" ? part.name : "";
          const expected = node(addedKey(workflow.outline, after.outline, key));
          expect(shapeOf(after.outline), where).toEqual(
            shapeOf(
              mapOutline(workflow.outline, (one) => (one === anchor ? [one, expected] : [one])),
            ),
          );
          if (part.kind === "step") expect(text, where).toContain("  async addedStep() {");
          else expect(text, where).toContain('from "#src/added/events/added.event";');
          added += 1;
        }
      }
    }
    expect(added).toBeGreaterThan(5);
  });
});
