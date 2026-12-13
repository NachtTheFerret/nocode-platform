import * as elementIndex from "@repo/element-index";
import {
  applyChanges,
  editWorkflow,
  type FieldsIn,
  type IndexedWorkflow,
  type OutlineNode,
  readFile,
  walkOutline,
} from "@repo/element-index";
import { describe, expect, it, vi } from "vitest";

import {
  ANY_FIELD,
  completerIn,
  copyUriOf,
  ExpressionDocument,
  offsetAt,
  type Place,
  positionAt,
  referencesIn,
  SENTINEL,
  slotOf,
} from "#src/components/organigram/expression-completion";
import type { CompletionAnswer, Position } from "#src/lib/completion-items";
import type { LanguageServerClient, LanguageServerStatus } from "#src/lib/language-server";

// What the drawer asks TypeScript while an expression is typed (ADR 0019): a copy of the file
// beside it, the value typed where the writer would write it, and what of the answer the drawer
// would write. The writer is the real one, spied: it must not run while TypeScript is not ready.
vi.mock("@repo/element-index", { spy: true });

const PATH = "apps/api/src/orders/workflows/ship-order.workflow.ts";
const URI = "file:///projet/apps/api/src/orders/workflows/ship-order.workflow.__expr__.ts";

// A condition after a wait, a name declared further down, an emission, a match whose last field
// has a comment and no comma, and an HTTP step written as a method.
const TEXT = `import { emit, Step, waitFor } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import type { z } from "zod";

import { orderDeliveredEvent } from "#src/orders/events/order-delivered.event";
import { orderLateEvent } from "#src/orders/events/order-late.event";
import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";

type Input = z.output<typeof orderPaidEvent.schema>;

@Workflow({
  slug: "ship-order",
  name: "Expédier une commande",
  version: 1,
  trigger: { type: "event", event: orderPaidEvent.name },
  input: orderPaidEvent.schema,
})
export class ShipOrderWorkflow implements WorkflowRun<Input> {
  async run(input: Input) {
    const delivered = await waitFor(orderDeliveredEvent, {
      match: {
        order_id: input.order_id // the order paid
      },
      timeout: "10d",
    });
    if (delivered === null) {
      await emit(orderLateEvent, { order_id: input.order_id });
    }
    const label = await this.label(input.order_id);
    return label;
  }

  @Step()
  async label(orderId: string) {
    return httpRequest({
      method: "POST",
      url: "https://carrier.example/labels",
      body: { order: orderId },
    });
  }
}
`;

/** Where the first part of a kind starts in a text: what the drawer names it by. */
const atOf = (kind: OutlineNode["kind"], text = TEXT) => {
  const workflow = readFile(PATH, text).elements.find(
    (element): element is IndexedWorkflow => element.kind === "workflow",
  );
  const parts: OutlineNode[] = [];
  walkOutline(workflow?.outline ?? [], (node) => {
    parts.push(node);
  });
  const part = parts.find((node) => node.kind === kind);
  if (!part) throw new Error(`No ${kind} in the workflow`);
  return part.at.from;
};

const condition =
  (text = TEXT): Place =>
  (value) => ({ kind: "condition", at: atOf("if", text), value });
const field =
  (kind: "emit" | "wait" | "step", where: FieldsIn, name: string): Place =>
  (value) => ({ kind: "field", at: atOf(kind), in: where, name, value });
const address: Place = (value) => ({ kind: "request", at: atOf("step"), url: value });

/** The file once the writer writes a value typed in a place. */
const written = (place: Place, typed: string) => {
  const result = editWorkflow(PATH, TEXT, place({ expression: typed }));
  if ("refused" in result) throw new Error(result.refused);
  return applyChanges(TEXT, result.changes);
};

/** The slot of a place, written as the writer would write `typed` there. */
const slotFor = (place: Place, typed = "") => {
  const name = typed.match(/^[$\w]+/)?.[0];
  const value = `[${name}]`;
  const reading = name ? { edit: place({ expression: value }), value } : undefined;
  const slot = slotOf(PATH, TEXT, place({ expression: SENTINEL }), reading);
  if (!slot) throw new Error("No slot");
  return slot;
};

/** The position of an offset by the rule of the protocol, counted apart from the module's. */
const lspPosition = (text: string, offset: number): Position => {
  const lines = text.slice(0, offset).split(/\r\n|\r|\n/);
  return { line: lines.length - 1, character: lines.at(-1)?.length ?? 0 };
};

const signal = () => new AbortController().signal;

/** A value with its caret marked `‸`: what is typed, and where the caret is. */
const caretIn = (marked: string) => ({
  typed: marked.replace("‸", ""),
  caret: marked.indexOf("‸"),
});

/** What the drawer sends TypeScript, as the fake reads it. */
interface Params {
  textDocument: { uri: string; languageId?: string; version?: number; text?: string };
  contentChanges?: { text: string }[];
  position?: Position;
  context?: { triggerKind: number; triggerCharacter?: string };
}

/**
 * A client of TypeScript that records every message, keeps the text it is sent for each file,
 * and answers a completion as `answer` says, from that text and the position asked.
 */
function fakeServer(
  answer: (text: string, at: Position) => CompletionAnswer | Promise<CompletionAnswer> = () => [],
) {
  const sent: { method: string; params: Params }[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const texts = new Map<string, string>();
  const fake = {
    status: "ready" as LanguageServerStatus,
    notify(method: string, params: Params) {
      sent.push({ method, params });
      const { uri, text } = params.textDocument;
      const change = params.contentChanges?.[0]?.text;
      if (method === "textDocument/didOpen" && text !== undefined) texts.set(uri, text);
      if (method === "textDocument/didChange" && change !== undefined) texts.set(uri, change);
    },
    request(method: string, params: Params, signal?: AbortSignal) {
      sent.push({ method, params });
      signals.push(signal);
      return new Promise((resolve, reject) => {
        // As the client does: given up, the question is rejected at once with the reason.
        signal?.addEventListener("abort", () => reject(signal.reason));
        const text = texts.get(params.textDocument.uri) ?? "";
        const at = params.position ?? { line: 0, character: 0 };
        Promise.resolve(answer(text, at)).then(resolve, reject);
      });
    },
  };
  return {
    fake,
    sent,
    signals,
    /** The text TypeScript has of the copy. */
    copy: () => texts.get(URI) ?? "",
    methods: () => sent.map((message) => message.method),
    document: () =>
      new ExpressionDocument(fake as unknown as LanguageServerClient, URI, "typescript"),
  };
}

describe("asking TypeScript about an expression of the drawer", () => {
  it("places the typed value where the writer would write it: a condition, a field, a new field, an address", () => {
    const typed = "input.order_id";
    for (const place of [
      condition(),
      field("emit", "payload", "order_id"),
      field("wait", "match", "total"),
      address,
    ]) {
      // The copy is the file as the writer would write the value, and nothing else: in the step
      // label(), run's input given to it too (J13).
      const slot = slotFor(place, typed);
      expect(slot.before + typed + slot.after).toBe(written(place, typed));
    }
    const inCondition = slotFor(condition());
    expect(inCondition.before).toMatch(/\n {4}if \($/);
    expect(inCondition.after).toMatch(/^\) \{\n {6}await emit\(/);
    expect(slotFor(field("emit", "payload", "order_id")).before).toMatch(
      /await emit\(orderLateEvent, \{ order_id: $/,
    );
    // Added under the last field, after its comment: the comma written before it shifts it.
    const added = slotFor(field("wait", "match", "total"));
    expect(added.before).toMatch(/order_id: input\.order_id, \/\/ the order paid\n {8}total: $/);
    expect(added.after).toMatch(/^\n {6}\},\n {6}timeout: "10d",/);
    expect(slotFor(address).before).toMatch(/method: "POST",\n {6}url: $/);
    expect(slotFor(address).after).toMatch(/^,\n {6}body: \{ order: orderId \},/);

    // The names the code has there: none declared further down; a step's own parameters.
    expect([...inCondition.names]).toEqual(expect.arrayContaining(["input", "delivered"]));
    expect([...inCondition.names]).not.toContain("label");
    expect([...slotFor(address).names]).toContain("orderId");
    expect([...slotFor(address).names]).not.toContain("delivered");
  });

  it("completes a field added without a name, or under a refused one, under a placeholder; asks nothing where no place takes a value", async () => {
    const server = fakeServer();
    const completeAt = completerIn(server.document(), PATH, TEXT);
    const ask = (...places: Place[]) =>
      completeAt(...places)({ typed: "orderId.", caret: 8, trigger: "." }, signal());

    // A header no request may send: the writer refuses it, the placeholder takes it.
    await ask(field("step", "headers", "Content Type"), field("step", "headers", ANY_FIELD));
    const value = `${ANY_FIELD}: orderId.`;
    expect(server.copy()).toContain(value);
    expect(server.sent.at(-1)?.params.position).toEqual(
      lspPosition(server.copy(), server.copy().indexOf(value) + value.length),
    );
    // A name the writer takes is the one written.
    await ask(field("step", "headers", "Accept"), field("step", "headers", ANY_FIELD));
    expect(server.copy()).toContain("Accept: orderId.");
    expect(server.copy()).not.toContain(ANY_FIELD);
    // A field without a name yet, in each kind of fields.
    for (const place of [
      field("emit", "payload", ANY_FIELD),
      field("wait", "match", ANY_FIELD),
      field("step", "body", ANY_FIELD),
    ]) {
      await ask(place);
      expect(server.copy()).toContain(value);
    }
    expect(server.copy()).toContain(`{ order: orderId, ${value} }`);

    // No place takes a value: nothing is opened nor asked.
    const nowhere = fakeServer();
    const answer = await completerIn(
      nowhere.document(),
      PATH,
      TEXT,
    )((given) => ({ kind: "condition", at: atOf("emit"), value: given }))(
      { typed: "inp", caret: 3 },
      signal(),
    );
    expect(answer).toEqual({ status: "ready", start: 0, items: [], incomplete: false });
    expect(nowhere.sent).toEqual([]);
  });

  it("names the copy beside its file", () => {
    expect(copyUriOf(PATH)).toBe(URI);
    expect(copyUriOf("apps/web/src/pages/home.page.tsx")).toBe(
      "file:///projet/apps/web/src/pages/home.page.__expr__.tsx",
    );
    expect(copyUriOf("apps/api/src/v1.2/sync.workflow.mjs")).toBe(
      "file:///projet/apps/api/src/v1.2/sync.workflow.__expr__.mjs",
    );
  });

  it("counts positions as the protocol does: CRLF, CR, and characters outside the BMP", async () => {
    // a, CRLF, bc, CR, d, LF, an emoji in two UTF-16 units, e.
    const text = "a\r\nbc\rd\n😀e";
    expect(positionAt(text, 1)).toEqual({ line: 0, character: 1 });
    expect(positionAt(text, 3)).toEqual({ line: 1, character: 0 });
    expect(positionAt(text, 5)).toEqual({ line: 1, character: 2 });
    expect(positionAt(text, 6)).toEqual({ line: 2, character: 0 });
    expect(positionAt(text, 8)).toEqual({ line: 3, character: 0 });
    expect(positionAt(text, 10)).toEqual({ line: 3, character: 2 });
    expect(positionAt(text, 11)).toEqual({ line: 3, character: 3 });
    for (const offset of [0, 1, 3, 5, 6, 8, 10, 11]) {
      expect(offsetAt(text, positionAt(text, offset))).toBe(offset);
    }
    // Past the end of a line, its end; past the text, the end of the text.
    expect(offsetAt(text, { line: 1, character: 9 })).toBe(5);
    expect(offsetAt(text, { line: 7, character: 0 })).toBe(text.length);

    // A file written with CRLF, a value with an emoji: asked at the caret.
    const crlf = TEXT.replaceAll("\n", "\r\n");
    const server = fakeServer();
    const typed = '"📦" + delivered.';
    await completerIn(server.document(), PATH, crlf)(condition(crlf))(
      { typed, caret: typed.length, trigger: "." },
      signal(),
    );
    const copy = server.copy();
    expect(copy).toContain(`\r\n    if (${typed}) {\r\n`);
    expect(server.sent.at(-1)?.params.position).toEqual(
      lspPosition(copy, copy.indexOf(`if (${typed}`) + "if (".length + typed.length),
    );
  });

  it("keeps what TypeScript offers and drops what the drawer would not write (snippets, auto-imports, this./super. inserts, the this keyword, names declared further down, ranges outside the field)", async () => {
    const typed = "lab";
    const server = fakeServer((_text, at) => {
      const word = { start: { ...at, character: at.character - 3 }, end: at };
      const before = { start: { ...at, character: at.character - 4 }, end: at };
      const after = { start: word.start, end: { ...at, character: at.character + 1 } };
      return {
        isIncomplete: false,
        items: [
          { label: "Math", kind: 6, sortText: "15" },
          { label: "delivered", kind: 6, sortText: "11" },
          // Declared further down. In Expression mode the writer checks the syntax only, and
          // would write it: the drawer leaves it out because reading it there fails at run time.
          { label: "label", kind: 6, sortText: "11" },
          { label: "arguments", kind: 6, sortText: "11" },
          { label: "typeof", kind: 14, sortText: "15" },
          { label: "this", kind: 14, sortText: "15" },
          { label: "ShipOrderWorkflow", kind: 7, sortText: "11" },
          // A step of the class, a member of its parent.
          { label: "label", kind: 2, sortText: "11", insertText: "this.label" },
          {
            label: "logger",
            kind: 5,
            sortText: "11",
            textEdit: { range: word, newText: "super.logger" },
          },
          // Imports the console would not write.
          { label: "labelOf", kind: 3, sortText: "16", data: { autoImport: true } },
          {
            label: "lastOf",
            kind: 3,
            sortText: "16",
            additionalTextEdits: [
              {
                range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
                newText: 'import { lastOf } from "#src/lists";\n',
              },
            ],
          },
          {
            label: "for",
            kind: 15,
            sortText: "15",
            insertText: "for ($1) {}",
            insertTextFormat: 2,
          },
          // Over the parenthesis before the field, and past its end.
          {
            label: "input",
            kind: 6,
            sortText: "11",
            textEdit: { range: before, newText: "input" },
          },
          { label: "input", kind: 6, sortText: "11", textEdit: { range: after, newText: "input" } },
          { label: "input", kind: 6, sortText: "11", textEdit: { range: word, newText: "input" } },
          { label: "undefined", kind: 6, sortText: "15" },
        ],
      };
    });
    const answer = await completerIn(server.document(), PATH, TEXT)(condition())(
      { typed, caret: 3 },
      signal(),
    );
    // With what each is, for its icon.
    const item = (label: string, kind: string) => ({
      label,
      insert: label,
      from: 0,
      to: 3,
      filter: label,
      kind,
    });
    // By rank, then by label: TypeScript 7 gives the names of one rank in an order that changes
    // from one answer to the next.
    expect(answer).toEqual({
      status: "ready",
      start: 0,
      incomplete: false,
      items: [
        item("delivered", "variable"),
        item("input", "variable"),
        item("ShipOrderWorkflow", "class"),
        item("Math", "variable"),
        item("typeof", "keyword"),
        item("undefined", "variable"),
      ],
    });
  });

  it("keeps a name the expression declares itself: the parameter of an arrow function", async () => {
    const typed = "input.items.some((it) => i)";
    const caret = typed.length - 1;
    const server = fakeServer(() => [
      { label: "it", kind: 6, sortText: "11" },
      { label: "input", kind: 6, sortText: "11" },
      { label: "label", kind: 6, sortText: "11" },
    ]);
    const answer = await completerIn(server.document(), PATH, TEXT)(condition())(
      { typed, caret },
      signal(),
    );
    expect(answer.start).toBe(caret - 1);
    // Of one rank: by label.
    expect(answer.items.map((item) => item.label)).toEqual(["input", "it"]);
  });

  it("takes for a name the expression declares only one its text binds before the word: never a member, a string, a template literal, a comment, nor a read", async () => {
    // `label` is declared further down, `delivered` before the condition.
    const server = fakeServer(() => [
      { label: "delivered", kind: 6, sortText: "11" },
      { label: "label", kind: 6, sortText: "11" },
    ]);
    const complete = completerIn(server.document(), PATH, TEXT)(condition());
    const labels = async (marked: string) => {
      const { typed, caret } = caretIn(marked);
      return (await complete({ typed, caret }, signal())).items.map((item) => item.label);
    };
    for (const marked of [
      "input.label === lab‸",
      "delivered?.label && la‸",
      "delivered\n  .label && la‸",
      '"label" + la‸',
      "'label' + la‸",
      "`label` + la‸",
      "`${input.order_id} label` + la‸",
      "/* label */ la‸",
      "la‸ // label",
      // A read the expression already has does not make the name readable there.
      "label === null || la‸",
      "f(label) && la‸",
      "ok ? (label) : la‸",
      "ok ? (label) : { a: la‸",
      // Bound after the word: not yet.
      "la‸ + input.items.some((label) => label)",
    ]) {
      expect(await labels(marked), marked).toEqual(["delivered"]);
    }
    for (const marked of [
      // A parameter of a sibling function, before the word, is taken too: the scope of each
      // function is not read, and that only lets through a name TypeScript offers.
      "input.items.some((label) => label) && la‸",
      "input.items.some(label => label, la‸)",
      "input.items.some(label => la‸)",
      "input.items.some((first, { label }, ...rest) => la‸)",
      "input.items.some((...label) => la‸)",
      "input.items.some(async (label): Promise<boolean> => la‸)",
      "input.items.some(function (label) { return la‸ })",
      "input.items.some(function label() { return la‸ })",
      "`${input.items.map((label) => la‸)}`",
      "input.items.some((label) => la‸",
    ]) {
      expect(await labels(marked), marked).toEqual(["delivered", "label"]);
    }
  });

  it("keeps a name the expression binds before the word: a parameter behind types or type arguments, of a method, and what const, let, for…of, catch and destructuring declare", async () => {
    // The name each value binds, offered by TypeScript as a name of the scope that the code does
    // not have where the value goes.
    let local = "";
    const server = fakeServer(() => [
      { label: "delivered", kind: 6, sortText: "11" },
      { label: local, kind: 6, sortText: "11" },
    ]);
    const complete = completerIn(server.document(), PATH, TEXT)(condition());
    for (const [marked, name] of [
      ["input.items.some((item): Record<string, number> => it‸", "item"],
      ["input.items.some(function <A, B>(item: A) { return it‸", "item"],
      ["input.items.some((item) => new Map<string, number>([[it‸", "item"],
      [
        "input.items.some(async function* named<A>(item: A): AsyncGenerator<A, void> { yield it‸",
        "item",
      ],
      ["({ get(item) { return it‸ } })", "item"],
      ["({ async *each(item: number): AsyncGenerator<number> { yield it‸ } })", "item"],
      ["input.items.some((item) => { const qty = item.quantity; return qt‸", "qty"],
      ["input.items.some((item) => { let qty = 0, more = item.quantity; return mo‸", "more"],
      ["input.items.some((item) => { for (const part of [item]) return pa‸", "part"],
      ["(() => { try { return input.order_id } catch (problem) { return pro‸", "problem"],
      ["input.items.some((item) => { const { quantity } = item; return qu‸", "quantity"],
      ["input.items.some((item) => { const [first] = [item]; return fi‸", "first"],
      ["(() => { function helper() { return 1 } return hel‸", "helper"],
    ] as const) {
      local = name;
      const { typed, caret } = caretIn(marked);
      const answer = await complete({ typed, caret }, signal());
      expect(
        answer.items.map((item) => item.label),
        marked,
      ).toEqual(["delivered", name]);
    }
  });

  it("drops a name declared further down after a spread too: its dots are no member access", async () => {
    // In the payload of the emission: `delivered` is declared before it, `label` further down.
    const server = fakeServer(() => [
      { label: "delivered", kind: 6, sortText: "11" },
      { label: "label", kind: 6, sortText: "11" },
      { label: "arguments", kind: 6, sortText: "11" },
    ]);
    const complete = completerIn(
      server.document(),
      PATH,
      TEXT,
    )(field("emit", "payload", "order_id"));
    const labels = async (typed: string) =>
      (await complete({ typed, caret: typed.length }, signal())).items.map((item) => item.label);
    for (const typed of ["[...la", "{ ...la", "f(...la", "[... la", "[...\n  la"]) {
      expect(await labels(typed), typed).toEqual(["delivered"]);
    }
    // A member is not a name of the scope: it is kept, whatever its kind.
    for (const typed of ["orderLateEvent.la", "delivered?.la", "[...delivered.la"]) {
      expect(await labels(typed), typed).toEqual(["arguments", "delivered", "label"]);
    }
  });

  it("drops a class declared further down as it does a variable, and keeps the classes and enums the value can read", async () => {
    const text = TEXT.replace(
      "    const delivered = await waitFor(",
      "    class EarlyClass {}\n    enum EarlyEnum {\n      A,\n    }\n    const delivered = await waitFor(",
    ).replace("    return label;\n", "    class LateClass {}\n    return label;\n");
    const server = fakeServer(() => [
      { label: "LateClass", kind: 7, sortText: "11" },
      { label: "EarlyClass", kind: 7, sortText: "11" },
      { label: "ShipOrderWorkflow", kind: 7, sortText: "11" },
      // A local enum: the names of the scope do not list one, so none is dropped.
      { label: "EarlyEnum", kind: 13, sortText: "11" },
      { label: "Promise", kind: 7, sortText: "15" },
    ]);
    const answer = await completerIn(server.document(), PATH, text)(condition(text))(
      { typed: "", caret: 0 },
      signal(),
    );
    expect(answer.items.map((item) => item.label)).toEqual([
      "EarlyClass",
      "EarlyEnum",
      "ShipOrderWorkflow",
      "Promise",
    ]);
  });

  it("keeps the type aliases of the file, which TypeScript 7 gives as classes: only a name the file declares as a class is checked", async () => {
    const text = TEXT.replace(
      "    const delivered = await waitFor(",
      "    type LocalType = string;\n    const delivered = await waitFor(",
    ).replace("    return label;\n", "    class LateClass {}\n    return label;\n");
    // As TypeScript 7 gives them in a type position (`as`, `satisfies`, a parameter's type): a
    // type alias as a class (7), of the rank of the scope. The names of the code list no type.
    const server = fakeServer(() => [
      { label: "Input", kind: 7, sortText: "11" },
      { label: "LocalType", kind: 7, sortText: "11" },
      { label: "LateClass", kind: 7, sortText: "11" },
      { label: "ShipOrderWorkflow", kind: 7, sortText: "11" },
      { label: "Record", kind: 7, sortText: "15" },
    ]);
    const answer = await completerIn(server.document(), PATH, text)(condition(text))(
      caretIn("(input as I‸"),
      signal(),
    );
    expect(answer.items.map((item) => item.label)).toEqual([
      "Input",
      "LocalType",
      "ShipOrderWorkflow",
      "Record",
    ]);
  });

  it("orders the propositions of one rank by label, whatever order TypeScript gives them in", async () => {
    const items = [
      { label: "Math", kind: 6, sortText: "15" },
      { label: "input", kind: 6, sortText: "11" },
      { label: "ShipOrderWorkflow", kind: 7, sortText: "11" },
      { label: "delivered", kind: 6, sortText: "11" },
      { label: "Infinity", kind: 6, sortText: "15" },
    ];
    let answers = 0;
    const server = fakeServer(() => (answers++ === 0 ? items : items.toReversed()));
    const complete = completerIn(server.document(), PATH, TEXT)(condition());
    for (let time = 0; time < 2; time += 1) {
      const answer = await complete({ typed: "", caret: 0 }, signal());
      expect(answer.items.map((item) => item.label)).toEqual([
        "delivered",
        "input",
        "ShipOrderWorkflow",
        "Infinity",
        "Math",
      ]);
    }
  });

  it("replaces the whole word typed when the range TypeScript gives stops inside it (delivered.Or → delivered?.order_id)", async () => {
    // TypeScript stretches its range over the word only when the name starts with it, case
    // included: the filter of the field ignores the case.
    const server = fakeServer((_text, at) => [
      {
        label: "order_id",
        kind: 5,
        sortText: "11",
        filterText: ".order_id",
        textEdit: {
          range: {
            start: { ...at, character: at.character - 3 },
            end: { ...at, character: at.character - 2 },
          },
          newText: "?.order_id",
        },
      },
      {
        label: "delivered_at",
        kind: 5,
        sortText: "11",
        filterText: ".delivered_at",
        textEdit: {
          range: {
            start: { ...at, character: at.character - 3 },
            end: { ...at, character: at.character },
          },
          newText: "?.delivered_at",
        },
      },
    ]);
    const answer = await completerIn(server.document(), PATH, TEXT)(condition())(
      { typed: "delivered.Or", caret: 12 },
      signal(),
    );
    expect(answer.start).toBe(10);
    expect(answer.items.map(({ label, from, to }) => ({ label, from, to }))).toEqual([
      { label: "delivered_at", from: 9, to: 12 },
      { label: "order_id", from: 9, to: 12 },
    ]);
  });

  it("closes in the copy a string left open before the caret, so that TypeScript completes in it; the field keeps what is typed", async () => {
    const server = fakeServer((_text, at) => [
      // The content of the string, empty: as TypeScript gives a literal of a union.
      {
        label: "paid",
        kind: 21,
        sortText: "11",
        textEdit: { range: { start: at, end: at }, newText: "paid" },
      },
      // Over the whole string, quotes included.
      {
        label: "pending",
        kind: 21,
        sortText: "11",
        textEdit: {
          range: {
            start: { ...at, character: at.character - 1 },
            end: { ...at, character: at.character + 1 },
          },
          newText: '"pending"',
        },
      },
    ]);
    const complete = completerIn(server.document(), PATH, TEXT)(condition());
    /** The copy around the value, and the position asked in it. */
    const asked = async (marked: string) => {
      const { typed, caret } = caretIn(marked);
      const answer = await complete({ typed, caret }, signal());
      const copy = server.copy();
      const from = copy.indexOf("    if (") + "    if (".length;
      const to = copy.indexOf(") {\n      await emit(");
      expect(server.sent.at(-1)?.params.position).toEqual(lspPosition(copy, from + caret));
      return { value: copy.slice(from, to), answer };
    };

    // Opened, by a quote typed or before a word: the copy closes it, the field is unchanged. A
    // string right after `[` gets its bracket too (see the next test).
    for (const [marked, value] of [
      ['input.order_id === "‸', 'input.order_id === ""'],
      ["input.order_id === '‸", "input.order_id === ''"],
      ['input["‸', 'input[""]'],
      ['input.order_id === "pa‸', 'input.order_id === "pa"'],
      ['input.order_id === "‸) && ok', 'input.order_id === "") && ok'],
      ['input.order_id === "a\\"‸', 'input.order_id === "a\\""'],
      ['`${input["‸`', '`${input[""]`'],
      // A string never goes past its line: a quote on the next one closes another. The field
      // sends one line; its one-line forms follow.
      ['input.order_id === "pa‸\n  || ok === "b"', 'input.order_id === "pa"\n  || ok === "b"'],
      // Typed before another string of the same quote: the next quote opens that string (a name
      // or a quote follows it), it does not close this one.
      ['input.order_id === "pa‸ || ok === "b"', 'input.order_id === "pa" || ok === "b"'],
      [
        'order.status === "‸ || order.status === "review"',
        'order.status === "" || order.status === "review"',
      ],
      [
        'order.status === "s‸ || order.status === "review"',
        'order.status === "s" || order.status === "review"',
      ],
      [
        "order.status === '‸ || order.status === 'review'",
        "order.status === '' || order.status === 'review'",
      ],
      [
        'order.status === "‸ && order.payment_id !== "x"',
        'order.status === "" && order.payment_id !== "x"',
      ],
      ['input["‸order.status === "paid"', 'input[""]order.status === "paid"'],
      ['item["‸ ?? "none"', 'item[""] ?? "none"'],
      // Nor does a quote that a quote or a backslash follows, spaces between or not: no string
      // ends so, one that opens there does (`" "`, `"\"x\""`). Sent as typed, TypeScript would
      // take the code up to it for the string, over a range that a pick would delete.
      ['item["‸ + " " + item.quantity', 'item[""] + " " + item.quantity'],
      ["item['‸ + ' ' + item.quantity", "item[''] + ' ' + item.quantity"],
      ['item["p‸ + " " + item.quantity', 'item["p"] + " " + item.quantity'],
      ['input["‸ || order.status === " "', 'input[""] || order.status === " "'],
      [
        'order.status === "p‸ || order.id === "\\"x\\""',
        'order.status === "p" || order.id === "\\"x\\""',
      ],
      [
        'order.status === "p‸ || order.id === " \\"x\\" "',
        'order.status === "p" || order.id === " \\"x\\" "',
      ],
      // After `[`, a quote closes the string only before `]` or `,`: one before anything else
      // opens a string further on (`" none"`, `"; charset=utf-8"`, `" "`).
      ['item["‸] + " " + item.quantity', 'item[""] + " " + item.quantity'],
      ["item['‸] + ' ' + item.quantity", "item[''] + ' ' + item.quantity"],
      ['input["o‸] + " " + input.reason', 'input["o"] + " " + input.reason'],
      ['item["‸ ?? " none"', 'item[""] ?? " none"'],
      ['item["‸] + "; charset=utf-8"', 'item[""] + "; charset=utf-8"'],
      ['"text/" + item["‸] + "; charset=utf-8"', '"text/" + item[""] + "; charset=utf-8"'],
    ] as const) {
      const { caret } = caretIn(marked);
      const { value: copied, answer } = await asked(marked);
      expect(copied, marked).toBe(value);
      // Inside the string, or over it whole: the ranges are those of the field.
      expect(answer.items, marked).toEqual([
        { label: "paid", insert: "paid", from: caret, to: caret, filter: "paid", kind: "constant" },
        {
          label: "pending",
          insert: '"pending"',
          from: caret - 1,
          to: caret,
          filter: "pending",
          kind: "constant",
        },
      ]);
    }
    // Closed already, or no string to close: the copy is what is typed. A quote further on the
    // line closes the string the caret is in when no name follows it, nor a quote or a backslash,
    // spaces between or not, and, after `[`, when `]` or `,` follows it: closing it at the caret
    // too would leave TypeScript nothing to offer, where it gives the literals over the whole of
    // the one written.
    for (const marked of [
      'input.order_id === "‸"',
      "input.order_id === '‸'",
      'order.status === "‸pending"',
      'order.status === "pe‸nding"',
      "order.status === 'pe‸nding'",
      'order.status === "‸pending" && order.id',
      'input["o‸rder_id"]',
      'input[ "o‸rder_id" ]',
      'item["pr‸oduct_id"] ?? "none"',
      'input["o‸rder_id"] + " " + input.reason',
      '["pe‸nding", "paid"].includes(order.status)',
      '"st‸atus" in order',
      'order.status === "pa‸id" || order.status === "review"',
      'order.status === "in rev‸iew"',
      '"Bearer ‸" + token',
      'input.order_id === "pe\\"‸nding"',
      'input.order_id === "pe‸n\\"ding"',
      '"a‸" + "b',
      'input.order_id === "a\\\\" && o‸',
      "input.order_id === `pa‸",
      "input.order_id === `${input.order_id}‸`",
      '/* " */ inp‸',
      'input.order_id.replace(/"/g, "") === o‸',
      "input.order_id === \"a\" || input.order_id === 'b' && o‸",
    ]) {
      const { typed } = caretIn(marked);
      expect((await asked(marked)).value, marked).toBe(typed);
    }
  });

  it("closes with its bracket a string opened right after `[`, so that TypeScript gives the members where more code follows the value: a field before another, an address, a template", async () => {
    // A body of two fields: the first is followed by a comma, as an address is by the next option.
    const text = TEXT.replace("body: { order: orderId }", "body: { order: orderId, quantity: 1 }");
    const places: [string, Place][] = [
      [
        "a field before another",
        (value) => ({ kind: "field", at: atOf("step", text), in: "body", name: "order", value }),
      ],
      ["an address", (value) => ({ kind: "request", at: atOf("step", text), url: value })],
      ["a condition", condition(text)],
    ];
    // A member of the value, inside the string: as TypeScript gives them after `x["`.
    const server = fakeServer((_text, at) => [
      {
        label: "order_id",
        kind: 5,
        sortText: "11",
        textEdit: { range: { start: at, end: at }, newText: "order_id" },
      },
    ]);
    const completeIn = completerIn(server.document(), PATH, text);
    for (const [where, place] of places) {
      const slot = slotOf(PATH, text, place({ expression: SENTINEL }));
      if (!slot) throw new Error(`No slot for ${where}`);
      // Without its bracket, the copy reads `orderId["", quantity: 1 }`: a comma expression in
      // an open `[`, where TypeScript 7 offers nothing.
      for (const [marked, value] of [
        ['orderId["‸', 'orderId[""]'],
        ["orderId['‸", "orderId['']"],
        ['orderId["or‸', 'orderId["or"]'],
        ['orderId?.["‸', 'orderId?.[""]'],
        ['orderId[ "‸', 'orderId[ ""]'],
        ['orderId["‸ && ok', 'orderId[""] && ok'],
        // The bracket typed already: the quote alone.
        ['orderId["‸]', 'orderId[""]'],
        ['`https://x/${orderId["‸', '`https://x/${orderId[""]'],
        ['`https://x/${orderId["‸}/y`', '`https://x/${orderId[""]}/y`'],
        // Typed before another string of the same quote, which opens with a name.
        ['orderId["‸ ?? "none"', 'orderId[""] ?? "none"'],
        ['`https://x/${orderId["‸}` + "refunds"', '`https://x/${orderId[""]}` + "refunds"'],
        // Or with a space: after `[`, only a quote before `]` or `,` closes the string.
        ['orderId["‸ + " " + orderId', 'orderId[""] + " " + orderId'],
        ['orderId["‸] + " " + orderId', 'orderId[""] + " " + orderId'],
      ] as const) {
        const { typed, caret } = caretIn(marked);
        const answer = await completeIn(place)({ typed, caret }, signal());
        const copy = server.copy();
        expect(copy.slice(0, slot.before.length), `${where}: ${marked}`).toBe(slot.before);
        expect(copy.slice(copy.length - slot.after.length), `${where}: ${marked}`).toBe(slot.after);
        expect(
          copy.slice(slot.before.length, copy.length - slot.after.length),
          `${where}: ${marked}`,
        ).toBe(value);
        // Inside the field, where the caret is.
        expect(answer.items, `${where}: ${marked}`).toEqual([
          {
            label: "order_id",
            insert: "order_id",
            from: caret,
            to: caret,
            filter: "order_id",
            kind: "property",
          },
        ]);
      }
    }
  });

  it("says the status TypeScript has after a question that failed: closed during it, or still ready", async () => {
    const server = fakeServer(() => {
      server.fake.status = "closed";
      return Promise.reject(new Error("The connection closed."));
    });
    const complete = completerIn(server.document(), PATH, TEXT)(condition());
    expect(await complete({ typed: "input.", caret: 6, trigger: "." }, signal())).toEqual({
      status: "closed",
      start: 6,
      items: [],
      incomplete: false,
    });

    // An answer in error, TypeScript still there: nothing to offer, and ready.
    const failing = fakeServer(() => Promise.reject(new Error("-32603")));
    const answer = await completerIn(failing.document(), PATH, TEXT)(condition())(
      { typed: "input.", caret: 6, trigger: "." },
      signal(),
    );
    expect(answer).toEqual({ status: "ready", start: 6, items: [], incomplete: false });
  });

  it("replaces the range TypeScript gives over the dot of an optional name", async () => {
    const typed = "delivered.";
    const server = fakeServer((_text, at) => {
      const dot = { start: { ...at, character: at.character - 1 }, end: at };
      return [
        {
          label: "order_id",
          kind: 5,
          sortText: "11",
          filterText: ".order_id",
          insertText: "?.order_id",
          textEdit: { range: dot, newText: "?.order_id" },
          data: { name: "order_id" },
        },
        {
          label: "delivered_at",
          kind: 5,
          sortText: "11",
          filterText: ".delivered_at",
          insertText: "?.delivered_at",
          textEdit: { insert: dot, replace: dot, newText: "?.delivered_at" },
        },
      ];
    });
    const answer = await completerIn(server.document(), PATH, TEXT)(condition())(
      { typed, caret: 10, trigger: "." },
      signal(),
    );
    expect(answer).toEqual({
      status: "ready",
      start: 10,
      incomplete: false,
      // Of one rank: by label.
      items: [
        {
          label: "delivered_at",
          insert: "?.delivered_at",
          from: 9,
          to: 10,
          filter: ".delivered_at",
          kind: "property",
        },
        {
          label: "order_id",
          insert: "?.order_id",
          from: 9,
          to: 10,
          filter: ".order_id",
          kind: "property",
        },
      ],
    });
  });

  it("asks nothing after a chain from this or super (this., this.db., this.db.query(x)., super.), and asks after input.", async () => {
    const server = fakeServer(() => [{ label: "order_id", kind: 5, sortText: "11" }]);
    const complete = completerIn(server.document(), PATH, TEXT)(condition());
    const ask = (typed: string) =>
      complete(
        { typed, caret: typed.length, trigger: typed.endsWith(".") ? "." : undefined },
        signal(),
      );
    for (const typed of [
      "this.",
      "this.db.",
      "this.db.query(x).",
      "super.",
      "this.db.qu",
      "this.items[0]?.",
      "input.ok && this\n  .db\n  .",
    ]) {
      expect(await ask(typed)).toMatchObject({ status: "ready", items: [] });
    }
    expect(server.sent).toEqual([]);

    expect((await ask("input.")).items.map((item) => item.label)).toEqual(["order_id"]);
    expect((await ask("label(this).")).items.map((item) => item.label)).toEqual(["order_id"]);
    expect(server.methods()).toEqual([
      "textDocument/didOpen",
      "textDocument/completion",
      "textDocument/didChange",
      "textDocument/completion",
    ]);
  });

  it("opens the copy at the first question, sends it again only when it changed, and closes it once (no didChange before didOpen or after didClose, a new didOpen after a release, never a resolve)", async () => {
    const server = fakeServer(() => ({ isIncomplete: true, items: [{ label: "order_id" }] }));
    const document = server.document();
    const at = { line: 0, character: 1 };
    // Released before any question (StrictMode, a drawer closed at once): nothing to close.
    document.release();
    expect(server.sent).toEqual([]);

    expect(await document.complete("a", at, undefined, signal())).toEqual({
      items: [{ label: "order_id" }],
      incomplete: true,
    });
    await document.complete("a", at, undefined, signal());
    await document.complete("ab", at, undefined, signal());
    document.release();
    document.release();
    await document.complete("ab", at, undefined, signal());

    const completion = {
      method: "textDocument/completion",
      params: { textDocument: { uri: URI }, position: at, context: { triggerKind: 1 } },
    };
    expect(server.sent).toEqual([
      {
        method: "textDocument/didOpen",
        params: { textDocument: { uri: URI, languageId: "typescript", version: 1, text: "a" } },
      },
      completion,
      completion,
      {
        method: "textDocument/didChange",
        params: { textDocument: { uri: URI, version: 2 }, contentChanges: [{ text: "ab" }] },
      },
      completion,
      { method: "textDocument/didClose", params: { textDocument: { uri: URI } } },
      // Opened again under a version never used.
      {
        method: "textDocument/didOpen",
        params: { textDocument: { uri: URI, languageId: "typescript", version: 3, text: "ab" } },
      },
      completion,
    ]);
    expect(server.methods()).not.toContain("completionItem/resolve");
  });

  it("asks nothing, and runs no writer, while TypeScript is not ready (editWorkflow spied, not called)", async () => {
    const server = fakeServer(() => [{ label: "order_id", kind: 5, sortText: "11" }]);
    const document = server.document();
    const complete = completerIn(document, PATH, TEXT)(condition());
    const question = { typed: "input.", caret: 6, trigger: "." };
    vi.mocked(elementIndex.editWorkflow).mockClear();
    for (const status of [
      "connecting",
      "not-installed",
      "busy",
      "unavailable",
      "closed",
    ] as const) {
      server.fake.status = status;
      expect(await complete(question, signal())).toEqual({
        status,
        start: 6,
        items: [],
        incomplete: false,
      });
      expect(await document.complete("input.", { line: 0, character: 6 }, ".", signal())).toBe(
        undefined,
      );
    }
    expect(elementIndex.editWorkflow).not.toHaveBeenCalled();
    expect(server.sent).toEqual([]);

    // Ready: the writer places the value once for the place, and TypeScript is asked.
    server.fake.status = "ready";
    expect((await complete(question, signal())).items).toHaveLength(1);
    expect((await complete(question, signal())).items).toHaveLength(1);
    expect(elementIndex.editWorkflow).toHaveBeenCalledTimes(1);
    expect(server.methods()).toEqual([
      "textDocument/didOpen",
      "textDocument/completion",
      "textDocument/completion",
    ]);
  });

  it("gives TypeScript the copy with run's names given to the step its value reads them in (J13)", async () => {
    const server = fakeServer();
    const complete = completerIn(server.document(), PATH, TEXT)(address);

    await complete({ typed: "input.", caret: 6, trigger: "." }, signal());

    // As the writer would give it: label() is written with input, and called with it.
    expect(server.copy()).toContain("async label(orderId: string, input: Input) {");
    expect(server.copy()).toContain("await this.label(input.order_id, input);");
    expect(server.copy()).toMatch(/url: input\.\)?,/);
    // A value that reads no name of run: the copy gives the step nothing.
    await complete({ typed: "orderId.", caret: 8, trigger: "." }, signal());
    expect(server.copy()).toContain("async label(orderId: string) {");
  });

  it("asks with the trigger character typed, and invoked otherwise", async () => {
    const server = fakeServer();
    const complete = completerIn(server.document(), PATH, TEXT)(condition());
    await complete({ typed: "input.", caret: 6, trigger: "." }, signal());
    await complete({ typed: 'input["', caret: 7, trigger: '"' }, signal());
    await complete({ typed: "inp", caret: 3 }, signal());
    expect(
      server.sent
        .filter((message) => message.method === "textDocument/completion")
        .map((message) => message.params.context),
    ).toEqual([
      { triggerKind: 2, triggerCharacter: "." },
      { triggerKind: 2, triggerCharacter: '"' },
      { triggerKind: 1 },
    ]);
  });

  it("gives up a question no longer needed (the signal reaches request; an aborted question gives no items)", async () => {
    // TypeScript never answers: only the abort ends the question.
    const server = fakeServer(() => new Promise<CompletionAnswer>(() => {}));
    const complete = completerIn(server.document(), PATH, TEXT)(condition());
    const controller = new AbortController();
    const asked = complete({ typed: "delivered.", caret: 10, trigger: "." }, controller.signal);
    await vi.waitFor(() => expect(server.signals).toHaveLength(1));
    expect(server.signals[0]).toBe(controller.signal);
    controller.abort();
    await expect(asked).resolves.toEqual({
      status: "ready",
      start: 10,
      items: [],
      incomplete: false,
    });

    // Given up before it is asked: nothing is sent, not even the text typed since.
    const sent = server.sent.length;
    await expect(
      complete({ typed: "delivered.o", caret: 11 }, AbortSignal.abort()),
    ).resolves.toEqual({ status: "ready", start: 10, items: [], incomplete: false });
    expect(server.sent).toHaveLength(sent);
  });
});

describe("the fields of a name for the list of references", () => {
  it("keeps, asked for fields, only the fields and properties of the name: no method, keyword or name of the scope", async () => {
    const server = fakeServer(() => [
      { label: "status", kind: 5, sortText: "11" },
      { label: "body", kind: 10, sortText: "11" },
      { label: "json", kind: 2, sortText: "11" },
      { label: "toString", kind: 3, sortText: "11" },
      { label: "input", kind: 6, sortText: "11" },
      { label: "typeof", kind: 14, sortText: "15" },
    ]);
    const complete = completerIn(server.document(), PATH, TEXT)(condition());
    const answer = await complete(
      { typed: "label.", caret: 6, trigger: ".", fields: true },
      signal(),
    );
    expect(answer.items.map((item) => item.label)).toEqual(["body", "status"]);
    // Asked as a dot typed after the name, at the place of the value.
    const asked = server.sent.find((message) => message.method === "textDocument/completion");
    expect(asked?.params.context).toEqual({ triggerKind: 2, triggerCharacter: "." });
    expect(server.copy()).toBe(written(condition(), SENTINEL).replace(SENTINEL, "label."));
    // Not asked for fields, the expression keeps them all as before.
    const all = await complete({ typed: "label.", caret: 6, trigger: "." }, signal());
    expect(all.items.map((item) => item.label)).toEqual([
      "body",
      "input",
      "json",
      "status",
      "toString",
      "typeof",
    ]);
  });

  it("gives each field as the reference the writer reads: after the dot, or over it for a name that may be null; not a field a reference cannot name", async () => {
    const server = fakeServer((_text, at) => {
      const dot = { start: { ...at, character: at.character - 1 }, end: at };
      return [
        { label: "status", kind: 5, sortText: "11" },
        {
          label: "order_id",
          kind: 5,
          sortText: "11",
          textEdit: { range: dot, newText: "?.order_id" },
        },
        {
          label: "content-type",
          kind: 5,
          sortText: "11",
          textEdit: { range: dot, newText: '["content-type"]' },
        },
        { label: "été", kind: 5, sortText: "11" },
      ];
    });
    const complete = completerIn(server.document(), PATH, TEXT)(condition());
    const answer = await complete(
      { typed: "delivered.", caret: 10, trigger: ".", fields: true },
      signal(),
    );
    // By label, as every answer.
    expect(referencesIn(answer, "delivered.")).toEqual([
      "delivered.été",
      "delivered?.order_id",
      "delivered.status",
    ]);
  });
});
