import type { SyntaxNode } from "@lezer/common";

import { readFile } from "./read-file";
import { argumentsOf, children, findAll, Source } from "./syntax";
import type { IndexedWorkflow, OutlineNode } from "./types";
import { calleeOf, ENGINE_MODULE, pathOf, walkOutline } from "./workflow";

// What the editor changes in a workflow, written as small changes of its text where the index
// says each part is (ADR 0019, revised 2026-11-25): the rest of the file stays as it is written.
// The code a change writes is already formatted, with the indentation of the place it goes.

/** A change of the text, as CodeMirror takes it: the range it replaces, in the text as it was. */
export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

/** What an edit gives: the changes, or why it cannot be made, in French. */
export type EditResult = { changes: TextChange[] } | { refused: string };

/** An element another file declares: the name the file imports it by, and where from. */
export interface Imported {
  local: string;
  from: string;
}

/** A part the editor adds. */
export type NewPart =
  | { kind: "step"; name: string; does: "code" }
  | { kind: "step"; name: string; does: "http"; method: string; url: string }
  | { kind: "sleep"; key: string; duration: string }
  | { kind: "wait"; key: string; event: Imported; timeout?: string }
  | { kind: "emit"; event: Imported }
  | { kind: "fail"; status: number; message: string }
  | { kind: "group"; key: string }
  | { kind: "if"; condition: string }
  | { kind: "try" }
  | { kind: "for"; item: string; over: string };

/** Where a new part goes: after a part, or first in a block (`run`, or a part that holds others). */
export type PartPlace =
  | { after: number }
  | { first: "run" }
  | { first: number; branch?: "try" | "catch" | "finally" | "then" | "else" };

/**
 * An edit of a part of a workflow, the part named by where it starts (`at.from` in its outline):
 * its settings, its removal, or a new part.
 */
export type Edit =
  | { kind: "attempts"; at: number; attempts: number | undefined }
  | { kind: "backoff"; at: number; backoff: string | undefined }
  /** What the run goes on with when the step fails for good, as code; undefined: the run stops. */
  | { kind: "on-failure"; at: number; skipWith: string | undefined }
  | { kind: "duration"; at: number; duration: string }
  | { kind: "timeout"; at: number; timeout: string | undefined }
  | { kind: "failure"; at: number; status: number; message: string }
  | { kind: "scope"; at: number; scope: "block" | "run" }
  | { kind: "remove"; at: number }
  /**
   * The name of a part: the method of a step written as one (its calls and what names it as an
   * undo with it), or the key of a step written in place, a group, a sleep or a wait.
   */
  | { kind: "rename"; at: number; name: string }
  | { kind: "insert"; place: PartPlace; part: NewPart };

/** The text once its changes are made. */
export function applyChanges(text: string, changes: readonly TextChange[]) {
  let result = text;
  for (const change of [...changes].toSorted((a, b) => b.from - a.from || b.to - a.to)) {
    result = result.slice(0, change.from) + change.insert + result.slice(change.to);
  }
  return result;
}

/** A duration as the engine reads it: `500ms`, `5s`, `2h`, `7d`. */
const DURATION = /^\d+(ms|s|m|h|d)$/;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
/** The longest line the formatter keeps on one line. */
const LINE_WIDTH = 100;

class Refusal extends Error {}

const refuse = (reason: string): never => {
  throw new Refusal(reason);
};

/** The whitespace a line starts with. */
const indentOf = (line: string) => /^[ \t]*/.exec(line)?.[0] ?? "";

/** `"text"`, as the formatter writes a string. */
const quoted = (value: string) => JSON.stringify(value);

class WorkflowEditor {
  readonly source: Source;
  readonly workflows: IndexedWorkflow[];
  private readonly changes: TextChange[] = [];

  constructor(
    readonly path: string,
    readonly text: string,
  ) {
    this.source = new Source(text);
    this.workflows = readFile(path, text).elements.filter(
      (element): element is IndexedWorkflow => element.kind === "workflow",
    );
  }

  get result(): TextChange[] {
    return this.changes;
  }

  change(from: number, to: number, insert: string) {
    if (from === to && insert === "") return;
    this.changes.push({ from, to, insert });
  }

  /** The part that starts at `at`, and its workflow: never what undoes it, which starts there too. */
  part(at: number) {
    for (const workflow of this.workflows) {
      let found: OutlineNode | undefined;
      walkOutline(workflow.outline, (node) => {
        if (!found && node.at.from === at) found = node;
      });
      if (found) return { node: found, workflow };
    }
    return refuse("Cette partie n'est plus dans le code : il a changé depuis.");
  }

  /** The node of the tree that starts at `from` and is one of `names`. */
  syntaxAt(from: number, ...names: string[]): SyntaxNode {
    let node: SyntaxNode | null = this.source.top.resolveInner(from, 1);
    while (node) {
      if (node.from === from && names.includes(node.name)) return node;
      node = node.parent;
    }
    return refuse("Cette partie n'est plus dans le code : il a changé depuis.");
  }

  /** The start of the line of an offset, and its text. */
  lineAt(offset: number) {
    const from = this.text.lastIndexOf("\n", offset - 1) + 1;
    const end = this.text.indexOf("\n", offset);
    const to = end === -1 ? this.text.length : end;
    return { from, to, text: this.text.slice(from, to) };
  }

  /** What one level of the file indents by: what `run` is indented by in its class. */
  get unit() {
    const first = /^([ \t]+)\S/m.exec(this.text)?.[1];
    return first && first.length <= 8 ? first : "  ";
  }

  /**
   * The function `run` of a workflow: its method, or the `run` of `defineWorkflow` (a method of
   * its object, or a property whose value is a function).
   */
  runOf(workflow: IndexedWorkflow): SyntaxNode {
    const named = (node: SyntaxNode) => {
      const name = node.getChild("PropertyDefinition");
      return name !== null && this.source.of(name) === "run";
    };
    const [run] = findAll(
      this.source.top,
      (node) =>
        (node.name === "MethodDeclaration" || node.name === "Property") &&
        node.from >= workflow.at.from &&
        node.to <= workflow.at.to &&
        named(node),
    );
    return run ?? refuse("Ce workflow n'a pas de méthode run.");
  }

  /** The block of a function: a method, or a property whose value is a function. */
  bodyOf(run: SyntaxNode): SyntaxNode {
    const own = run.getChild("Block");
    if (own) return own;
    const value = this.propertyValue(run);
    const body = value?.lastChild;
    return body?.name === "Block"
      ? body
      : refuse("run n'a pas de corps : modifiez-le dans le code.");
  }

  /** The body of the class of a workflow; none for `defineWorkflow`. */
  classBodyOf(workflow: IndexedWorkflow) {
    const declarations = findAll(this.source.top, (node) => node.name === "ClassDeclaration");
    for (const declaration of declarations) {
      const body = declaration.getChild("ClassBody");
      if (body && body.from <= workflow.at.to && body.to >= workflow.at.to - 1) return body;
    }
    return undefined;
  }

  classOf(workflow: IndexedWorkflow) {
    return (
      this.classBodyOf(workflow) ??
      refuse("Ce workflow n'est pas une classe : modifiez-le dans le code.")
    );
  }

  /** The methods of a class body by name, the constructor left out. */
  methodsOf(body: SyntaxNode) {
    const methods = new Map<string, SyntaxNode>();
    for (const method of body.getChildren("MethodDeclaration")) {
      const name = method.getChild("PropertyDefinition");
      if (name) methods.set(this.source.of(name), method);
    }
    return methods;
  }

  /** `@Step(…)` of a method: its decorator, and the call in it when it has one. */
  stepDecorator(method: SyntaxNode) {
    for (const decorator of method.getChildren("Decorator")) {
      const call = decorator.getChild("CallExpression");
      const callee = call ? call.firstChild : decorator.getChild("VariableName");
      if (callee?.name === "VariableName" && this.source.of(callee) === "Step") {
        return { decorator, call };
      }
    }
    return undefined;
  }

  // --- Settings: a property of an object of options ---------------------------------------

  /**
   * Sets a property of the options a call takes at `index` (an object), or takes it off: the
   * object is added when the call has none, and goes when its last property does.
   */
  setOption(call: SyntaxNode, index: number, key: string, value: string | undefined) {
    const list = call.getChild("ArgList");
    if (!list) return refuse("Cet appel n'a pas d'arguments à modifier.");
    const args = argumentsOf(call);
    const object = args[index];
    if (object && object.name !== "ObjectExpression") {
      return refuse("Ses options ne sont pas écrites telles quelles : modifiez-les dans le code.");
    }
    if (!object) {
      if (value === undefined) return;
      if (args.length < index) return refuse("Cet appel n'a pas les arguments attendus.");
      const before = args.at(-1);
      this.change(
        before ? before.to : list.from + 1,
        before ? before.to : list.from + 1,
        `${before ? ", " : ""}{ ${key}: ${value} }`,
      );
      return;
    }
    this.setProperty(object, key, value, () => {
      // Its last property gone: the object goes, and the comma before it.
      const previous = args[index - 1];
      this.change(previous ? previous.to : object.from, object.to, "");
    });
  }

  /** Sets a property of an object literal, or takes it off; `emptied` when none would be left. */
  setProperty(
    object: SyntaxNode,
    key: string,
    value: string | undefined,
    emptied: () => void = () => this.change(object.from, object.to, "{}"),
  ) {
    const properties = object.getChildren("Property");
    const existing = properties.find((property) => this.propertyName(property) === key);
    if (value !== undefined) {
      if (existing) {
        const valueNode = this.propertyValue(existing);
        if (!valueNode) return refuse(`L'option ${key} n'est pas écrite telle quelle.`);
        this.change(valueNode.from, valueNode.to, value);
        return;
      }
      const last = properties.at(-1);
      if (!last) {
        this.change(object.from, object.to, `{ ${key}: ${value} }`);
        return;
      }
      const multiline = this.source.of(object).includes("\n");
      const trailing = last.nextSibling?.name === "," ? last.nextSibling : null;
      if (multiline) {
        const indent = indentOf(this.lineAt(last.from).text);
        const at = trailing ? trailing.to : last.to;
        this.change(
          at,
          at,
          `${trailing ? "" : ","}\n${indent}${key}: ${value}${trailing ? "," : ""}`,
        );
      } else {
        this.change(last.to, last.to, `, ${key}: ${value}`);
      }
      return;
    }
    if (!existing) return;
    if (properties.length === 1) {
      emptied();
      return;
    }
    const index = properties.indexOf(existing);
    const next = properties[index + 1];
    const previous = properties[index - 1];
    if (next) this.change(existing.from, next.from, "");
    else if (previous) this.change(previous.to, existing.to, "");
  }

  propertyName(property: SyntaxNode) {
    const name = property.getChild("PropertyDefinition");
    return name ? this.source.of(name) : undefined;
  }

  propertyValue(property: SyntaxNode) {
    const name = property.getChild("PropertyDefinition");
    const colon = name?.nextSibling;
    return colon?.name === ":" ? colon.nextSibling : null;
  }

  /** The options of a step: those of its decorator, or the third argument of `step(…)`. */
  setStepOption(at: number, key: string, value: string | undefined) {
    const { node } = this.part(at);
    if (node.kind !== "step") return refuse("Ce réglage est celui d'une étape.");
    if (node.calls) {
      return refuse("Cette étape est celle d'une fonction : ses réglages sont dans son fichier.");
    }
    if (!node.method) {
      this.setOption(this.syntaxAt(at, "CallExpression"), 2, key, value);
      return;
    }
    const step = this.stepDecorator(this.syntaxAt(node.method.from, "MethodDeclaration"));
    if (!step) return refuse("Cette méthode n'est plus une étape.");
    if (!step.call) {
      // `@Step` alone: it takes its options in a call.
      if (value !== undefined)
        this.change(step.decorator.to, step.decorator.to, `({ ${key}: ${value} })`);
      return;
    }
    this.setOption(step.call, 0, key, value);
  }

  // --- Statements --------------------------------------------------------------------------

  /**
   * The statement a part is: the part itself, or the statement whose expression it is (`await
   * this.x()`, `const y = await this.x()`). A part inside another expression is not one.
   */
  statementOf(at: number, node: OutlineNode): SyntaxNode {
    const syntax = this.syntaxAt(
      at,
      "CallExpression",
      "ThrowStatement",
      "IfStatement",
      "ForStatement",
      "TryStatement",
      "ReturnStatement",
    );
    let statement: SyntaxNode = syntax;
    while (statement.parent && statement.parent.name !== "Block") {
      const parent: SyntaxNode = statement.parent;
      const wraps =
        parent.name === "AwaitExpression" ||
        parent.name === "ExpressionStatement" ||
        (parent.name === "VariableDeclaration" && node.kind !== "return") ||
        (parent.name === "ReturnStatement" && node.kind === "return");
      if (!wraps) {
        return refuse(
          "Cette partie est dans une autre expression (une condition, un return) : modifiez-la dans le code.",
        );
      }
      statement = parent;
    }
    if (!statement.parent) return refuse("Cette partie n'est pas une instruction de son bloc.");
    return statement;
  }

  /** The first statement of a block of code: refused when the code is not statements of a block. */
  codeStatement(from: number): SyntaxNode {
    let node: SyntaxNode | null = this.source.top.resolveInner(from, 1);
    while (node && node.from === from) {
      if (node.parent?.name === "Block") return node;
      node = node.parent;
    }
    return refuse("Ce code est une expression : ajoutez la partie dans la vue Code.");
  }

  /** The lines a statement takes, with the comments just above it, which belong to it. */
  linesOf(statement: SyntaxNode) {
    let { from } = this.lineAt(statement.from);
    const last = this.lineAt(statement.to);
    // Only the statement on its lines: else the statement alone goes.
    const alone =
      this.text.slice(from, statement.from).trim() === "" &&
      this.text.slice(statement.to, last.to).trim() === "";
    if (!alone) return undefined;
    for (;;) {
      const above = this.lineAt(Math.max(from - 1, 0));
      if (from === 0 || !above.text.trim().startsWith("//")) break;
      from = above.from;
    }
    return { from, to: last.to };
  }

  /**
   * Takes whole lines out of the file (`to` is the end of the last one), with a blank line around
   * them that would be left at the start or the end of a block, or next to another one.
   */
  removeLines(from: number, to: number) {
    const before = from >= 1 ? this.lineAt(from - 1) : undefined;
    const after = to < this.text.length ? this.lineAt(to + 1) : undefined;
    const blankBefore = before !== undefined && before.text.trim() === "";
    const blankAfter = after !== undefined && after.text.trim() === "";
    const opens = before !== undefined && /[{([]\s*$/.test(before.text);
    const closes = after !== undefined && /^\s*[}\])]/.test(after.text);
    const end = (offset: number) => Math.min(offset + 1, this.text.length);
    if (blankBefore && (blankAfter || closes)) this.change(before.from, end(to), "");
    else if (blankAfter && opens) this.change(from, end(after.to), "");
    else this.change(from, end(to), "");
  }

  // --- Renaming ----------------------------------------------------------------------------

  rename(at: number, name: string) {
    const { node, workflow } = this.part(at);
    if (!("key" in node)) return refuse("Cette partie n'a pas de nom.");
    if (name === node.key) return;
    if (node.kind === "step" && node.calls) {
      return refuse("Cette étape est celle d'une fonction : renommez-la dans son fichier.");
    }
    const call = this.syntaxAt(at, "CallExpression");
    if (node.kind === "step" && node.method) {
      // The method: its name, the calls of the class to it, and an undo that names it.
      if (!IDENTIFIER.test(name)) {
        return refuse(`« ${name} » n'est pas un identifiant : des lettres, des chiffres, _ et $.`);
      }
      const body = this.classOf(workflow);
      const methods = this.methodsOf(body);
      if (methods.has(name)) return refuse(`La classe a déjà une méthode ${name}.`);
      const method = this.syntaxAt(node.method.from, "MethodDeclaration");
      const methodName = method.getChild("PropertyDefinition");
      const old = methodName ? this.source.of(methodName) : undefined;
      if (!methodName || old === undefined)
        return refuse("Cette méthode n'a pas de nom à changer.");
      if (this.source.properties(this.stepOptions(method)).has("key")) {
        return refuse("Cette étape a une clé à elle (key) : changez-la dans le code.");
      }
      this.change(methodName.from, methodName.to, name);
      for (const member of findAll(body, (child) => child.name === "MemberExpression")) {
        const path = pathOf(member, this.source);
        const property = member.lastChild;
        if (path?.length === 2 && path[0] === "this" && path[1] === old && property) {
          this.change(property.from, property.to, name);
        }
      }
      for (const property of findAll(body, (child) => child.name === "Property")) {
        const value = this.propertyValue(property);
        if (this.propertyName(property) === "undo" && this.source.string(value) === old && value) {
          this.change(value.from, value.to, quoted(name));
        }
      }
      return;
    }
    if (name.trim() === "" || /["`\\]/.test(name)) {
      return refuse("Une clé est un texte, sans guillemets ni barre oblique inverse.");
    }
    switch (node.kind) {
      case "step":
      case "group": {
        const first = argumentsOf(call)[0];
        if (!first || first.name !== "String") {
          return refuse("Cette clé n'est pas écrite telle quelle : changez-la dans le code.");
        }
        this.change(first.from, first.to, quoted(name));
        return;
      }
      case "sleep":
      case "wait":
        this.setOption(call, 1, "key", quoted(name));
        return;
    }
  }

  /** The options object of the `@Step(…)` of a method, if it has one. */
  stepOptions(method: SyntaxNode) {
    const step = this.stepDecorator(method);
    return step?.call ? argumentsOf(step.call)[0] : undefined;
  }

  // --- Removal -----------------------------------------------------------------------------

  remove(at: number) {
    const { node, workflow } = this.part(at);
    if (node.kind === "code") return refuse("Un bloc de code se modifie dans la vue Code.");
    const statement = this.statementOf(at, node);
    // A name it declares that the code still reads: the code would not compile.
    if (statement.name === "VariableDeclaration") {
      const scope = statement.parent;
      for (const definition of findAll(statement, (child) => child.name === "VariableDefinition")) {
        const name = this.source.of(definition);
        const read = scope
          ? findAll(
              scope,
              (child) =>
                child.name === "VariableName" &&
                child.from > statement.to &&
                this.source.of(child) === name,
            )
          : [];
        if (read.length > 0) {
          return refuse(`${name} sert plus loin : retirez d'abord ce qui s'en sert.`);
        }
      }
    }
    // A return whose value is a part (`return waitFor(…)`): the part stays, awaited.
    if (statement.name === "ReturnStatement") {
      const value = statement.firstChild?.nextSibling;
      if (value && value.name !== ";" && this.holdsParts(value, workflow)) {
        const awaitedAlready = value.name === "AwaitExpression";
        this.change(
          statement.from,
          statement.to,
          `${awaitedAlready ? "" : "await "}${this.source.of(value)};`,
        );
        return;
      }
    }
    const lines = this.linesOf(statement);
    const removed = lines ?? { from: statement.from, to: statement.to };
    if (lines) this.removeLines(lines.from, lines.to);
    else this.change(statement.from, statement.to, "");
    const ranges = [removed];
    // The methods of the steps it called that nothing else calls now, and what undoes them.
    const body = this.classBodyOf(workflow);
    if (!body) {
      this.dropUnusedImports(ranges);
      return;
    }
    const methods = this.methodsOf(body);
    const pending = this.stepsCalledIn(statement, methods);
    const gone = new Set<string>();
    while (pending.length > 0) {
      const name = pending.pop() as string;
      if (gone.has(name) || name === "run") continue;
      const method = methods.get(name);
      if (!method || this.referencedOutside(body, name, ranges)) continue;
      gone.add(name);
      const methodLines = { from: this.lineAt(method.from).from, to: this.lineAt(method.to).to };
      ranges.push(methodLines);
      this.removeLines(methodLines.from, methodLines.to);
      pending.push(...this.stepsCalledIn(method, methods));
      const undo = this.undoOf(method);
      if (undo) pending.push(undo);
    }
    this.dropUnusedImports(ranges);
  }

  /** Whether a piece of code holds parts of the outline: a step, a wait. */
  holdsParts(code: SyntaxNode, workflow: IndexedWorkflow) {
    let holds = false;
    walkOutline(workflow.outline, (node) => {
      if (node.kind !== "return" && node.at.from >= code.from && node.at.to <= code.to)
        holds = true;
    });
    return holds;
  }

  /** The methods of the class a piece of code calls on `this`. */
  stepsCalledIn(code: SyntaxNode, methods: Map<string, SyntaxNode>) {
    return findAll(code, (node) => node.name === "CallExpression").flatMap((call) => {
      const path = pathOf(calleeOf(call), this.source);
      const name = path?.length === 2 && path[0] === "this" ? (path[1] as string) : undefined;
      return name !== undefined && methods.has(name) ? [name] : [];
    });
  }

  /** `undo: "cancelLabel"` in the decorator of a step. */
  undoOf(method: SyntaxNode) {
    const step = this.stepDecorator(method);
    const options = step?.call ? argumentsOf(step.call)[0] : undefined;
    return this.source.string(this.source.properties(options).get("undo"));
  }

  /** Whether a method is still called or named as an undo, out of the ranges that go. */
  referencedOutside(body: SyntaxNode, name: string, ranges: { from: number; to: number }[]) {
    const outside = (node: SyntaxNode) =>
      !ranges.some((range) => node.from >= range.from && node.to <= range.to);
    const calls = findAll(body, (node) => {
      if (node.name !== "MemberExpression" || !outside(node)) return false;
      const path = pathOf(node, this.source);
      return path?.length === 2 && path[0] === "this" && path[1] === name;
    });
    if (calls.length > 0) return true;
    return findAll(body, (node) => node.name === "Property" && outside(node)).some(
      (property) =>
        this.propertyName(property) === "undo" &&
        this.source.string(this.propertyValue(property)) === name,
    );
  }

  /** The names this file imports that nothing reads once `ranges` are gone: they go too. */
  dropUnusedImports(ranges: { from: number; to: number }[]) {
    const declarations = this.source.top.getChildren("ImportDeclaration");
    const used = new Set(
      findAll(
        this.source.top,
        (node) =>
          (node.name === "VariableName" || node.name === "TypeName") &&
          !ranges.some((range) => node.from >= range.from && node.to <= range.to) &&
          !declarations.some(
            (declaration) => node.from >= declaration.from && node.to <= declaration.to,
          ),
      ).map((node) => this.source.of(node)),
    );
    const removedNames = new Set(
      ranges.flatMap((range) =>
        findAll(
          this.source.top,
          (node) =>
            (node.name === "VariableName" || node.name === "TypeName") &&
            node.from >= range.from &&
            node.to <= range.to,
        ).map((node) => this.source.of(node)),
      ),
    );
    for (const declaration of declarations) {
      const specifiers = this.specifiersOf(declaration);
      if (!specifiers) continue;
      const kept = specifiers.filter(
        (specifier) => !removedNames.has(specifier.local) || used.has(specifier.local),
      );
      if (kept.length === specifiers.length) continue;
      this.writeImport(declaration, kept);
    }
  }

  // --- Imports -----------------------------------------------------------------------------

  /** The names of `import { a, type B } from "…"`, as written; undefined for another form. */
  specifiersOf(declaration: SyntaxNode) {
    const group = declaration.getChild("ImportGroup");
    if (!group || declaration.getChild("type")) return undefined;
    const inner = this.source.of(group).slice(1, -1);
    return inner
      .split(",")
      .map((text) => text.trim())
      .filter((text) => text !== "")
      .map((text) => ({
        text,
        local:
          text
            .replace(/^type\s+/, "")
            .split(/\s+as\s+/)
            .at(-1) ?? text,
      }));
  }

  /** Writes the names of an import again, in the order given; none: the line goes. */
  writeImport(declaration: SyntaxNode, specifiers: { text: string }[]) {
    if (specifiers.length === 0) {
      const line = this.lineAt(declaration.from);
      this.change(line.from, Math.min(line.to + 1, this.text.length), "");
      return;
    }
    const group = declaration.getChild("ImportGroup") as SyntaxNode;
    const names = specifiers.map((specifier) => specifier.text);
    const before = this.text.slice(this.lineAt(declaration.from).from, group.from);
    const after = this.text.slice(group.to, this.lineAt(declaration.to).to);
    const single = `{ ${names.join(", ")} }`;
    const written =
      before.length + single.length + after.length <= LINE_WIDTH
        ? single
        : `{\n${names.map((name) => `${this.unit}${name},`).join("\n")}\n}`;
    this.change(group.from, group.to, written);
  }

  /** Makes sure the file imports `name` from `module`: in its import of it, or a new one. */
  ensureImport(name: string, module: string) {
    const declarations = this.source.top.getChildren("ImportDeclaration");
    const fromModule = (declaration: SyntaxNode) =>
      this.source.string(declaration.getChild("String")) === module;
    const existing = declarations.find(
      (declaration) => fromModule(declaration) && this.specifiersOf(declaration) !== undefined,
    );
    if (existing) {
      const specifiers = this.specifiersOf(existing) ?? [];
      if (specifiers.some((specifier) => specifier.local === name)) return;
      // Before the first name it sorts before, case aside: the others keep their order.
      const index = specifiers.findIndex(
        (specifier) => sortKey(name).localeCompare(sortKey(specifier.text)) < 0,
      );
      const at = index === -1 ? specifiers.length : index;
      this.writeImport(existing, [
        ...specifiers.slice(0, at),
        { text: name },
        ...specifiers.slice(at),
      ]);
      return;
    }
    const line = `import { ${name} } from ${quoted(module)};`;
    // Among the imports of its kind (packages, then the project's), in the order of their modules.
    const local = (text: string) => text.startsWith("#") || text.startsWith(".");
    const sameKind = declarations.filter((declaration) => {
      const from = this.source.string(declaration.getChild("String"));
      return from !== undefined && local(from) === local(module);
    });
    const next = sameKind.find(
      (declaration) =>
        (this.source.string(declaration.getChild("String")) ?? "").localeCompare(module) > 0,
    );
    if (next) {
      const at = this.lineAt(next.from).from;
      this.change(at, at, `${line}\n`);
      return;
    }
    const last = sameKind.at(-1);
    if (last) {
      const at = this.lineAt(last.to).to;
      this.change(at, at, `\n${line}`);
      return;
    }
    // The first of its kind: the project's after the packages, with a blank line between.
    const anyLast = declarations.at(-1);
    if (anyLast && local(module)) {
      const at = this.lineAt(anyLast.to).to;
      this.change(at, at, `\n\n${line}`);
    } else if (declarations[0]) {
      const at = this.lineAt(declarations[0].from).from;
      this.change(at, at, `${line}\n\n`);
    } else {
      this.change(0, 0, `${line}\n\n`);
    }
  }

  // --- Insertion ---------------------------------------------------------------------------

  insert(place: PartPlace, part: NewPart) {
    const workflow =
      "after" in place
        ? this.part(place.after).workflow
        : place.first === "run"
          ? (this.workflows[0] ?? refuse("Ce fichier ne déclare aucun workflow."))
          : this.part(place.first).workflow;
    const body = this.classBodyOf(workflow);
    const methods = body ? this.methodsOf(body) : new Map<string, SyntaxNode>();
    if (part.kind === "step" && !body) {
      refuse("Une étape en méthode s'ajoute à un workflow écrit en classe, pas à defineWorkflow.");
    }
    const run = this.runOf(workflow);
    this.checkNames(part, run, methods);
    const lines = this.statementLines(part);
    if ("after" in place) {
      const { node } = this.part(place.after);
      const statement =
        node.kind === "code"
          ? { from: this.codeStatement(node.at.from).from, to: node.at.to }
          : this.statementOf(place.after, node);
      const end = this.lineAt(statement.to);
      const indent = indentOf(this.lineAt(statement.from).text);
      this.change(end.to, end.to, lines.map((line) => `\n${indent}${line}`).join(""));
    } else {
      const target = this.blockFor(place, run);
      if (target.block) this.insertFirst(target.block, target.outer, lines);
      else this.addClause(target.clause, target.after, target.outer, lines);
    }
    if (part.kind === "step") this.addStepMethod(part, methods);
    this.importsOf(part);
  }

  /** A name a new part declares must be free: a method of the class, a variable of `run`. */
  checkNames(part: NewPart, run: SyntaxNode, methods: Map<string, SyntaxNode>) {
    const names =
      part.kind === "step"
        ? [part.name]
        : part.kind === "wait"
          ? [part.key]
          : part.kind === "for"
            ? [part.item]
            : [];
    for (const name of names) {
      if (!IDENTIFIER.test(name)) {
        refuse(`« ${name} » n'est pas un identifiant : des lettres, des chiffres, _ et $.`);
      }
    }
    if (part.kind === "step" && methods.has(part.name)) {
      refuse(`La classe a déjà une méthode ${part.name}.`);
    }
    if (part.kind === "wait" || part.kind === "for") {
      const name = part.kind === "wait" ? part.key : part.item;
      const declared = findAll(run, (node) => node.name === "VariableDefinition").some(
        (node) => this.source.of(node) === name,
      );
      if (declared) refuse(`run a déjà une variable ${name}.`);
    }
    const duration =
      part.kind === "sleep" ? part.duration : part.kind === "wait" ? part.timeout : undefined;
    if (duration !== undefined && !DURATION.test(duration)) {
      refuse("Une durée s'écrit 500ms, 5s, 10m, 2h ou 7d.");
    }
    if (part.kind === "step" && part.does === "http" && !/^[A-Z]+$/.test(part.method)) {
      refuse("Une méthode HTTP s'écrit en capitales : GET, POST…");
    }
  }

  /** The lines of the statement a new part is, without their indentation. */
  statementLines(part: NewPart): string[] {
    switch (part.kind) {
      case "step":
        return [`await this.${part.name}();`];
      case "sleep":
        return [`await sleep(${quoted(part.duration)}, { key: ${quoted(part.key)} });`];
      case "wait": {
        const options = [
          `key: ${quoted(part.key)}`,
          ...(part.timeout ? [`timeout: ${quoted(part.timeout)}`] : []),
        ];
        return [
          `const ${part.key} = await waitFor(${part.event.local}, { ${options.join(", ")} });`,
        ];
      }
      case "emit":
        return [`await emit(${part.event.local}, {});`];
      case "fail":
        return [`throw new WorkflowError(${part.status}, ${quoted(part.message)});`];
      case "group":
        return [`await group(${quoted(part.key)}, async () => {});`];
      case "if":
        return [`if (${part.condition}) {`, "}"];
      case "try":
        return ["try {", "} catch {", "}"];
      case "for":
        return [`for (const ${part.item} of ${part.over}) {`, "}"];
    }
  }

  /** What a new part needs imported. */
  importsOf(part: NewPart) {
    switch (part.kind) {
      case "step":
        if (part.does === "http") this.ensureImport("httpRequest", "@repo/workflow/runtime");
        this.ensureImport("Step", ENGINE_MODULE);
        break;
      case "sleep":
        this.ensureImport("sleep", ENGINE_MODULE);
        break;
      case "wait":
        this.ensureImport("waitFor", ENGINE_MODULE);
        this.ensureImport(part.event.local, part.event.from);
        break;
      case "emit":
        this.ensureImport("emit", ENGINE_MODULE);
        this.ensureImport(part.event.local, part.event.from);
        break;
      case "fail":
        this.ensureImport("WorkflowError", ENGINE_MODULE);
        break;
      case "group":
        this.ensureImport("group", ENGINE_MODULE);
        break;
      default:
        break;
    }
  }

  /** The block a new part goes first in: that of `run`, or of the part named, made if missing. */
  blockFor(
    place: Extract<PartPlace, { first: unknown }>,
    run: SyntaxNode,
  ):
    | { block: SyntaxNode; outer: string }
    | { block?: undefined; clause: "catch" | "finally" | "else"; after: number; outer: string } {
    if (place.first === "run") {
      return { block: this.bodyOf(run), outer: indentOf(this.lineAt(run.from).text) };
    }
    const { node } = this.part(place.first);
    const branch = "branch" in place ? place.branch : undefined;
    switch (node.kind) {
      case "group": {
        const call = this.syntaxAt(place.first, "CallExpression");
        const fn = argumentsOf(call)[1];
        const block = fn?.lastChild?.name === "Block" ? fn.lastChild : undefined;
        if (!block)
          return refuse("La fonction de ce groupe est une expression : modifiez-la dans le code.");
        return { block, outer: indentOf(this.lineAt(call.from).text) };
      }
      case "for": {
        const statement = this.syntaxAt(place.first, "ForStatement");
        const block = statement.getChild("Block") ?? refuse("Cette boucle n'a pas de bloc.");
        return { block, outer: indentOf(this.lineAt(statement.from).text) };
      }
      case "try": {
        const statement = this.syntaxAt(place.first, "TryStatement");
        const outer = indentOf(this.lineAt(statement.from).text);
        const tried = statement.getChild("Block") as SyntaxNode;
        const caught = statement.getChild("CatchClause");
        const always = statement.getChild("FinallyClause");
        if (branch === "catch") {
          return caught?.getChild("Block")
            ? { block: caught.getChild("Block") as SyntaxNode, outer }
            : { clause: "catch", after: tried.to, outer };
        }
        if (branch === "finally") {
          return always?.getChild("Block")
            ? { block: always.getChild("Block") as SyntaxNode, outer }
            : { clause: "finally", after: (caught ?? tried).to, outer };
        }
        return { block: tried, outer };
      }
      case "if": {
        const statement = this.syntaxAt(place.first, "IfStatement");
        const outer = indentOf(this.lineAt(statement.from).text);
        const test = statement.getChild("ParenthesizedExpression");
        const blocks = children(statement).filter(
          (child) => child.from !== test?.from && child.name !== "if" && child.name !== "else",
        );
        const [then, otherwise] = blocks;
        if (branch === "else") {
          if (!otherwise) return { clause: "else", after: (then as SyntaxNode).to, outer };
          if (otherwise.name !== "Block") {
            return refuse("Son Sinon est un autre Si : ajoutez la partie dans celui-là.");
          }
          return { block: otherwise, outer };
        }
        if (then?.name !== "Block")
          return refuse("Ce Si n'a pas de bloc : modifiez-le dans le code.");
        return { block: then, outer };
      }
      default:
        return refuse("Cette partie ne contient pas d'autres parties.");
    }
  }

  /** Lines first in a block, one level in from the line the block opens on. */
  insertFirst(block: SyntaxNode, outer: string, lines: string[]) {
    const indent = outer + this.unit;
    const written = lines.map((line) => `\n${indent}${line}`).join("");
    const empty = this.text.slice(block.from + 1, block.to - 1).trim() === "";
    if (empty) this.change(block.from + 1, block.to - 1, `${written}\n${outer}`);
    else this.change(block.from + 1, block.from + 1, written);
  }

  /** A `catch`, `finally` or `else` the statement lacks, with the lines in it. */
  addClause(clause: "catch" | "finally" | "else", after: number, outer: string, lines: string[]) {
    const indent = outer + this.unit;
    const inner = lines.map((line) => `\n${indent}${line}`).join("");
    this.change(after, after, ` ${clause} {${inner}\n${outer}}`);
  }

  /** The method of a new step: after the last step of the class, or after `run`. */
  addStepMethod(part: Extract<NewPart, { kind: "step" }>, methods: Map<string, SyntaxNode>) {
    const steps = [...methods.values()].filter((method) => this.stepDecorator(method));
    const after = steps.at(-1) ?? (methods.get("run") as SyntaxNode);
    const member = indentOf(this.lineAt(after.from).text);
    const inner = member + this.unit;
    const body =
      part.does === "http"
        ? [
            `async ${part.name}() {`,
            `${this.unit}return httpRequest({ method: ${quoted(part.method)}, url: ${quoted(part.url)} });`,
            "}",
          ]
        : [`async ${part.name}() {}`];
    const written = ["@Step()", ...body]
      .map(
        (line) =>
          `\n${line.startsWith(this.unit) ? inner + line.slice(this.unit.length) : member + line}`,
      )
      .join("");
    const end = this.lineAt(after.to).to;
    this.change(end, end, `\n${written}`);
  }
}

/** The order the formatter sorts names in: case aside, `type` aside. */
const sortKey = (specifier: string) => specifier.replace(/^type\s+/, "").toLowerCase();

/**
 * Edits a part of a workflow in the text of its file (ADR 0019, revised): the changes to make, or
 * why it cannot be made. The text must be the one the outline was read in.
 */
export function editWorkflow(path: string, text: string, edit: Edit): EditResult {
  const editor = new WorkflowEditor(path, text);
  try {
    switch (edit.kind) {
      case "attempts":
        if (
          edit.attempts !== undefined &&
          (!Number.isInteger(edit.attempts) || edit.attempts < 1)
        ) {
          refuse("Le nombre d'essais est un entier, au moins 1.");
        }
        editor.setStepOption(
          edit.at,
          "attempts",
          edit.attempts === undefined ? undefined : String(edit.attempts),
        );
        break;
      case "backoff":
        if (edit.backoff !== undefined && !DURATION.test(edit.backoff)) {
          refuse("Un délai s'écrit 500ms, 5s, 10m, 2h ou 7d.");
        }
        editor.setStepOption(
          edit.at,
          "backoff",
          edit.backoff === undefined ? undefined : quoted(edit.backoff),
        );
        break;
      case "on-failure":
        if (edit.skipWith !== undefined && edit.skipWith.trim() === "") {
          refuse("La valeur avec laquelle le run continue ne peut pas être vide.");
        }
        editor.setStepOption(
          edit.at,
          "onFailure",
          edit.skipWith === undefined
            ? undefined
            : `{ action: "skip", value: ${edit.skipWith.trim()} }`,
        );
        break;
      case "duration": {
        const { node } = editor.part(edit.at);
        if (node.kind !== "sleep") refuse("Une durée est celle d'un Dormir.");
        if (!DURATION.test(edit.duration)) refuse("Une durée s'écrit 500ms, 5s, 10m, 2h ou 7d.");
        const first = argumentsOf(editor.syntaxAt(edit.at, "CallExpression"))[0];
        if (!first) refuse("Ce Dormir n'a pas de durée à modifier.");
        editor.change((first as SyntaxNode).from, (first as SyntaxNode).to, quoted(edit.duration));
        break;
      }
      case "timeout": {
        const { node } = editor.part(edit.at);
        if (node.kind !== "wait") refuse("Un délai d'attente est celui d'un Attendre.");
        if (edit.timeout !== undefined && !DURATION.test(edit.timeout)) {
          refuse("Un délai s'écrit 500ms, 5s, 10m, 2h ou 7d.");
        }
        editor.setOption(
          editor.syntaxAt(edit.at, "CallExpression"),
          1,
          "timeout",
          edit.timeout === undefined ? undefined : quoted(edit.timeout),
        );
        break;
      }
      case "failure": {
        const { node } = editor.part(edit.at);
        if (node.kind !== "fail") refuse("Un code et un message sont ceux d'un Échouer.");
        if (!Number.isInteger(edit.status) || edit.status < 100 || edit.status > 599) {
          refuse("Le code d'un échec est un statut HTTP, de 100 à 599.");
        }
        const thrown = editor.syntaxAt(edit.at, "ThrowStatement").getChild("NewExpression");
        const list = thrown?.getChild("ArgList") ?? refuse("Cet échec n'a pas d'arguments.");
        editor.change(list.from, list.to, `(${edit.status}, ${quoted(edit.message)})`);
        break;
      }
      case "scope": {
        const { node } = editor.part(edit.at);
        if (node.kind !== "rollback") refuse("Une portée est celle d'un Défaire.");
        editor.setOption(
          editor.syntaxAt(edit.at, "CallExpression"),
          0,
          "scope",
          edit.scope === "run" ? quoted("run") : undefined,
        );
        break;
      }
      case "remove":
        editor.remove(edit.at);
        break;
      case "rename":
        editor.rename(edit.at, edit.name);
        break;
      case "insert":
        editor.insert(edit.place, edit.part);
        break;
    }
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
  return { changes: mergeAt(editor.result) };
}

/** Two insertions at one place become one, in the order they were made; the rest is kept. */
function mergeAt(changes: TextChange[]): TextChange[] {
  const merged: TextChange[] = [];
  for (const change of changes) {
    const same = merged.find(
      (other) =>
        other.from === change.from && other.to === change.from && change.to === change.from,
    );
    if (same) same.insert += change.insert;
    else merged.push({ ...change });
  }
  // Changes that overlap otherwise are a mistake of the writer: better no edit than a broken file.
  const sorted = merged.toSorted((a, b) => a.from - b.from || a.to - b.to);
  sorted.forEach((change, index) => {
    const next = sorted[index + 1];
    if (next && next.from < change.to) {
      throw new Error(`The changes of an edit overlap: ${JSON.stringify([change, next])}`);
    }
  });
  return sorted;
}
