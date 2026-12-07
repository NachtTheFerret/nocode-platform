// The completion of an expression in the drawer (ADR 0019, « La complétion d'une expression »),
// in the whole app: the drawer asks the branch's TypeScript about a copy of the file beside it,
// through the client of the editor. The fake TypeScript here stops as TypeScript 7 does: on a
// change of a file it has not opened or has closed, and on a resolve without its data.
import "./styles.css";
import {
  applyChanges,
  editWorkflow,
  type IndexedWorkflow,
  type OutlineNode,
  readFile,
  type ValueEdit,
  walkOutline,
} from "@repo/element-index";
import { HttpResponse, http, ws } from "msw";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository } from "#src/api/generated/api.schemas";
import { ANY_FIELD, SENTINEL } from "#src/components/organigram/expression-completion";
import { STATUS_TEXT } from "#src/components/use-language-server";
import { ROOT } from "#src/lib/language-server";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, type RenderOptions, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};

const PATH = "apps/api/src/orders/workflows/ship-order.workflow.ts";
const FILE = `${ROOT}${PATH}`;
const COPY = `${ROOT}apps/api/src/orders/workflows/ship-order.workflow.__expr__.ts`;

/**
 * A wait whose result may be null, an if, an emission of two fields, a name declared further down,
 * and an HTTP step written as a method; a comment out of ASCII above the values; an input with a
 * union of literals.
 */
const TEXT = `import { emit, Step, waitFor } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";

import { orderDeliveredEvent } from "#src/orders/events/order-delivered.event";

@Workflow({ slug: "ship-order", version: 1, trigger: { type: "manual" } })
export class ShipOrderWorkflow {
  async run(input: { order_id: string; amount: number; status: "pending" | "paid" | "cancelled" }) {
    // Livrée ? On prévient le client 📦
    const delivered = await waitFor(orderDeliveredEvent, {
      key: "delivered",
      match: { order_id: input.order_id },
    });
    if (input.amount > 100) {
      await emit("order.shipped", { order_id: input.order_id, amount: input.amount });
    }
    const label = await this.label(input.order_id);
    return label;
  }

  @Step()
  async label(orderId: string) {
    return httpRequest({
      method: "POST",
      url: "https://carrier.example/labels",
      headers: { Accept: "application/json" },
      body: { order: orderId },
    });
  }
}
`;

type Position = { line: number; character: number };
interface Params {
  textDocument?: { uri: string; text?: string; version?: number; languageId?: string };
  contentChanges?: { text: string }[];
  position?: Position;
  context?: { triggerKind: number; triggerCharacter?: string };
  id?: number;
  data?: unknown;
}
type Message = { id?: number; method?: string; params?: Params };
/** A message the fake TypeScript received: on which connection, and the copy's text then. */
type Received = Message & { connection: number; text: string | undefined };

/** The trigger characters TypeScript 7 declares; it answers -32603 to any other. */
const TRIGGER_CHARACTERS = [".", '"', "'", "`", "/", "@", "<", "#", " ", "*"];

const received: Received[] = [];
/** The errors the fake answered, and why it stopped, as TypeScript 7 exits (code 2). */
const errors: number[] = [];
const crashes: string[] = [];
let connections = 0;
/** Set by a test: the executor closes as it does when the branch is not installed. */
let closeWith: number | undefined;
/** Set by a test: every completion is answered with an error. */
let failCompletions = false;
/** Set by a test: TypeScript exits as a completion comes, before it answers (closed with 4500). */
let stopOnCompletion = false;
/** A completion the fake holds: it is answered when the test sends it. */
interface Held {
  id: number;
  send: () => void;
}
/** Set by a test: each completion is held. */
let held: Held[] | undefined;
/** A completion item as the fake gives it. */
type Item = { label: string } & Record<string, unknown>;
/** Set by a test: members `input.` has besides its fields. */
let extraMembers: Item[] = [];

beforeEach(() => {
  received.length = 0;
  errors.length = 0;
  crashes.length = 0;
  connections = 0;
  closeWith = undefined;
  failCompletions = false;
  stopOnCompletion = false;
  held = undefined;
  extraMembers = [];
});

/** The names TypeScript offers where a name is typed: those of the scope, the class, globals. */
function namesIn(scope: string[]) {
  return [
    ...scope.map((label) => ({ label, kind: 6, sortText: "11" })),
    { label: "arguments", kind: 6, sortText: "11" },
    { label: "ShipOrderWorkflow", kind: 7, sortText: "11" },
    // A step, as TypeScript offers it from inside the class.
    { label: "reserveSlot", kind: 2, sortText: "11", insertText: "this.reserveSlot" },
    { label: "Math", kind: 6, sortText: "15" },
    { label: "this", kind: 14, sortText: "15" },
    { label: "for", kind: 15, sortText: "15", insertText: "for (${1}) {}", insertTextFormat: 2 },
    {
      label: "randomUUID",
      kind: 3,
      sortText: "16",
      data: { autoImport: { moduleSpecifier: "node:crypto" } },
    },
  ];
}

/** The literals of the union of `input.status`, in the order TypeScript 7 gives them. */
const STATUSES = ["pending", "paid", "cancelled"];

/** The members of a name, as TypeScript 7 gives them after its dot. */
function membersOf(name: string): Item[] {
  if (name === "input") {
    return [
      { label: "order_id", kind: 5, sortText: "11" },
      { label: "amount", kind: 5, sortText: "11" },
      ...extraMembers,
    ];
  }
  if (name === "orderId") {
    return [
      { label: "length", kind: 10, sortText: "11" },
      { label: "toUpperCase", kind: 2, sortText: "11" },
    ];
  }
  return [];
}

/**
 * The string a position is in, from what its line has after the position: what it still holds,
 * and what follows the quote that closes it; none when its line leaves it open.
 */
function stringAfter(after: string, quote: string) {
  const closed = /^([^"'\\]*)(["'])/.exec(after);
  if (!closed || closed[2] !== quote) return undefined;
  const rest = closed[1] ?? "";
  return { rest, next: after.slice(rest.length + 1) };
}

/**
 * What TypeScript completes at a position of a text: the literals of `input.status` in a string
 * compared with it, and the members of a name in a string right after its `[`, both over all the
 * string holds, before and after the position; the members of a name after its dot, the optional
 * ones over the dot; or the names, by the method the position is in (its own, and in `run` those
 * declared further down too). As the real tsc 7.0.2 with these copies, it offers nothing in a
 * string a name or a quote follows (`"p"ending"`: a quote too many), nor after `x["` when a comma
 * follows the string (`x["", amount: …` is a comma expression in the open `[`); nor in a string
 * left open on its line, where TypeScript 7 gives no literal after a comparison, and which the
 * drawer never sends.
 */
function completionsAt(text: string, { line, character }: Position) {
  const lines = text.split(/\r\n|\r|\n/);
  const before = (lines[line] ?? "").slice(0, character);
  const after = (lines[line] ?? "").slice(character);
  /** The range of the string the position is in: its word before the position, its rest after. */
  const over = (word: string, rest: string) => ({
    start: { line, character: character - word.length },
    end: { line, character: character + rest.length },
  });
  const literal = /input\.status\s*[!=]==?\s*(["'])([^"'\\]*)$/.exec(before);
  if (literal) {
    const [, quote = "", word = ""] = literal;
    const string = stringAfter(after, quote);
    if (!string || /^[$\w"']/.test(string.next)) return [];
    const range = over(word, string.rest);
    return STATUSES.map((label) => ({
      label,
      kind: 21,
      sortText: "11",
      textEdit: { range, newText: label },
    }));
  }
  const element = /([$\w]+)\s*(?:\?\.)?\[\s*(["'])([^"'\\]*)$/.exec(before);
  if (element) {
    const [, name = "", quote = "", word = ""] = element;
    const string = stringAfter(after, quote);
    if (!string || /^\s*,/.test(string.next)) return [];
    const range = over(word, string.rest);
    return membersOf(name).map((member) => ({
      ...member,
      textEdit: { range, newText: member.label },
    }));
  }
  if (/["']$/.test(before)) return [];
  const member = /([$\w]+)\s*\.\s*([$\w]*)$/.exec(before);
  if (member) {
    const [, name = "", word = ""] = member;
    if (name === "delivered") {
      const dot = character - word.length - 1;
      const range = { start: { line, character: dot }, end: { line, character: dot + 1 } };
      return ["order_id", "delivered_at"].map((label) => ({
        label,
        kind: 5,
        sortText: "11",
        filterText: `.${label}`,
        insertText: `?.${label}`,
        textEdit: { range, newText: `?.${label}` },
        data: { name: label },
      }));
    }
    return membersOf(name);
  }
  const method = lines
    .slice(0, line + 1)
    .findLast((one) => /^\s+async \w+\(/.test(one))
    ?.trim();
  return namesIn(
    method?.startsWith("async label(") ? ["orderId"] : ["input", "delivered", "label"],
  );
}

/**
 * The branch's TypeScript 7 as the drawer meets it: it keeps the text of each file opened, and
 * stops (4500) where the real one exits.
 */
const lsp = ws.link("ws://*/api/projects/:projectId/repository/lsp");
const server = lsp.addEventListener("connection", ({ client }) => {
  connections += 1;
  const connection = connections;
  if (closeWith !== undefined) {
    client.close(closeWith, "not_installed");
    return;
  }
  const open = new Map<string, string>();
  const pending = new Set<number>();
  const send = (message: object) => client.send(JSON.stringify({ jsonrpc: "2.0", ...message }));
  const fail = (id: number | undefined, code: number, message: string) => {
    errors.push(code);
    send({ id, error: { code, message } });
  };
  const crash = (why: string) => {
    crashes.push(why);
    client.close(4500, "exited");
  };
  client.addEventListener("message", (event) => {
    const message = JSON.parse(typeof event.data === "string" ? event.data : "{}") as Message;
    const uri = message.params?.textDocument?.uri ?? "";
    received.push({ ...message, connection, text: open.get(COPY) });
    const answer = (result: unknown) => send({ id: message.id, result });
    switch (message.method) {
      case "initialize":
        answer({
          capabilities: {
            completionProvider: { triggerCharacters: TRIGGER_CHARACTERS, resolveProvider: true },
          },
        });
        break;
      case "textDocument/didOpen":
        open.set(uri, message.params?.textDocument?.text ?? "");
        received.at(-1)!.text = open.get(COPY);
        break;
      case "textDocument/didChange":
        if (!open.has(uri)) {
          crash(`didChange of ${uri}, which is not open`);
          return;
        }
        open.set(uri, message.params?.contentChanges?.at(-1)?.text ?? "");
        received.at(-1)!.text = open.get(COPY);
        break;
      case "textDocument/didClose":
        open.delete(uri);
        break;
      case "completionItem/resolve":
        if (message.params?.data === undefined) {
          crash("completionItem/resolve without its data");
          return;
        }
        answer(message.params);
        break;
      case "$/cancelRequest": {
        // Answered at once, as TypeScript 7 does; a result held may still cross it.
        const id = message.params?.id;
        if (id !== undefined && pending.delete(id)) fail(id, -32800, "RequestCancelled");
        break;
      }
      case "textDocument/completion": {
        const trigger = message.params?.context?.triggerCharacter;
        if (trigger !== undefined && !TRIGGER_CHARACTERS.includes(trigger)) {
          fail(message.id, -32603, `invalid trigger character ${trigger}`);
          break;
        }
        if (failCompletions) {
          fail(message.id, -32603, "internal error");
          break;
        }
        if (stopOnCompletion) {
          client.close(4500, "exited");
          return;
        }
        const text = open.get(uri) ?? "";
        const result = {
          isIncomplete: false,
          items: completionsAt(text, message.params!.position!),
        };
        if (held && message.id !== undefined) {
          const id = message.id;
          pending.add(id);
          held.push({
            id,
            send: () => {
              pending.delete(id);
              answer(result);
            },
          });
        } else {
          answer(result);
        }
        break;
      }
      case "textDocument/diagnostic":
        answer({ kind: "full", items: [] });
        break;
      default:
        if (message.id !== undefined) answer(null);
    }
  });
});

/** What the fake API saw: the files it formatted, the drafts it saved. */
const formats: string[] = [];
const saves: string[] = [];

beforeEach(() => {
  formats.length = 0;
  saves.length = 0;
});

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  server,
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({ branch: "main", head: HEAD, drafts: [] }),
  ),
  http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
    const body = (await request.json()) as { path: string; content: string };
    saves.push(body.content);
    return HttpResponse.json({
      branch: "main",
      path: body.path,
      content: body.content,
      base: HEAD,
      baseSha: "a".repeat(40),
      updatedAt: "2026-11-25T10:00:00.000Z",
    });
  }),
  http.post("*/projects/:projectId/repository/format", async ({ request }) => {
    const body = (await request.json()) as { content: string };
    formats.push(body.content);
    return HttpResponse.json({ content: body.content });
  }),
  http.get("*/projects/:projectId/repository/index", () =>
    HttpResponse.json({ branch: "main", head: HEAD, truncated: false, problems: [], elements: [] }),
  ),
  http.get("*/projects/:projectId/repository/tree", ({ request }) =>
    HttpResponse.json({
      branch: "main",
      path: new URL(request.url).searchParams.get("path") ?? "",
      entries: [],
    }),
  ),
  http.get("*/projects/:projectId/repository/file", () =>
    HttpResponse.json({
      branch: "main",
      path: PATH,
      sha: "a".repeat(40),
      commit: HEAD,
      size: TEXT.length,
      encoding: "utf-8",
      content: TEXT,
    }),
  ),
);

/** The editor at the workflow, in the organigramme, its first view. */
const open = (options: RenderOptions = {}) =>
  renderApp(`/projects/boutique/editor?path=${PATH}`, options);

/** As long as TypeScript, the writer and the reading again may take under load. */
const SOON = { timeout: 5000 };

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The text of the editor of code, behind the views. */
const code = () =>
  [...document.querySelectorAll(".cm-content .cm-line")].map((line) => line.textContent).join("\n");

/** What was sent about a file: how it was opened, changed and closed, in order. */
const syncsOf = (uri: string) =>
  received.filter(
    (message) =>
      message.method?.startsWith("textDocument/did") && message.params?.textDocument?.uri === uri,
  );
const methodsOf = (uri: string) => syncsOf(uri).map((message) => message.method);

/** The completions asked about the copy. */
const questions = () =>
  received.filter(
    (message) =>
      message.method === "textDocument/completion" && message.params?.textDocument?.uri === COPY,
  );

/** The labels of the propositions shown, in their order. */
const options = () =>
  [...document.querySelectorAll('[role="listbox"] [role="option"]')].map(
    (option) => option.textContent,
  );

/** What the console's live region says. */
const announced = () =>
  document.querySelector('body > [role="status"][aria-live="polite"]')?.textContent;

/** Where the first part of a kind starts in the file: what the drawer names it by. */
const atOf = (kind: OutlineNode["kind"]) => {
  const workflow = readFile(PATH, TEXT).elements.find(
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

/** The position of an offset, by the rule of the protocol: lines from 0, UTF-16 units. */
const lspPosition = (text: string, offset: number): Position => {
  const lines = text.slice(0, offset).split(/\r\n|\r|\n/);
  return { line: lines.length - 1, character: lines.at(-1)?.length ?? 0 };
};

/**
 * The copy the drawer should ask about, the value typed in a place, as the writer writes it; and
 * the position of the end of the value in it.
 */
const copyOf = (edit: ValueEdit, typed: string) => {
  const result = editWorkflow(PATH, TEXT, edit);
  if ("refused" in result) throw new Error(result.refused);
  const marked = applyChanges(TEXT, result.changes);
  const text = marked.replace(SENTINEL, typed);
  return { text, position: lspPosition(text, marked.indexOf(SENTINEL) + typed.length) };
};
const sentinel = { expression: SENTINEL };

type Screen = Awaited<ReturnType<typeof open>>;

/** The drawer of the if, and its condition; the if chosen first, unless it is already. */
const condition = async (screen: Screen, { choose = true } = {}) => {
  if (choose) await screen.getByRole("button", { name: /^input\.amount .* Si/ }).click();
  const drawer = screen.getByRole("complementary", { name: /· Si$/ });
  const field = drawer.getByRole("group", { name: "Condition", exact: true }).getByRole("textbox");
  await expect.element(field).toHaveValue("input.amount > 100");
  return { drawer, field };
};

/** Ctrl Espace: asks TypeScript where the caret is. */
const invoke = () => userEvent.keyboard("{Control>} {/Control}");

describe("the completion of an expression in the drawer", () => {
  it("asks TypeScript in a copy beside the file, the value typed in its place, the file itself untouched", async () => {
    const screen = await open();
    const { field } = await condition(screen);
    await field.fill("input.");

    await expect.poll(options, SOON).toEqual(["amount", "order_id"]);
    const expected = copyOf({ kind: "condition", at: atOf("if"), value: sentinel }, "input.");
    expect(syncsOf(COPY).map((message) => message.params)).toEqual([
      { textDocument: { uri: COPY, languageId: "typescript", version: 1, text: expected.text } },
    ]);
    expect(questions().map((message) => message.params)).toEqual([
      {
        textDocument: { uri: COPY },
        position: expected.position,
        context: { triggerKind: 2, triggerCharacter: "." },
      },
    ]);
    expect(document.activeElement).toBe(field.element());
    // The file itself: opened by the Code view as it is, and never changed, nor saved.
    expect(methodsOf(FILE)).toEqual(["textDocument/didOpen"]);
    expect(syncsOf(FILE)[0]?.params?.textDocument?.text).toBe(TEXT);
    expect(code()).not.toContain("if (input.)");
    await pause(800);
    expect(methodsOf(FILE)).toEqual(["textDocument/didOpen"]);
    expect(saves).toEqual([]);
    expect(formats).toEqual([]);
    expect(crashes).toEqual([]);
  });

  it("writes the condition once, on Entrée, after an option is picked", async () => {
    const screen = await open();
    const { field } = await condition(screen);
    await field.fill("input.");
    await expect.poll(options, SOON).toEqual(["amount", "order_id"]);
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await expect.element(field).toHaveValue("input.order_id");
    await pause(300);
    expect(formats).toEqual([]);

    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain("if (input.order_id) {");
    await expect.poll(() => saves.at(-1), SOON).toContain("if (input.order_id) {");
    expect(formats).toHaveLength(1);
  });

  it("completes the fields of an emission and of a wait, and the address, headers and body of an HTTP step", async () => {
    const screen = await open();
    /** Types in a value as an expression, and checks the copy asked about. */
    const complete = async (
      group: ReturnType<typeof screen.getByRole>,
      edit: ValueEdit,
      typed: string,
      shown: string[],
    ) => {
      await group.getByRole("button", { name: "Expression" }).click();
      const field = group.getByRole("textbox");
      const before = questions().length;
      await field.fill(typed);
      await expect.poll(options, SOON).toEqual(shown);
      const asked = questions().at(-1)!;
      expect(questions()).toHaveLength(before + 1);
      const expected = copyOf(edit, typed);
      expect(asked.text).toBe(expected.text);
      expect(asked.params?.position).toEqual(expected.position);
      // Back as the code says, nothing written.
      await userEvent.keyboard("{Escape}{Escape}");
    };

    await screen.getByRole("button", { name: /^Alors Émettre/ }).click();
    const emission = screen
      .getByRole("complementary", { name: "Émettre · Émettre" })
      .getByRole("region", { name: "Données envoyées" });
    const emit = atOf("emit");
    await complete(
      emission.getByRole("group", { name: "order_id", exact: true }),
      { kind: "field", at: emit, in: "payload", name: "order_id", value: sentinel },
      "input.",
      ["amount", "order_id"],
    );
    // A field added, still without a name.
    await emission.getByRole("button", { name: "Ajouter un champ" }).click();
    await complete(
      emission.getByRole("group", { name: "Valeur", exact: true }),
      { kind: "field", at: emit, in: "payload", name: ANY_FIELD, value: sentinel },
      "input.",
      ["amount", "order_id"],
    );
    await emission.getByRole("button", { name: "Annuler" }).click();

    await screen.getByRole("button", { name: /^delivered Attendre/ }).click();
    const match = screen
      .getByRole("complementary", { name: "delivered · Attendre" })
      .getByRole("region", { name: "Correspondance" });
    await complete(
      match.getByRole("group", { name: "order_id", exact: true }),
      { kind: "field", at: atOf("wait"), in: "match", name: "order_id", value: sentinel },
      "input.",
      ["amount", "order_id"],
    );

    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const step = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    const at = atOf("step");
    const members = ["length", "toUpperCase"];
    await complete(
      step.getByRole("group", { name: "Adresse", exact: true }),
      { kind: "request", at, url: sentinel },
      "orderId.",
      members,
    );
    await complete(
      step
        .getByRole("region", { name: "En-têtes" })
        .getByRole("group", { name: "Accept", exact: true }),
      { kind: "field", at, in: "headers", name: "Accept", value: sentinel },
      "orderId.",
      members,
    );
    await complete(
      step
        .getByRole("region", { name: "Corps" })
        .getByRole("group", { name: "order", exact: true }),
      { kind: "field", at, in: "body", name: "order", value: sentinel },
      "orderId.",
      members,
    );
    expect(formats).toEqual([]);
    expect(crashes).toEqual([]);
  });

  it("completes an input of a step's call where the call is: with the names of run, not those of the step", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const orderId = screen
      .getByRole("complementary", { name: "label · Appel HTTP" })
      .getByRole("region", { name: "Entrées" })
      .getByRole("group", { name: "orderId", exact: true });
    await orderId.getByRole("button", { name: "Expression" }).click();
    await orderId.getByRole("textbox").fill("input.");

    await expect.poll(options, SOON).toEqual(["amount", "order_id"]);
    const asked = questions().at(-1)!;
    const expected = copyOf(
      { kind: "argument", at: atOf("step"), index: 0, value: sentinel },
      "input.",
    );
    expect(asked.text).toBe(expected.text);
    expect(asked.params?.position).toEqual(expected.position);
    expect(asked.text?.split("\n")[asked.params!.position!.line]).toBe(
      "    const label = await this.label(input.);",
    );
    expect(formats).toEqual([]);
  });

  it("offers what a step written as a method can read: its parameters", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const address = screen
      .getByRole("complementary", { name: "label · Appel HTTP" })
      .getByRole("group", { name: "Adresse", exact: true });
    await address.getByRole("button", { name: "Expression" }).click();
    await address.getByRole("textbox").fill("ord");

    // Its parameter first, then a name that holds the word.
    await expect.poll(options, SOON).toEqual(["orderId", "ShipOrderWorkflow"]);
    const asked = questions().at(-1)!;
    const line = asked.text?.split("\n")[asked.params!.position!.line];
    expect(line).toBe("      url: ord,");
  });

  it("offers no step, no name declared further down, no import to add, no snippet", async () => {
    const screen = await open();
    const { field } = await condition(screen);
    await field.fill("");
    await invoke();

    // By TypeScript's rank, then by label: the names of the scope and the class, then the globals.
    await expect.poll(options, SOON).toEqual(["delivered", "input", "ShipOrderWorkflow", "Math"]);
    expect(questions().at(-1)?.params?.context).toEqual({ triggerKind: 1 });
  });

  it("replaces the dot with what TypeScript gives after an optional name", async () => {
    const screen = await open();
    const { field } = await condition(screen);
    await field.fill("delivered.");
    await expect.poll(options, SOON).toEqual(["delivered_at", "order_id"]);
    await userEvent.keyboard("o");
    await expect.poll(options).toEqual(["order_id"]);
    await userEvent.keyboard("{ArrowDown}{Enter}");

    await expect.element(field).toHaveValue("delivered?.order_id");
    // Taken, it asks nothing: its own change is not typing.
    await pause(300);
    expect(questions()).toHaveLength(1);
    expect(options()).toEqual([]);
  });

  it("asks with the characters TypeScript declares only; an answer in error opens nothing", async () => {
    const screen = await open();
    const { field } = await condition(screen);
    await field.fill("input.");
    await expect.poll(options, SOON).toEqual(["amount", "order_id"]);
    await userEvent.keyboard('{Escape}order_id === "');
    await expect
      .poll(() => questions().at(-1)?.params?.context, SOON)
      .toEqual({ triggerKind: 2, triggerCharacter: '"' });
    // Characters TypeScript 7 declares, which mean nothing in an expression: no question.
    const count = questions().length;
    await userEvent.keyboard("(/@<#*`");
    await pause(400);
    expect(questions()).toHaveLength(count);
    // Asked, whatever comes before the caret.
    await invoke();
    await expect.poll(() => questions().at(-1)?.params?.context, SOON).toEqual({ triggerKind: 1 });
    const triggers = questions().flatMap(
      (message) => message.params?.context?.triggerCharacter ?? [],
    );
    expect(triggers.every((trigger) => [".", '"', "'"].includes(trigger))).toBe(true);
    expect(errors).toEqual([]);

    // An answer in error: nothing opens, and TypeScript is still there.
    failCompletions = true;
    await field.fill("input.");
    await expect.poll(() => errors, SOON).toEqual([-32603]);
    await pause(300);
    expect(options()).toEqual([]);
    failCompletions = false;
    await invoke();
    await expect.poll(options, SOON).toEqual(["amount", "order_id"]);
    expect(crashes).toEqual([]);
    expect(connections).toBe(1);
  });

  it("offers the literals of a union in a string opened after a comparison, either quote, and takes one inside it", async () => {
    const screen = await open();
    const { field } = await condition(screen);
    await field.fill("input.status === '");
    await expect.poll(options, SOON).toEqual(["cancelled", "paid", "pending"]);
    const single = questions().at(-1)!;
    expect(single.params?.context).toEqual({ triggerKind: 2, triggerCharacter: "'" });
    // Asked in a copy where the string is closed after the caret; the field keeps what is typed.
    expect(single.text?.split("\n")[single.params!.position!.line]).toBe(
      "    if (input.status === '') {",
    );
    await expect.element(field).toHaveValue("input.status === '");

    await userEvent.keyboard("{Escape}");
    await field.fill('input.status === "');
    await expect.poll(options, SOON).toEqual(["cancelled", "paid", "pending"]);
    expect(questions().at(-1)?.params?.context).toEqual({
      triggerKind: 2,
      triggerCharacter: '"',
    });
    await userEvent.keyboard("p");
    await expect.poll(options).toEqual(["paid", "pending"]);
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await expect.element(field).toHaveValue('input.status === "pending');
    expect(questions()).toHaveLength(2);

    // The string closed as it is typed, the condition is written.
    await userEvent.keyboard('"{Enter}');
    await expect.poll(() => formats.at(-1), SOON).toContain('if (input.status === "pending") {');
    expect(errors).toEqual([]);
    expect(crashes).toEqual([]);
  });

  it("offers the literals in a string opened before another literal of the same quote, as when the first of two comparisons is typed again: the copy closes it at the caret", async () => {
    const screen = await open();
    const { field } = await condition(screen);
    // The first literal deleted, its quotes with it.
    await field.fill('input.status ===  || input.status === "paid"');
    await expect.poll(() => questions().length, SOON).toBe(1);
    const element = field.element() as HTMLInputElement;
    element.setSelectionRange(17, 17);
    await userEvent.keyboard('"');

    await expect.poll(options, SOON).toEqual(["cancelled", "paid", "pending"]);
    const asked = questions().at(-1)!;
    expect(asked.params?.context).toEqual({ triggerKind: 2, triggerCharacter: '"' });
    // The quote of `"paid"` opens that string: the one typed is closed at the caret.
    const line = asked.text?.split("\n")[asked.params!.position!.line] ?? "";
    expect(line).toBe('    if (input.status === "" || input.status === "paid") {');
    expect(asked.params?.position?.character).toBe(line.indexOf('"') + 1);
    await expect.element(field).toHaveValue('input.status === " || input.status === "paid"');

    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect
      .element(field)
      .toHaveValue('input.status === "cancelled || input.status === "paid"');
    await userEvent.keyboard('"{Enter}');
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('if (input.status === "cancelled" || input.status === "paid") {');
    expect(errors).toEqual([]);
    expect(crashes).toEqual([]);
  });

  it("swaps a literal whole on Ctrl Espace inside it, the caret in its word or the word selected: the copy is the value as typed", async () => {
    const screen = await open();
    const { field } = await condition(screen);
    await field.fill('input.status === "pending"');
    // Asked on the closing quote typed: nothing there.
    await expect.poll(() => questions().length, SOON).toBe(1);
    const element = field.element() as HTMLInputElement;

    // `"p‸ending"`: the literals that start with `p`, over the whole literal.
    element.setSelectionRange(19, 19);
    await invoke();
    await expect.poll(options, SOON).toEqual(["paid", "pending"]);
    const asked = questions().at(-1)!;
    expect(asked.params?.context).toEqual({ triggerKind: 1 });
    expect(asked.text?.split("\n")[asked.params!.position!.line]).toBe(
      '    if (input.status === "pending") {',
    );
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect.element(field).toHaveValue('input.status === "paid"');

    // The literal selected, as a double click selects it: its closing quote stays.
    element.setSelectionRange(18, 22);
    await invoke();
    await expect.poll(options, SOON).toEqual(["cancelled", "paid", "pending"]);
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect.element(field).toHaveValue('input.status === "cancelled"');

    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain('if (input.status === "cancelled") {');
    expect(errors).toEqual([]);
    expect(crashes).toEqual([]);
  });

  it('offers the members after `input["` in a field followed by another: the copy closes the string with its bracket', async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^Alors Émettre/ }).click();
    const orderId = screen
      .getByRole("complementary", { name: "Émettre · Émettre" })
      .getByRole("region", { name: "Données envoyées" })
      .getByRole("group", { name: "order_id", exact: true });
    await orderId.getByRole("button", { name: "Expression" }).click();
    const field = orderId.getByRole("textbox");
    await field.fill('input["');

    await expect.poll(options, SOON).toEqual(["amount", "order_id"]);
    const asked = questions().at(-1)!;
    expect(asked.params?.context).toEqual({ triggerKind: 2, triggerCharacter: '"' });
    const line = asked.text?.split("\n")[asked.params!.position!.line] ?? "";
    expect(line).toBe(
      '      await emit("order.shipped", { order_id: input[""], amount: input.amount });',
    );
    expect(asked.params?.position?.character).toBe(line.indexOf('input["') + 'input["'.length);
    await expect.element(field).toHaveValue('input["');

    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await expect.element(field).toHaveValue('input["order_id');
    await userEvent.keyboard('"]{Enter}');
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('{ order_id: input["order_id"], amount: input.amount }');
    expect(errors).toEqual([]);
    expect(crashes).toEqual([]);
  });

  it('offers the members after `input["` typed before a string that holds a space, and the pick deletes nothing: the copy closes the string with its bracket', async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^Alors Émettre/ }).click();
    const orderId = screen
      .getByRole("complementary", { name: "Émettre · Émettre" })
      .getByRole("region", { name: "Données envoyées" })
      .getByRole("group", { name: "order_id", exact: true });
    await orderId.getByRole("button", { name: "Expression" }).click();
    const field = orderId.getByRole("textbox");
    await field.fill('input[ + " " + input.amount');
    await expect.poll(() => questions().length, SOON).toBe(1);
    const element = field.element() as HTMLInputElement;
    element.setSelectionRange(6, 6);
    await userEvent.keyboard('"');

    await expect.poll(options, SOON).toEqual(["amount", "order_id"]);
    const asked = questions().at(-1)!;
    expect(asked.params?.context).toEqual({ triggerKind: 2, triggerCharacter: '"' });
    // The quote of `" "` opens that string: sent as typed, `" + "` would be the key, and the
    // members would come over ` + `.
    const line = asked.text?.split("\n")[asked.params!.position!.line] ?? "";
    expect(line).toBe(
      '      await emit("order.shipped", { order_id: input[""] + " " + input.amount, amount: input.amount });',
    );
    expect(asked.params?.position?.character).toBe(line.indexOf('input["') + 'input["'.length);
    await expect.element(field).toHaveValue('input[" + " " + input.amount');

    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await expect.element(field).toHaveValue('input["order_id + " " + input.amount');
    await userEvent.keyboard('"]{Enter}');
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('{ order_id: input["order_id"] + " " + input.amount, amount: input.amount }');
    expect(errors).toEqual([]);
    expect(crashes).toEqual([]);
  });

  it("closes the copy with the drawer, on another part and on the Code view, and never changes it once closed", async () => {
    const screen = await open();
    const { drawer, field } = await condition(screen);
    await field.fill("input.");
    await expect.poll(options, SOON).toEqual(["amount", "order_id"]);
    // The list, the value put back, the drawer.
    await userEvent.keyboard("{Escape}{Escape}{Escape}");
    await expect.element(drawer).not.toBeInTheDocument();
    await expect
      .poll(() => methodsOf(COPY))
      .toEqual(["textDocument/didOpen", "textDocument/didClose"]);

    // Opened again at the next question.
    const again = await condition(screen);
    await again.field.fill("delivered.");
    await expect.poll(options, SOON).toEqual(["delivered_at", "order_id"]);
    await userEvent.keyboard("{Escape}{Escape}");
    // Another part.
    await screen.getByRole("button", { name: /^Alors Émettre/ }).click();
    await expect
      .poll(() => methodsOf(COPY).slice(2))
      .toEqual(["textDocument/didOpen", "textDocument/didClose"]);
    const orderId = screen
      .getByRole("complementary", { name: "Émettre · Émettre" })
      .getByRole("group", { name: "order_id", exact: true });
    await orderId.getByRole("button", { name: "Expression" }).click();
    await orderId.getByRole("textbox").fill("input.");
    await expect.poll(options, SOON).toEqual(["amount", "order_id"]);
    await userEvent.keyboard("{Escape}{Escape}");
    // The Code view.
    await screen.getByRole("button", { name: "Code", exact: true }).click();
    await expect
      .poll(() => methodsOf(COPY).slice(4))
      .toEqual(["textDocument/didOpen", "textDocument/didClose"]);

    // Back on the steps: opened at the next question only, with its own version.
    await screen.getByRole("button", { name: "Organigramme", exact: true }).click();
    const back = await condition(screen);
    await pause(300);
    expect(methodsOf(COPY)).toHaveLength(6);
    await back.field.click();
    await userEvent.keyboard("{End}");
    await invoke();
    await expect.poll(() => methodsOf(COPY)).toHaveLength(7);
    expect(syncsOf(COPY).map((message) => message.params?.textDocument?.version)).toEqual([
      1,
      undefined,
      2,
      undefined,
      3,
      undefined,
      4,
    ]);
    expect(crashes).toEqual([]);
  });

  it("opens the copy once in StrictMode", async () => {
    const screen = await open({ strict: true });
    const { field } = await condition(screen);
    await field.fill("input.");
    await expect.poll(options, SOON).toEqual(["amount", "order_id"]);
    await userEvent.keyboard("{Escape}");
    await field.fill("delivered.");
    await expect.poll(options, SOON).toEqual(["delivered_at", "order_id"]);

    expect(methodsOf(COPY)).toEqual(["textDocument/didOpen", "textDocument/didChange"]);
    expect(crashes).toEqual([]);
  });

  it("says why nothing is offered while the branch is not installed, and opens the copy in the server a reconnection starts", async () => {
    closeWith = 4409;
    const screen = await open();
    const { field } = await condition(screen);
    await field.click();
    await userEvent.keyboard("{End}");
    await invoke();
    await expect
      .poll(announced, SOON)
      .toBe("TypeScript attend l'installation de la branche : lancez ses vérifications.");
    expect(options()).toEqual([]);
    // That nothing is asked meanwhile cannot be seen here: the fake records nothing on a
    // connection it closes. The tests of expression-completion.ts check it.

    // « Reconnecter » is in the bar of the Code view.
    closeWith = undefined;
    await screen.getByRole("button", { name: "Code", exact: true }).click();
    await screen.getByRole("button", { name: "Reconnecter" }).click();
    await expect.element(screen.getByText("TypeScript prêt")).toBeVisible();
    // The drawer is still there, on its part.
    await screen.getByRole("button", { name: "Organigramme", exact: true }).click();
    const back = await condition(screen, { choose: false });
    await back.field.click();
    await userEvent.keyboard("{End}");
    await invoke();
    await expect.poll(() => questions().length, SOON).toBe(1);
    expect(connections).toBe(2);
    expect(syncsOf(COPY).map((message) => [message.method, message.connection])).toEqual([
      ["textDocument/didOpen", 2],
    ]);
    expect(crashes).toEqual([]);
  });

  it("says on Ctrl Espace that TypeScript stopped when it stops during the question", async () => {
    stopOnCompletion = true;
    const screen = await open();
    const { field } = await condition(screen);
    await field.click();
    await userEvent.keyboard("{End}");
    await invoke();
    await expect.poll(() => questions().length, SOON).toBe(1);

    // Why nothing comes; not « Aucune proposition ici. », which says TypeScript has nothing there.
    await expect.poll(announced, SOON).toBe(STATUS_TEXT.unavailable.text);
    expect(options()).toEqual([]);
    expect(document.activeElement).toBe(field.element());
  });

  it("asks nothing while « Fusionner » runs, and sends the merged text at the next question", async () => {
    // A draft the branch went past, whose merge waits for the test.
    const DRAFTED = { base: HEAD, baseSha: "a".repeat(40), updatedAt: "2026-11-25T10:00:00.000Z" };
    const draft = { stored: TEXT, stale: true };
    let release = () => {};
    const merging = new Promise<void>((resolve) => {
      release = resolve;
    });
    onTestFinished(() => release());
    worker.use(
      http.get("*/projects/:projectId/repository/drafts", () =>
        HttpResponse.json({
          branch: "main",
          head: HEAD,
          drafts: [
            { path: PATH, kind: "modified", ...DRAFTED, stale: draft.stale, conflicted: false },
          ],
        }),
      ),
      http.get("*/projects/:projectId/repository/drafts/file", () =>
        HttpResponse.json({ branch: "main", path: PATH, content: draft.stored, ...DRAFTED }),
      ),
      http.post("*/projects/:projectId/repository/drafts/merge", async () => {
        await merging;
        draft.stored = draft.stored.replace("version: 1", "version: 2");
        draft.stale = false;
        return HttpResponse.json({
          conflicts: 0,
          deleted: false,
          draft: {
            branch: "main",
            path: PATH,
            content: draft.stored,
            ...DRAFTED,
            base: "b".repeat(40),
          },
        });
      }),
    );
    const screen = await open();
    const { field } = await condition(screen);
    await field.click();
    await userEvent.keyboard("{End}");
    await invoke();
    await expect.poll(() => questions().length, SOON).toBe(1);
    expect(syncsOf(COPY).at(-1)?.text).toContain("version: 1");

    await screen.getByRole("button", { name: "Fusionner" }).click();
    await expect.element(field).toHaveAttribute("readonly");
    const sent = received.length;
    await field.click();
    await userEvent.keyboard("{End}");
    await invoke();
    await userEvent.keyboard(" && input.");
    await pause(400);
    expect(
      received.slice(sent).filter((message) => message.params?.textDocument?.uri === COPY),
    ).toEqual([]);
    await expect.element(field).toHaveValue("input.amount > 100");

    release();
    await expect.poll(code, SOON).toContain("version: 2");
    await expect.element(field).not.toHaveAttribute("readonly");
    await field.click();
    await userEvent.keyboard("{End}");
    await invoke();
    await expect.poll(() => questions().length, SOON).toBe(2);
    expect(syncsOf(COPY).at(-1)?.text).toContain("version: 2");
    expect(crashes).toEqual([]);
  });

  it("cancels a question typed past, and shows only the last answer", async () => {
    const holding: Held[] = [];
    held = holding;
    const screen = await open();
    const { field } = await condition(screen);
    await field.fill("inp");
    await expect.poll(() => questions().length, SOON).toBe(1);
    const first = questions()[0]!.id;
    // Still in the word: the question on its way is kept.
    await userEvent.keyboard("ut");
    await pause(400);
    expect(questions()).toHaveLength(1);
    expect(received.some((message) => message.method === "$/cancelRequest")).toBe(false);

    // A dot: it is given up, and the members are asked.
    await userEvent.keyboard(".");
    await expect.poll(() => questions().length, SOON).toBe(2);
    expect(
      received.filter((message) => message.method === "$/cancelRequest").map((m) => m.params),
    ).toEqual([{ id: first }]);
    // The first answer crosses the cancellation, late.
    for (const answer of holding) answer.send();
    await expect.poll(options, SOON).toEqual(["amount", "order_id"]);
    await pause(300);
    expect(options()).toEqual(["amount", "order_id"]);
  });

  it("shares one copy among the values of a drawer", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const step = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    const fields = [
      step.getByRole("group", { name: "Adresse", exact: true }),
      step
        .getByRole("region", { name: "En-têtes" })
        .getByRole("group", { name: "Accept", exact: true }),
      step
        .getByRole("region", { name: "Corps" })
        .getByRole("group", { name: "order", exact: true }),
    ];
    for (const group of fields) {
      await group.getByRole("button", { name: "Expression" }).click();
      await group.getByRole("textbox").fill("orderId.");
      await expect.poll(options, SOON).toEqual(["length", "toUpperCase"]);
      // Asked again with nothing changed: the copy is not sent again.
      await userEvent.keyboard("{Escape}");
      await invoke();
      await expect.poll(options, SOON).toEqual(["length", "toUpperCase"]);
      await userEvent.keyboard("{Escape}{Escape}");
    }

    expect(questions()).toHaveLength(6);
    expect(methodsOf(COPY)).toEqual([
      "textDocument/didOpen",
      "textDocument/didChange",
      "textDocument/didChange",
    ]);
    expect(crashes).toEqual([]);
  });

  it("asks at the right place past characters outside the BMP", async () => {
    const screen = await open();
    const { field } = await condition(screen);
    await field.fill('"🎉" + input.');

    await expect.poll(options, SOON).toEqual(["amount", "order_id"]);
    const asked = questions().at(-1)!;
    const line = asked.text?.split("\n")[asked.params!.position!.line] ?? "";
    expect(line).toBe('    if ("🎉" + input.) {');
    // In UTF-16 units, as JavaScript counts: the emoji counts two.
    expect(asked.params?.position?.character).toBe(line.indexOf("input.") + "input.".length);
  });

  it("shows options as text, and never asks TypeScript to resolve one", async () => {
    extraMembers = [{ label: '<img src="x" onerror="alert(1)">', kind: 5, sortText: "11" }];
    const screen = await open();
    const { field } = await condition(screen);
    await field.fill("input.");

    await expect
      .poll(options, SOON)
      .toEqual(['<img src="x" onerror="alert(1)">', "amount", "order_id"]);
    expect(document.querySelector('[role="listbox"] img')).toBeNull();
    // Chosen one after the other: none is resolved.
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    await pause(300);
    expect(received.some((message) => message.method === "completionItem/resolve")).toBe(false);
    expect(crashes).toEqual([]);
  });

  it("lists the fields of a result under its name in the list of references, asked in the copy at the place of the value, and writes the one picked", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^Alors Émettre/ }).click();
    const field = screen
      .getByRole("complementary", { name: "Émettre · Émettre" })
      .getByRole("group", { name: "order_id", exact: true })
      .getByRole("combobox");
    await expect.element(field).toHaveValue("input.order_id");
    await field.click();

    // The names the code has there, one after the other; not those of the file.
    await expect.poll(() => questions().length, SOON).toBe(2);
    await pause(300);
    expect(questions()).toHaveLength(2);
    const place = { kind: "field", at: atOf("emit"), in: "payload", name: "order_id" } as const;
    for (const [index, name] of ["input", "delivered"].entries()) {
      const asked = questions()[index]!;
      const expected = copyOf({ ...place, value: sentinel }, `${name}.`);
      expect(asked.text).toBe(expected.text);
      expect(asked.params?.position).toEqual(expected.position);
      expect(asked.params?.context).toEqual({ triggerKind: 2, triggerCharacter: "." });
    }

    await field.fill("deliv");
    // The import, without its members.
    await expect
      .poll(options, SOON)
      .toEqual([
        "delivered",
        "delivered?.delivered_at",
        "delivered?.order_id",
        "orderDeliveredEvent",
      ]);
    await screen.getByRole("option", { name: "delivered?.order_id" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        'await emit("order.shipped", { order_id: delivered?.order_id, amount: input.amount });',
      );
    await expect.poll(() => saves.at(-1), SOON).toContain("order_id: delivered?.order_id");
    expect(formats).toHaveLength(1);
    expect(crashes).toEqual([]);
  });
});
