import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { SyntaxNode } from "@lezer/common";
import { formatFiles, generate } from "@repo/generator";
import { describe, expect, it } from "vitest";

import {
  applyChanges,
  type Edit,
  editWorkflow,
  type FieldsIn,
  type NewPart,
  type PartPlace,
  type ValueInput,
} from "./edit";
import { kindOfPath, readFile } from "./read-file";
import { children, findAll, parseErrors, Source } from "./syntax";
import { demoFiles, generatorDocuments } from "./test-corpus";
import type { Fields, IndexedWorkflow, OutlineNode, Value, ValueField } from "./types";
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
/** What an HTTP workflow, which runs in the request, answers a pause or a wait. */
const IN_THE_REQUEST = /^Un workflow HTTP s'exécute dans la requête/;

/** A pause added to an HTTP workflow: refused, for where it goes or else for being a pause. */
function refusedInHttp(refused: string | undefined, where: string) {
  expect(refused, where).toBeDefined();
  if (
    !/Rien ne s'exécute après|autre Si|n'a pas de bloc|est une expression|dans une autre expression/.test(
      refused!,
    )
  ) {
    expect(refused, where).toMatch(IN_THE_REQUEST);
  }
}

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

/** Why the writer leaves a value that calls a step to the code view: the step would go with it. */
const CALLS_A_STEP = [
  "Cette condition appelle une étape : modifiez-la dans la vue Code.",
  "Cette valeur appelle une étape : modifiez-la dans la vue Code.",
];

/** Why the writer may leave a value to the code view: never a failure of its own. */
const EXPECTED_REFUSALS = [
  ...CALLS_A_STEP,
  "Ces données ne sont pas écrites champ par champ : modifiez-les dans la vue Code.",
  "Cette correspondance n'est pas écrite champ par champ : modifiez-la dans la vue Code.",
  "Ces en-têtes ne sont pas écrits champ par champ : modifiez-les dans la vue Code.",
  "Ce corps n'est pas écrit champ par champ : modifiez-le dans la vue Code.",
  "Cette requête n'est pas écrite option par option : modifiez-la dans la vue Code.",
];

/** How the drawer names a part: the step that undoes another by `undo`, at the place of that one. */
type Address = { at: number; undo?: true };

/** Every part of an outline, at any depth, what undoes a step and the checks of an if included. */
function valuedParts(outline: OutlineNode[]) {
  const undoing = new Set<OutlineNode>();
  const found: { node: OutlineNode; address: Address }[] = [];
  walkOutline(outline, (node) => {
    if (node.kind === "step") {
      for (const one of node.undo) if (one.at.from === node.at.from) undoing.add(one);
    }
    const address: Address = undoing.has(node)
      ? { at: node.at.from, undo: true }
      : { at: node.at.from };
    found.push({ node, address });
  });
  return found;
}

/** A value given back to the writer as the reader read it. */
const inputOf = (value: Value): ValueInput =>
  value.kind === "reference"
    ? { reference: value.code }
    : value.kind === "fixed"
      ? { fixed: value.fixed }
      : { expression: value.code };

/** The objects of a part written field by field. */
function fieldsIn(node: OutlineNode) {
  const found: { in: FieldsIn; fields: ValueField[] }[] = [];
  const add = (where: FieldsIn, object: Fields | { value: Value } | undefined) => {
    if (object && "fields" in object) found.push({ in: where, fields: object.fields });
  };
  if (node.kind === "emit") add("payload", node.payload);
  if (node.kind === "wait") add("match", node.match);
  if (node.kind === "step" && node.request && !node.calls) {
    add("headers", node.request.headers);
    add("body", node.request.body);
  }
  return found;
}

/**
 * Whether a value of `node` was already written: a step written as a method sends the request of
 * its method from each of its calls.
 */
function firstTime(node: OutlineNode, what: string, done: Set<string>) {
  const key = `${node.kind === "step" && node.request ? node.request.at.from : node.at.from} ${what}`;
  if (done.has(key)) return false;
  done.add(key);
  return true;
}

/** Each value of a part, given back as it was read. */
function identityEdits(node: OutlineNode, address: Address, done: Set<string>) {
  const edits: { edit: Edit; what: string; value?: Value }[] = [];
  if (node.kind === "if" && node.test) {
    edits.push({
      edit: { kind: "condition", ...address, value: inputOf(node.test) },
      what: "condition",
      value: node.test,
    });
  }
  for (const { in: where, fields } of fieldsIn(node)) {
    for (const field of fields) {
      if (!firstTime(node, `${where} ${field.name}`, done)) continue;
      edits.push({
        edit: {
          kind: "field",
          ...address,
          in: where,
          name: field.name,
          value: inputOf(field.value),
        },
        what: where,
        value: field.value,
      });
    }
  }
  if (node.kind === "step" && node.request && !node.calls) {
    const { method, url } = node.request;
    if (url && firstTime(node, "url", done)) {
      edits.push({
        edit: { kind: "request", ...address, url: inputOf(url) },
        what: "url",
        value: url,
      });
    }
    if (method && firstTime(node, "method", done)) {
      edits.push({ edit: { kind: "request", ...address, method }, what: "method" });
    }
  }
  return edits;
}

/** An outline with each fixed value as its value only, as the formatter may write it otherwise. */
function asWritten(outline: OutlineNode[]): OutlineNode[] {
  return JSON.parse(
    JSON.stringify(outline, (_key, value: unknown) => {
      if (typeof value !== "object" || value === null) return value;
      if ("kind" in value && value.kind === "fixed" && "fixed" in value) {
        return { kind: "fixed", fixed: value.fixed };
      }
      // The condition of an if is its text: a fixed test is written its own way.
      if ("kind" in value && value.kind === "if" && "test" in value) {
        const { test } = value as { test?: Value };
        if (test?.kind === "fixed") return { ...value, condition: undefined };
      }
      return value;
    }),
  ) as OutlineNode[];
}

const ADDRESS = "https://changed.example";

/** Each change of a value of a part, with what the part reads as once it is made. */
function changeEdits(node: OutlineNode, address: Address, done: Set<string>) {
  const edits: {
    edit: Edit;
    what: string;
    removes?: true;
    changed: (one: OutlineNode) => OutlineNode | undefined;
  }[] = [];
  // The part, and every other call of its method: the request is that of the method.
  const same = (one: OutlineNode) =>
    one === node ||
    (node.kind === "step" &&
      node.method !== undefined &&
      one.kind === "step" &&
      one.method?.from === node.method.from);
  if (node.kind === "if" && node.test) {
    edits.push({
      edit: { kind: "condition", ...address, value: { fixed: true } },
      what: "condition",
      changed: (one) =>
        one === node
          ? {
              ...node,
              condition: "true",
              test: { kind: "fixed", code: "true", fixed: true },
              checks: [],
            }
          : undefined,
    });
  }
  for (const { in: where, fields } of fieldsIn(node)) {
    const first = fields[0];
    const last = fields.at(-1);
    /** The part with these fields in place of its own. */
    const withFields = (list: ValueField[]) => (one: OutlineNode) => {
      if (!same(one)) return undefined;
      // What an emission sends stays `{}`; another object goes with its last field.
      const object = list.length > 0 || where === "payload" ? { fields: list } : undefined;
      if (one.kind === "emit") return { ...one, payload: object };
      if (one.kind === "wait") return { ...one, match: object };
      if (one.kind === "step" && one.request) {
        return { ...one, request: { ...one.request, [where]: object } };
      }
      return undefined;
    };
    const field = (name: string, value: ValueInput | undefined): Edit => ({
      kind: "field",
      ...address,
      in: where,
      name,
      value,
    });
    if (first && firstTime(node, `${where} set`, done)) {
      const fixed = { kind: "fixed", code: '"x"', fixed: "x" } as const;
      edits.push({
        edit: field(first.name, { fixed: "x" }),
        what: where,
        changed: withFields(
          fields.map((one) => (one === first ? { name: one.name, value: fixed } : one)),
        ),
      });
    }
    if (last && firstTime(node, `${where} remove`, done)) {
      edits.push({
        edit: field(last.name, undefined),
        what: where,
        removes: true,
        changed: withFields(fields.filter((one) => one !== last)),
      });
    }
    if (firstTime(node, `${where} add`, done)) {
      const added = { name: "zz", value: { kind: "fixed", code: "1", fixed: 1 } } as const;
      edits.push({
        edit: field("zz", { fixed: 1 }),
        what: where,
        changed: withFields([...fields, added]),
      });
    }
  }
  if (node.kind === "step" && node.request && !node.calls) {
    if (firstTime(node, "method", done)) {
      edits.push({
        edit: { kind: "request", ...address, method: "PATCH" },
        what: "method",
        changed: (one) =>
          same(one) && one.kind === "step" && one.request
            ? {
                ...one,
                detail: one.request.method
                  ? one.detail?.replace(/^\S+/, "PATCH")
                  : `PATCH ${one.detail ?? ""}`.trim(),
                request: { ...one.request, method: "PATCH", methodCode: undefined },
              }
            : undefined,
      });
    }
    if (firstTime(node, "url", done)) {
      edits.push({
        edit: { kind: "request", ...address, url: { fixed: ADDRESS } },
        what: "url",
        changed: (one) =>
          same(one) && one.kind === "step" && one.request
            ? {
                ...one,
                detail: [one.request.method, ADDRESS].filter(Boolean).join(" "),
                request: {
                  ...one.request,
                  url: { kind: "fixed", code: JSON.stringify(ADDRESS), fixed: ADDRESS },
                },
              }
            : undefined,
      });
    }
  }
  return edits;
}

/** The comments of a file, in order. */
function commentsIn(text: string) {
  const source = new Source(text);
  return findAll(source.top, (node) => node.name.endsWith("Comment")).map((node) =>
    source.of(node),
  );
}

// Hundreds of edits each, formatted and read again: about 1 s alone, over 5 s on the machine of the
// CI, which runs the other checks beside them.
describe.each([
  ["the demo written by hand", demo],
  ["what the generator writes", generated],
])("the writer on %s", { timeout: 30_000 }, (_name, corpus) => {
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

  it("writes each value back as it reads it, and the outline stays as it was", async () => {
    const counts: Record<string, number> = {};
    for (const file of corpus) {
      for (const [index, workflow] of workflowsOf(file.path, file.text).entries()) {
        const done = new Set<string>();
        for (const { node, address } of valuedParts(workflow.outline)) {
          for (const { edit, what, value } of identityEdits(node, address, done)) {
            const where = `${file.path} ${JSON.stringify(edit)}`;
            const result = await apply(file, edit);
            if (result.refused !== undefined) {
              // Only a value that calls a step stays to the code view; a reference never does.
              expect(value?.kind, where).not.toBe("reference");
              expect(CALLS_A_STEP, where).toContain(result.refused);
              continue;
            }
            const after = workflowsOf(file.path, result.text as string)[index] as IndexedWorkflow;
            // A fixed value is written as the formatter writes it: its value is what stays.
            expect(shapeOf(asWritten(after.outline), ["value"]), where).toEqual(
              shapeOf(asWritten(workflow.outline), ["value"]),
            );
            counts[what] = (counts[what] ?? 0) + 1;
          }
        }
      }
    }
    for (const what of ["condition", "payload", "match", "method", "url", "body"]) {
      expect(counts[what] ?? 0, what).toBeGreaterThan(0);
    }
  });

  it("changes a value, takes off and adds a field of each part, and nothing else", async () => {
    const counts: Record<string, number> = {};
    for (const file of corpus) {
      const comments = commentsIn(file.text);
      for (const [index, workflow] of workflowsOf(file.path, file.text).entries()) {
        const done = new Set<string>();
        for (const { node, address } of valuedParts(workflow.outline)) {
          for (const { edit, what, removes, changed } of changeEdits(node, address, done)) {
            const where = `${file.path} ${JSON.stringify(edit)}`;
            const result = await apply(file, edit);
            if (result.refused !== undefined) {
              // A value that calls a step, an object or options written in code: the code view
              // changes them. Never a failure of the writer.
              expect(EXPECTED_REFUSALS, where).toContain(result.refused);
              if (result.refused.startsWith("Cette condition appelle")) {
                expect(node.kind === "if" && node.checks.length > 0, where).toBe(true);
              }
              continue;
            }
            const text = result.text as string;
            const after = workflowsOf(file.path, text)[index] as IndexedWorkflow;
            const expected = mapOutline(workflow.outline, (one) => [changed(one) ?? one]);
            expect(shapeOf(after.outline, ["value"]), where).toEqual(shapeOf(expected, ["value"]));
            // Every comment stays; a field taken off takes only its own.
            const left = commentsIn(text);
            if (removes) expect(comments, where).toEqual(expect.arrayContaining(left));
            else expect(left, where).toEqual(comments);
            counts[what] = (counts[what] ?? 0) + 1;
          }
        }
      }
    }
    for (const what of ["condition", "payload", "match", "method", "url", "body"]) {
      expect(counts[what] ?? 0, what).toBeGreaterThan(0);
    }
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
          if (workflow.trigger.type === "http") {
            refusedInHttp(result.refused, where);
            continue;
          }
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
            if (workflow.trigger.type === "http") {
              refusedInHttp(result.refused, where);
              continue;
            }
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
        if (workflow.trigger.type === "http") {
          expect(result.refused, where).toMatch(IN_THE_REQUEST);
          continue;
        }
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
          if (part.kind === "wait" && workflow.trigger.type === "http") {
            expect(result.refused, where).toMatch(IN_THE_REQUEST);
            continue;
          }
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
