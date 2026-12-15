import type { SyntaxNode } from "@lezer/common";

import { dbOperationOf, dbQueryOf, dbSyntaxOf, plainReturn } from "./database";
import {
  argumentsOf,
  awaited,
  BINDS,
  children,
  findAll,
  ifBranches,
  initializerOf,
  returnedValue,
  type Source,
} from "./syntax";
import type {
  CodeOption,
  HttpRequest,
  KeyedNode,
  Location,
  OutlineNode,
  Reference,
  StepAction,
  StepInput,
  StepInputs,
  StepParameter,
  Trigger,
} from "./types";
import { fieldsOrCode, valueOf } from "./values";

/**
 * What a workflow imports from the engine (ADR 0023). Its code is plain code: the reader knows no
 * other way of writing it, and a call to the engine's own context is code to it.
 */
export const ENGINE_MODULE = "@repo/workflow";
const PRIMITIVES = new Set(["step", "sleep", "waitFor", "emit", "rollback", "group"]);

/**
 * Where the code is, as keys go: under a group, with what numbers a key that comes back. Static
 * numbering follows the engine's along one path of the code; a loop counts one turn.
 */
interface Place {
  prefix: string;
  counts: Map<string, number>;
  /** The key of the group whose function this is: a return in it leaves the group. */
  group?: string;
}

const rootPlace = (): Place => ({ prefix: "", counts: new Map() });

const withScope = (prefix: string, key: string) => (prefix ? `${prefix}.${key}` : key);

/** A key met again in the same place gets a number, as the engine gives it: `log`, `log#2`. */
function numbered(place: Place, base: string) {
  const count = (place.counts.get(base) ?? 0) + 1;
  place.counts.set(base, count);
  return count === 1 ? base : `${base}#${count}`;
}

/** Two paths of the code meet again: a key goes on from the furthest either went. */
function joinCounts(place: Place, ...paths: Map<string, number>[]) {
  for (const counts of paths) {
    for (const [key, count] of counts) {
      place.counts.set(key, Math.max(count, place.counts.get(key) ?? 0));
    }
  }
}

/** A step written as a method: its decorator's settings and its body. */
export interface StepMethod {
  name: string;
  node: SyntaxNode;
  /** The call of its decorator: `Step({ … })`. */
  decorator: SyntaxNode;
  settings: Map<string, SyntaxNode>;
  body: SyntaxNode | null;
}

/** What the reader knows of the class whose `run` it reads (ADR 0023). */
export interface ClassInfo {
  /** Its methods decorated `@Step`, by name. */
  steps: Map<string, StepMethod>;
  /** Its constructor parameters with a type: `invoices` is an `Invoices`, imported from there. */
  fields: Map<string, Reference>;
  /** All its methods but the constructor: a method that undoes may be an ordinary one. */
  methods: Map<string, SyntaxNode>;
}

/** A function given as an argument: its parameters and its body. */
export function functionParts(node: SyntaxNode | undefined, source: Source) {
  if (!node || (node.name !== "ArrowFunction" && node.name !== "FunctionExpression")) {
    return undefined;
  }
  const parameters = node.getChild("ParamList");
  const names = parameters
    ? children(parameters)
        .filter((child) => child.name === "VariableDefinition")
        .map((child) => source.of(child))
    : [];
  const body = node.lastChild;
  return body ? { names, body } : undefined;
}

/**
 * The parameters of a method, in order: each as written (`orderId`, `{ id, total }`) with its type
 * when it has one; undefined when one is a rest parameter, which takes any number of arguments.
 */
export function parametersOf(method: SyntaxNode, source: Source) {
  const list = method.getChild("ParamList");
  const found: StepParameter[] = [];
  let current: StepParameter | undefined;
  // After `=`, the default value: no type of the parameter.
  let defaulted = false;
  for (let child = list?.firstChild; child; child = child.nextSibling) {
    if (child.name === ",") {
      current = undefined;
      defaulted = false;
    } else if (child.name === "Spread") {
      return undefined;
    } else if (child.name === "Equals") {
      defaulted = true;
    } else if (!defaulted && !current && BINDS.has(child.name)) {
      current = { name: source.of(child) };
      found.push(current);
    } else if (!defaulted && current && child.name === "TypeAnnotation") {
      current.type = source.of(child).replace(/^:\s*/, "");
    }
  }
  return found;
}

/**
 * What a call gives a step written as a method, argument by argument, under the parameters of its
 * method when the class has it (a function's is in its own file). Its arguments as written when
 * one is spread or the method takes a rest parameter; none when it takes nothing.
 */
function inputsOf(
  call: SyntaxNode,
  method: SyntaxNode | undefined,
  source: Source,
): StepInputs | undefined {
  const args = argumentsOf(call);
  const parameters = method ? parametersOf(method, source) : [];
  if (parameters === undefined || args.some((arg) => arg.name === "Spread")) {
    return { code: source.of(call.getChild("ArgList") ?? call) };
  }
  const count = Math.max(args.length, parameters.length);
  if (count === 0) return undefined;
  const values = Array.from({ length: count }, (_, index): StepInput => {
    const arg = args[index];
    return { ...parameters[index], ...(arg ? { value: valueOf(arg, source) } : {}) };
  });
  return { values };
}

/** What a call calls: `waitFor` in `waitFor<T>(…)` too. */
export function calleeOf(call: SyntaxNode) {
  const callee = call.firstChild;
  return callee?.name === "InstantiationExpression" ? callee.firstChild : callee;
}

/** `this.a.b` as `["this", "a", "b"]`; a plain name or path as `Source.path` gives it. */
export function pathOf(node: SyntaxNode | null | undefined, source: Source): string[] | undefined {
  if (!node) return undefined;
  if (node.name === "this") return ["this"];
  if (node.name === "VariableName") return [source.of(node)];
  if (node.name !== "MemberExpression") return undefined;
  const head = pathOf(node.firstChild, source);
  const property = node.lastChild;
  if (!head || property?.name !== "PropertyName") return undefined;
  return [...head, source.of(property)];
}

/** `x` for `this.x`; undefined for anything else. */
export function thisMember(node: SyntaxNode | null | undefined, source: Source) {
  const path = pathOf(node, source);
  return path?.length === 2 && path[0] === "this" ? path[1] : undefined;
}

/** `sleep(…)`, a primitive of the engine the file imports. */
export function primitiveCall(
  node: SyntaxNode | null | undefined,
  source: Source,
  imports: Record<string, string>,
) {
  if (node?.name !== "CallExpression") return undefined;
  const callee = calleeOf(node);
  if (callee?.name !== "VariableName") return undefined;
  const name = source.of(callee);
  return PRIMITIVES.has(name) && imports[name] === ENGINE_MODULE ? name : undefined;
}

/** A field of the class is a function when its type comes from a `.function.ts` file (ADR 0020). */
export const isFunctionField = (reference: Reference | undefined) =>
  reference?.from?.endsWith(".function") === true;

/**
 * `this.charge(…)`, a step of the class; or `this.invoices.send(…)`, a step of a function it
 * injects. A call to anything else of `this` is code.
 */
export function stepCall(
  node: SyntaxNode | null | undefined,
  source: Source,
  klass: ClassInfo,
): { method: string } | { field: string; method: string; reference: Reference } | undefined {
  if (node?.name !== "CallExpression") return undefined;
  const path = pathOf(calleeOf(node), source);
  if (path?.[0] !== "this") return undefined;
  if (path.length === 2 && klass.steps.has(path[1] as string)) {
    return { method: path[1] as string };
  }
  const reference = path.length === 3 ? klass.fields.get(path[1] as string) : undefined;
  if (reference && isFunctionField(reference)) {
    return { field: path[1] as string, method: path[2] as string, reference };
  }
  return undefined;
}

/**
 * The call a statement makes as a whole: `await f(…);`, `return f(…);`, `return await f(…);`,
 * `const x = await f(…);`. None when the call is inside something else.
 */
function calledIn(statement: SyntaxNode): SyntaxNode | undefined {
  const value =
    statement.name === "ExpressionStatement"
      ? statement.firstChild
      : statement.name === "ReturnStatement"
        ? returnedValue(statement)
        : statement.name === "VariableDeclaration"
          ? initializerOf(statement)
          : undefined;
  const call = awaited(value);
  return call?.name === "CallExpression" ? call : undefined;
}

/** What a body does, read from its calls: an HTTP call, a function, or code. */
function workOf(body: SyntaxNode | undefined | null, source: Source) {
  if (!body) return { does: "code" as const };
  const calls = findAll(body, (node) => node.name === "CallExpression");
  for (const call of calls) {
    const callee = source.path(calleeOf(call));
    if (callee?.length === 1 && callee[0] === "httpRequest") {
      const given = argumentsOf(call)[0];
      const options = source.options(given);
      const method = source.string(options.get("method"));
      const url = source.pattern(options.get("url"));
      return {
        does: "http" as const,
        detail: [method, url].filter(Boolean).join(" ") || undefined,
        request: requestOf(source.at(call), given, options, source),
      };
    }
    // A block the generator calls: `sendInvoiceBlock.run(…)`.
    if (callee?.length === 2 && callee[1] === "run") {
      return { does: "function" as const, detail: callee[0] };
    }
  }
  return { does: "code" as const };
}

/**
 * What `httpRequest({ method: "POST", url, headers: { … }, body: { … } })` sends, each value as
 * the editor shows it: a shorthand `url` reads that name, shorthand `headers` or `body` are
 * code. Options that are not an object of properties (`httpRequest(options)`) are code.
 */
function requestOf(
  at: Location,
  given: SyntaxNode | undefined,
  options: Map<string, SyntaxNode>,
  source: Source,
): HttpRequest {
  if (given && given.name !== "ObjectExpression") return { at, code: source.of(given).trim() };
  const method = options.get("method");
  const methodName = source.string(method);
  const url = options.get("url");
  const headers = options.get("headers");
  const body = options.get("body");
  return {
    at,
    ...(methodName === undefined ? {} : { method: methodName }),
    ...(method && methodName === undefined ? { methodCode: source.of(method).trim() } : {}),
    ...(url ? { url: valueOf(url, source) } : {}),
    ...(headers ? { headers: fieldsOrCode(headers, source) } : {}),
    ...(body
      ? {
          body:
            body.name === "ObjectExpression" || body.name === "PropertyDefinition"
              ? fieldsOrCode(body, source)
              : { value: valueOf(body, source) },
        }
      : {}),
  };
}

/** What a step's function does, read from the calls in its body. */
function stepWork(fn: SyntaxNode | undefined, source: Source) {
  return workOf(functionParts(fn, source)?.body, source);
}

/** `onFailure: { action: "skip", value }`: the value the run goes on with, as written. */
function skipOf(failure: Map<string, SyntaxNode>, source: Source) {
  const value = failure.get("value");
  return source.string(failure.get("action")) === "skip" && value
    ? { skipWith: source.of(value) }
    : {};
}

/**
 * The options given in another form than the literal the reader reads: their text, as written.
 * Each option is given here only when the reader could not read it. Those of a part
 * ({@link CodeOption}), or the settings of a workflow.
 */
export function asCodeOf<Option extends string = CodeOption>(
  source: Source,
  options: Partial<Record<Option, SyntaxNode | null | undefined>>,
): { asCode?: Partial<Record<Option, string>> } {
  const asCode: Partial<Record<Option, string>> = {};
  for (const [option, node] of Object.entries(options) as [Option, SyntaxNode | undefined][]) {
    if (node) asCode[option] = source.of(node);
  }
  return Object.keys(asCode).length > 0 ? { asCode } : {};
}

/** The attempts and the backoff of a step, when its options give them otherwise. */
function stepAsCode(settings: Map<string, SyntaxNode>, source: Source) {
  const attempts = settings.get("attempts");
  const backoff = settings.get("backoff");
  return asCodeOf(source, {
    attempts: typeof source.literal(attempts) === "number" ? undefined : attempts,
    backoff: source.string(backoff) === undefined ? backoff : undefined,
  });
}

/** Whether some parts are all code: some code, and nothing else. */
function onlyCode(...lists: OutlineNode[][]): boolean {
  const nodes = lists.flat();
  return nodes.length > 0 && nodes.every((node) => node.kind === "code");
}

/**
 * An `if`, a `for` or an ordinary `try` whose parts are all code is one block of code. One with
 * nothing in it at all stays what it is: the editor has just added it, to be filled.
 */
function plainOrNot(node: OutlineNode, at: Location): OutlineNode {
  if (node.kind === "if" && node.checks.length === 0 && onlyCode(node.whenTrue, node.whenFalse)) {
    return { kind: "code", at };
  }
  if (node.kind === "for" && onlyCode(node.body)) return { kind: "code", at };
  if (node.kind === "try" && onlyCode(node.try, node.catch, node.finally)) {
    return { kind: "code", at };
  }
  return node;
}

/** What `x = await f()` assigns: the call is read as a declaration's would be. */
function assigned(node: SyntaxNode | null | undefined) {
  return node?.name === "AssignmentExpression" && node.getChild("Equals") ? node.lastChild : node;
}

/**
 * The condition of a `for` with its three parts: the expression before its last `;`, none when it
 * has none (`for (;;)`, `for (let i = 0; ; i++)`). A declaration holds its own `;`.
 */
function forCondition(spec: SyntaxNode | null) {
  const parts: SyntaxNode[] = [];
  for (let part = spec?.firstChild; part; part = part.nextSibling) {
    if (!part.name.endsWith("Comment")) parts.push(part);
  }
  const last = parts.findLastIndex((part) => part.name === ";");
  const before = last > 0 ? parts[last - 1] : undefined;
  return before && !["(", ";", "VariableDeclaration"].includes(before.name) ? before : undefined;
}

/** The condition of a `while` or a `do … while`: what its parentheses hold. */
function parenthesized(node: SyntaxNode) {
  const inner = node.getChild("ParenthesizedExpression")?.firstChild?.nextSibling;
  return inner && inner.name !== ")" ? inner : undefined;
}

/** The text of a key a function of the arguments gives: `pick[*]` for `` (sku) => `pick[${sku}]` ``. */
function keyPattern(fn: SyntaxNode | undefined, source: Source) {
  const body = functionParts(fn, source)?.body;
  const pattern = body ? source.pattern(body) : undefined;
  return pattern?.replaceAll(/\$\{[^}]*\}/g, "*");
}

/** Reads the body of `run` (or of a block of it) into its outline. */
class OutlineReader {
  constructor(
    private readonly source: Source,
    private readonly klass: ClassInfo,
    private readonly imports: Record<string, string>,
  ) {}

  block(node: SyntaxNode | null | undefined, place: Place): OutlineNode[] {
    if (!node) return [];
    const statements = node.name === "Block" ? children(node) : [node];
    const outline: OutlineNode[] = [];
    for (const statement of statements) {
      for (const item of this.statement(statement, place)) {
        const last = outline.at(-1);
        if (item.kind === "code" && last?.kind === "code") {
          outline[outline.length - 1] = { kind: "code", at: this.span(last.at, item.at) };
        } else {
          outline.push(item);
        }
      }
    }
    return outline;
  }

  private span(first: Location, last: Location): Location {
    return { from: first.from, to: last.to, line: first.line, endLine: last.endLine };
  }

  private statement(node: SyntaxNode, place: Place): OutlineNode[] {
    const at = this.source.at(node);
    switch (node.name) {
      // A condition or a loop with nothing but code in it is code: it says nothing to the tool.
      case "IfStatement":
        return [plainOrNot(this.condition(node, place), at)];
      case "ForStatement":
      case "WhileStatement":
      case "DoStatement":
        return [plainOrNot(this.loop(node, place), at)];
      case "TryStatement":
        return [plainOrNot(this.ordinaryTry(node, place), at)];
      case "ThrowStatement":
        return [this.failure(node)];
      case "ReturnStatement": {
        const given = returnedValue(node);
        // `return this.charge(order)`: the step, then the answer.
        const called = given ? this.call(awaited(given), place) : undefined;
        return [
          ...(called ?? []).filter((item) => item.kind !== "code"),
          {
            kind: "return",
            at,
            value: given ? this.source.of(given) : "",
            // In the function of a group, what the group gives: the run goes on after it.
            ...(place.group === undefined ? {} : { leaves: place.group }),
          },
        ];
      }
      case "VariableDeclaration": {
        return this.call(awaited(initializerOf(node)), place) ?? [{ kind: "code", at }];
      }
      case "ExpressionStatement":
        return this.call(awaited(assigned(node.firstChild)), place) ?? [{ kind: "code", at }];
      default:
        // An arrow function whose body is an expression: `group("x", () => this.ask(round))`.
        return this.call(awaited(node), place) ?? [{ kind: "code", at }];
    }
  }

  private call(node: SyntaxNode | null | undefined, place: Place): OutlineNode[] | undefined {
    return this.primitive(node, place) ?? this.methodCall(node, place);
  }

  /** An event given by its name, or by its definition, which the project names. */
  private eventOf(node: SyntaxNode | undefined): { event?: string; reference?: Reference } {
    const name = this.source.string(node);
    if (name !== undefined) return { event: name };
    const path = this.source.path(node);
    if (path?.length === 1) {
      const local = path[0] as string;
      return {
        reference: {
          local,
          ...(this.imports[local] === undefined ? {} : { from: this.imports[local] }),
        },
      };
    }
    return {};
  }

  /** A key in a place: its base, then numbered when it comes back there. */
  private keyed(place: Place, base: string, at: Location, numberIt = true) {
    return {
      key: base,
      fullKey: withScope(place.prefix, numberIt ? numbered(place, base) : base),
      at,
    };
  }

  /** `step`, `sleep`, `waitFor`, `emit`, `rollback` and `group`, imported (ADR 0023). */
  private primitive(node: SyntaxNode | null | undefined, place: Place): OutlineNode[] | undefined {
    const name = primitiveCall(node, this.source, this.imports);
    if (!name || !node) return undefined;
    const at = this.source.at(node);
    const [first, second, third] = argumentsOf(node);
    switch (name) {
      case "emit":
        return [
          {
            kind: "emit",
            at,
            ...this.eventOf(first),
            ...(second ? { payload: fieldsOrCode(second, this.source) } : {}),
          },
        ];
      case "rollback": {
        const scope = this.source.string(this.source.properties(first).get("scope"));
        return [{ kind: "rollback", at, scope: scope === "run" ? "run" : "block" }];
      }
      case "sleep": {
        const key = this.source.string(this.source.properties(second).get("key")) ?? "sleep";
        const duration = this.source.string(first);
        return [
          {
            ...this.keyed(place, key, at),
            kind: "sleep",
            duration,
            ...asCodeOf(this.source, { duration: duration === undefined ? first : undefined }),
          },
        ];
      }
      case "waitFor": {
        const options = this.source.properties(second);
        const event = this.eventOf(first);
        const key =
          this.source.string(options.get("key")) ??
          `wait:${event.event ?? event.reference?.local ?? "?"}`;
        const timeout = this.source.string(options.get("timeout"));
        // A shorthand `{ match }`, or options that are not an object, are code.
        const match =
          second && second.name !== "ObjectExpression"
            ? second
            : this.source.options(second).get("match");
        return [
          {
            ...this.keyed(place, key, at),
            kind: "wait",
            ...event,
            timeout,
            ...(match ? { match: fieldsOrCode(match, this.source) } : {}),
            ...asCodeOf(this.source, {
              timeout: timeout === undefined ? options.get("timeout") : undefined,
            }),
          },
        ];
      }
      case "group": {
        const groupName = this.source.pattern(first)?.replaceAll(/\$\{[^}]*\}/g, "*");
        const fn = functionParts(second, this.source);
        if (groupName === undefined || !fn) return [{ kind: "code", at }];
        const keyed = this.keyed(place, groupName, at);
        return [
          {
            ...keyed,
            kind: "group",
            body: this.block(fn.body, {
              prefix: keyed.fullKey,
              counts: new Map(),
              group: keyed.fullKey,
            }),
          },
        ];
      }
      default: {
        const key = this.source.string(first);
        if (key === undefined) return [{ kind: "code", at }];
        return [this.step(this.keyed(place, key, at), second, third)];
      }
    }
  }

  /** `this.charge(…)` or `this.invoices.send(…)`: a step written as a method. */
  private methodCall(node: SyntaxNode | null | undefined, place: Place): OutlineNode[] | undefined {
    const call = stepCall(node, this.source, this.klass);
    if (!call || !node) return undefined;
    const at = this.source.at(node);
    if ("field" in call) {
      // Its slug, which prefixes its key, is in its own file: the project puts it in.
      const inputs = inputsOf(node, undefined, this.source);
      return [
        {
          ...this.keyed(place, `${call.field}.${call.method}`, at),
          key: call.method,
          kind: "step",
          does: "function",
          detail: call.field,
          calls: call,
          ...(inputs ? { inputs } : {}),
          undo: [],
        },
      ];
    }
    const method = this.klass.steps.get(call.method);
    return [this.methodStep(call.method, at, place, inputsOf(node, method?.node, this.source))];
  }

  /** `inputs`: what its call gives it; none for a step that undoes, which the engine calls. */
  private methodStep(name: string, at: Location, place: Place, inputs?: StepInputs): KeyedNode {
    const method = this.klass.steps.get(name) as StepMethod;
    const { settings } = method;
    const keyFunction = keyPattern(settings.get("key"), this.source);
    const keyed =
      keyFunction === undefined
        ? this.keyed(place, this.source.string(settings.get("key")) ?? name, at)
        : // A key a function gives is the step's own: never numbered.
          this.keyed(place, keyFunction, at, false);
    const work =
      this.source.literal(settings.get("transactional")) === true
        ? { does: "transaction" as const }
        : workOf(method.body, this.source);
    const query = dbSyntaxOf(method.body, this.source, this.klass, this.imports);
    const database = query ? dbOperationOf(query, this.source, this.imports) : undefined;
    const actions = this.actions(method.body);
    const attempts = this.source.literal(settings.get("attempts"));
    const backoff = this.source.string(settings.get("backoff"));
    const undoName = this.source.string(settings.get("undo"));
    // The method that undoes it: a step, or an ordinary method whose steps undo (ADR 0023).
    const undoPlace = { prefix: `undo:${keyed.fullKey}`, counts: new Map<string, number>() };
    const undoMethod = undoName === undefined ? undefined : this.klass.methods.get(undoName);
    const undo =
      undoName === undefined
        ? []
        : this.klass.steps.has(undoName)
          ? [this.methodStep(undoName, at, undoPlace)]
          : undoMethod
            ? this.block(undoMethod.getChild("Block"), undoPlace)
            : [];
    return {
      ...keyed,
      kind: "step",
      ...work,
      method: this.source.at(method.node),
      ...(typeof attempts === "number" ? { attempts } : {}),
      ...(backoff === undefined ? {} : { backoff }),
      ...skipOf(this.source.properties(settings.get("onFailure")), this.source),
      ...this.emissions(method.body),
      ...stepAsCode(settings, this.source),
      ...(inputs ? { inputs } : {}),
      ...(database ? { database } : {}),
      ...(actions ? { actions } : {}),
      undo,
    };
  }

  /**
   * The actions of a step's method, statement by statement (P11); none when it does one thing
   * only, which its row says already (one call, one query, code). A query's check counts: « Si
   * absent » is a row of its own.
   */
  private actions(body: SyntaxNode | null | undefined): StepAction[] | undefined {
    const statements = body?.name === "Block" ? children(body) : [];
    const actions: StepAction[] = [];
    // Statements the reader does not know, one after the other: one action of code.
    let code: SyntaxNode[] = [];
    const flush = () => {
      const [first] = code;
      const last = code.at(-1);
      if (first && last) actions.push({ kind: "code", at: this.source.at(last, first) });
      code = [];
    };
    for (let index = 0; index < statements.length; index += 1) {
      const statement = statements[index] as SyntaxNode;
      const query = dbQueryOf(
        statement,
        statements[index + 1],
        this.source,
        this.klass,
        this.imports,
      );
      const action = query ? undefined : this.action(statement);
      if (!query && !action) {
        code.push(statement);
        continue;
      }
      flush();
      if (query) {
        actions.push({
          kind: "database",
          // The query and its check after it.
          at: this.source.at(query.guard ?? statement, statement),
          database: dbOperationOf(query, this.source, this.imports),
        });
        if (query.guard) index += 1;
      } else if (action) {
        actions.push(action);
      }
    }
    flush();
    const rows = actions.reduce(
      (count, action) => count + (action.kind === "database" && action.database.noRow ? 2 : 1),
      0,
    );
    return rows > 1 ? actions : undefined;
  }

  /** A statement the reader knows as an action, but a query: a call, an emission, a return. */
  private action(statement: SyntaxNode): StepAction | undefined {
    const at = this.source.at(statement);
    const call = calledIn(statement);
    if (primitiveCall(call, this.source, this.imports) === "emit") {
      return { kind: "emit", at, ...this.eventOf(argumentsOf(call as SyntaxNode)[0]) };
    }
    if (call && this.source.path(calleeOf(call))?.join(".") === "httpRequest") {
      const given = argumentsOf(call)[0];
      const options = this.source.options(given);
      const detail = [
        this.source.string(options.get("method")),
        this.source.pattern(options.get("url")),
      ]
        .filter(Boolean)
        .join(" ");
      return {
        kind: "http",
        at,
        ...(detail ? { detail } : {}),
        request: requestOf(this.source.at(call), given, options, this.source),
      };
    }
    if (plainReturn(statement)) {
      const value = returnedValue(statement);
      return { kind: "return", at, value: value ? this.source.of(value) : "" };
    }
    return undefined;
  }

  private step(
    keyed: { key: string; fullKey: string; at: Location },
    fn: SyntaxNode | undefined,
    options: SyntaxNode | undefined,
  ): KeyedNode {
    const settings = this.source.properties(options);
    const work =
      this.source.literal(settings.get("transactional")) === true
        ? { does: "transaction" as const }
        : stepWork(fn, this.source);
    const attempts = this.source.literal(settings.get("attempts"));
    return {
      ...keyed,
      kind: "step",
      ...work,
      ...(typeof attempts === "number" ? { attempts } : {}),
      ...(this.source.string(settings.get("backoff")) === undefined
        ? {}
        : { backoff: this.source.string(settings.get("backoff")) }),
      ...skipOf(this.source.properties(settings.get("onFailure")), this.source),
      // A transaction emits from inside its function: its emissions leave with its writes.
      ...this.emissions(functionParts(fn, this.source)?.body),
      ...stepAsCode(settings, this.source),
      // What undoes a step is a method: a step written in place has none.
      undo: [],
    };
  }

  /** What a step's code emits: an event by its name, or by its definition, which the project names. */
  private emissions(body: SyntaxNode | null | undefined) {
    const emitted = body
      ? findAll(body, (candidate) => candidate.name === "CallExpression").flatMap((call) =>
          primitiveCall(call, this.source, this.imports) === "emit"
            ? [this.eventOf(argumentsOf(call)[0])]
            : [],
        )
      : [];
    const emits = emitted.flatMap((event) => (event.event === undefined ? [] : [event.event]));
    const emitReferences = emitted.flatMap((event) => (event.reference ? [event.reference] : []));
    return {
      ...(emits.length > 0 ? { emits } : {}),
      ...(emitReferences.length > 0 ? { emitReferences } : {}),
    };
  }

  /** An ordinary `try`, written as plain code: its steps keep the keys of their place. */
  private ordinaryTry(node: SyntaxNode, place: Place): OutlineNode {
    const before = new Map(place.counts);
    const tried = this.block(node.getChild("Block"), place);
    // The catch follows a failure, somewhere along the try: it counts from before it.
    const catching = { ...place, counts: new Map(before) };
    const caught = this.block(node.getChild("CatchClause")?.getChild("Block"), catching);
    joinCounts(place, catching.counts);
    return {
      kind: "try",
      at: this.source.at(node),
      try: tried,
      catch: caught,
      finally: this.block(node.getChild("FinallyClause")?.getChild("Block"), place),
    };
  }

  private condition(node: SyntaxNode, place: Place): OutlineNode {
    const { test, thenBranch: then, elseBranch: otherwise } = ifBranches(node);
    // The test is `(…)`: the value is what the parentheses hold.
    const inner = test?.name === "ParenthesizedExpression" ? children(test)[0] : undefined;
    const calls = test ? findAll(test, (candidate) => candidate.name === "CallExpression") : [];
    const checks = calls.flatMap((call) => this.call(call, place) ?? []);
    // A call of the engine or of a step, even one read as code (a step with a dynamic key): the
    // writer leaves such a condition to the code view, so the editor shows it read only.
    const callsAPart = calls.some(
      (call) =>
        primitiveCall(call, this.source, this.imports) !== undefined ||
        stepCall(call, this.source, this.klass) !== undefined,
    );
    // Each branch counts from where the condition is; after it, from the furthest either went.
    const whenTrue = { ...place, counts: new Map(place.counts) };
    const whenFalse = { ...place, counts: new Map(place.counts) };
    const outline: OutlineNode = {
      kind: "if",
      at: this.source.at(node),
      condition: test ? this.source.of(test).slice(1, -1).trim() : "",
      ...(inner ? { test: valueOf(inner, this.source) } : {}),
      ...(callsAPart ? { calls: true as const } : {}),
      checks: checks.filter((check) => check.kind !== "code"),
      whenTrue: this.block(then, whenTrue),
      whenFalse: otherwise ? this.block(otherwise, whenFalse) : [],
    };
    joinCounts(place, whenTrue.counts, whenFalse.counts);
    return outline;
  }

  private loop(node: SyntaxNode, place: Place): OutlineNode {
    const at = this.source.at(node);
    const body = this.block(node.getChild("Block"), place);
    const each = node.getChild("ForOfSpec") ?? node.getChild("ForInSpec");
    if (each) {
      const over = children(each)
        .filter((child) => child.name !== "const" && child.name !== "let")
        .at(-1);
      return { kind: "for", at, over: over ? this.source.of(over) : "", body };
    }
    // `for (let i = 0; i < n; i++)`, `while (…)`, `do … while (…)`: a loop that repeats while its
    // condition holds, said by it. A `for` with no condition repeats until it is left: `true`.
    const condition =
      node.name === "ForStatement" ? forCondition(node.getChild("ForSpec")) : parenthesized(node);
    return {
      kind: "for",
      at,
      over: "",
      while: condition ? this.source.of(condition) : "true",
      body,
    };
  }

  private failure(node: SyntaxNode): OutlineNode {
    const thrown = node.getChild("NewExpression");
    const callee = thrown?.getChild("VariableName");
    if (!thrown || !callee || this.source.of(callee) !== "WorkflowError") {
      return { kind: "code", at: this.source.at(node) };
    }
    const [status, message] = argumentsOf(thrown);
    const code = this.source.literal(status);
    const text = this.source.string(message);
    return {
      kind: "fail",
      at: this.source.at(node),
      ...(typeof code === "number" ? { status: code } : {}),
      ...(text === undefined ? {} : { message: text }),
      ...asCodeOf(this.source, {
        status: typeof code === "number" ? undefined : status,
        message: text === undefined ? message : undefined,
      }),
    };
  }
}

/** The keyed calls and the emissions of an outline, at any depth. */
export function walkOutline(outline: OutlineNode[], visit: (node: OutlineNode) => void) {
  for (const node of outline) {
    visit(node);
    switch (node.kind) {
      case "step":
        walkOutline(node.undo, visit);
        break;
      case "try":
        walkOutline(node.try, visit);
        walkOutline(node.catch, visit);
        walkOutline(node.finally, visit);
        break;
      case "if":
        walkOutline(node.checks, visit);
        walkOutline(node.whenTrue, visit);
        walkOutline(node.whenFalse, visit);
        break;
      case "for":
        walkOutline(node.body, visit);
        break;
      case "group":
        walkOutline(node.body, visit);
        break;
      default:
        break;
    }
  }
}

const NO_CLASS: ClassInfo = { steps: new Map(), fields: new Map(), methods: new Map() };

/** The outline of a `run` method, or of the `run` of `defineWorkflow`. */
export function outlineOf(
  method: SyntaxNode,
  source: Source,
  klass: ClassInfo = NO_CLASS,
  imports: Record<string, string> = {},
) {
  // Its parameters say nothing to the reader: `run(input)`, or `run(_ctx, input)` in defineWorkflow.
  const body = method.getChild("Block");
  if (!body) return [];
  return new OutlineReader(source, klass, imports).block(body, rootPlace());
}

/**
 * The event a setting names: by its name, or by that of its definition (`orderCreatedEvent.name`),
 * found with the project. Empty for anything else.
 */
export function eventNamed(
  node: SyntaxNode | undefined,
  source: Source,
  imports: Record<string, string>,
): { event?: string; reference?: Reference } {
  const literal = source.string(node);
  if (literal !== undefined) return { event: literal };
  const path = source.path(node);
  const local = path?.[0];
  if (path?.length !== 2 || path[1] !== "name" || !local) return {};
  return {
    reference: { local, ...(imports[local] === undefined ? {} : { from: imports[local] }) },
  };
}

/** What `trigger` says, and the route of an HTTP workflow. */
export function triggerOf(
  settings: Map<string, SyntaxNode>,
  source: Source,
  imports: Record<string, string>,
): Trigger {
  const trigger = source.properties(settings.get("trigger"));
  const type = source.string(trigger.get("type"));
  if (type === "http") {
    const route = source.properties(settings.get("route"));
    return {
      type: "http",
      ...(source.string(route.get("method")) ? { method: source.string(route.get("method")) } : {}),
      ...(source.string(route.get("path")) ? { path: source.string(route.get("path")) } : {}),
    };
  }
  if (type === "event") {
    return { type: "event", ...eventNamed(trigger.get("event"), source, imports) };
  }
  if (type === "manual") return { type: "manual" };
  return { type: "unknown" };
}
