import type { SyntaxNode } from "@lezer/common";

import { argumentsOf, awaited, children, findAll, initializerOf, type Source } from "./syntax";
import type { KeyedNode, Location, OutlineNode, Reference, Trigger } from "./types";

/** The calls of a context that the outline knows. */
const CONTEXT_CALLS = new Set(["step", "sleep", "waitFor", "emit", "try", "rollback"]);

/** What a workflow written as plain code imports from the engine (ADR 0023). */
export const ENGINE_MODULE = "@repo/workflow";
const PRIMITIVES = new Set(["step", "sleep", "waitFor", "emit", "rollback", "group"]);

/** The contexts in reach, by variable, with the scope each one adds to its keys. */
type Contexts = Map<string, string>;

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

/** What a call calls: `ctx.waitFor` in `ctx.waitFor<T>(…)` too. */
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

/** `x.method(…)` where `x` is a context in reach: the context and the method. */
function contextCall(node: SyntaxNode | null | undefined, contexts: Contexts, source: Source) {
  if (node?.name !== "CallExpression") return undefined;
  const path = source.path(calleeOf(node));
  if (path?.length !== 2) return undefined;
  const [variable, method] = path as [string, string];
  const prefix = contexts.get(variable);
  if (prefix === undefined || !CONTEXT_CALLS.has(method)) return undefined;
  return { prefix, method, args: argumentsOf(node), node };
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

/** What a body does, read from its calls: an HTTP call, a function, or code. */
function workOf(body: SyntaxNode | undefined | null, source: Source) {
  if (!body) return { does: "code" as const };
  const calls = findAll(body, (node) => node.name === "CallExpression");
  for (const call of calls) {
    const callee = source.path(calleeOf(call));
    if (callee?.length === 1 && callee[0] === "httpRequest") {
      const request = source.properties(argumentsOf(call)[0]);
      const method = source.string(request.get("method"));
      const url = source.pattern(request.get("url"));
      return {
        does: "http" as const,
        detail: [method, url].filter(Boolean).join(" ") || undefined,
      };
    }
    if (callee?.length === 2 && callee[1] === "run" && callee[0] !== "ctx") {
      return { does: "function" as const, detail: callee[0] };
    }
  }
  return { does: "code" as const };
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

/** Whether an outline holds nothing but code, at any depth. */
function onlyCode(nodes: OutlineNode[]): boolean {
  return nodes.every((node) => node.kind === "code");
}

/** An `if`, a `for` or an ordinary `try` whose parts are all code is one block of code. */
function plainOrNot(node: OutlineNode, at: Location): OutlineNode {
  if (
    node.kind === "if" &&
    node.checks.length === 0 &&
    onlyCode(node.whenTrue) &&
    onlyCode(node.whenFalse)
  ) {
    return { kind: "code", at };
  }
  if (node.kind === "for" && onlyCode(node.body)) return { kind: "code", at };
  if (
    node.kind === "try" &&
    node.key === undefined &&
    onlyCode(node.try) &&
    onlyCode(node.catch) &&
    onlyCode(node.finally)
  ) {
    return { kind: "code", at };
  }
  return node;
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

  block(node: SyntaxNode | null | undefined, contexts: Contexts, place: Place): OutlineNode[] {
    if (!node) return [];
    const statements = node.name === "Block" ? children(node) : [node];
    const outline: OutlineNode[] = [];
    const local = new Map(contexts);
    for (const statement of statements) {
      for (const item of this.statement(statement, local, place)) {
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

  private statement(node: SyntaxNode, contexts: Contexts, place: Place): OutlineNode[] {
    const at = this.source.at(node);
    switch (node.name) {
      // A condition or a loop with nothing but code in it is code: it says nothing to the tool.
      case "IfStatement":
        return [plainOrNot(this.condition(node, contexts, place), at)];
      case "ForStatement":
        return [plainOrNot(this.loop(node, contexts, place), at)];
      case "TryStatement":
        return [plainOrNot(this.ordinaryTry(node, contexts, place), at)];
      case "ThrowStatement":
        return [this.failure(node)];
      case "ReturnStatement": {
        const value = node.firstChild?.nextSibling;
        const given = value && value.name !== ";" ? value : undefined;
        // `return this.charge(order)`: the step, then the answer.
        const called = given ? this.call(awaited(given), contexts, place) : undefined;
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
        const value = initializerOf(node);
        // `const x = ctx.scope(…)`: a context of its own, for what follows.
        const scoped = this.scope(value, contexts);
        const name = node.getChild("VariableDefinition");
        if (scoped !== undefined && name) {
          contexts.set(this.source.of(name), scoped);
          return [];
        }
        return this.call(awaited(value), contexts, place) ?? [{ kind: "code", at }];
      }
      case "ExpressionStatement":
        return this.call(awaited(node.firstChild), contexts, place) ?? [{ kind: "code", at }];
      default:
        return [{ kind: "code", at }];
    }
  }

  /** The scope `ctx.scope("a.${i}")` gives: `a.*` under its context's. */
  private scope(node: SyntaxNode | null | undefined, contexts: Contexts) {
    if (node?.name !== "CallExpression") return undefined;
    const path = this.source.path(calleeOf(node));
    if (path?.length !== 2 || path[1] !== "scope") return undefined;
    const prefix = contexts.get(path[0] as string);
    const scope = this.source.pattern(argumentsOf(node)[0]);
    if (prefix === undefined || scope === undefined) return undefined;
    return withScope(prefix, scope.replaceAll(/\$\{[^}]*\}/g, "*"));
  }

  private call(
    node: SyntaxNode | null | undefined,
    contexts: Contexts,
    place: Place,
  ): OutlineNode[] | undefined {
    return (
      this.contextCall(node, contexts) ??
      this.primitive(node, contexts, place) ??
      this.methodCall(node, place)
    );
  }

  private contextCall(node: SyntaxNode | null | undefined, contexts: Contexts) {
    const call = contextCall(node, contexts, this.source);
    if (!call) return undefined;
    const at = this.source.at(call.node);
    const [first, second, third] = call.args;
    if (call.method === "emit") {
      return [{ kind: "emit" as const, at, event: this.source.string(first) }];
    }
    if (call.method === "rollback") {
      const scope = this.source.string(this.source.properties(first).get("scope"));
      return [{ kind: "rollback" as const, at, scope: scope === "run" ? "run" : "block" } as const];
    }
    const key = this.source.string(first);
    if (key === undefined) {
      return [{ kind: "code" as const, at }];
    }
    const keyed = { key, fullKey: withScope(call.prefix, key), at };
    switch (call.method) {
      case "sleep":
        return [{ ...keyed, kind: "sleep" as const, duration: this.source.string(second) }];
      case "waitFor":
        return [
          {
            ...keyed,
            kind: "wait" as const,
            event: this.source.string(second),
            timeout: this.source.string(this.source.properties(third).get("timeout")),
          },
        ];
      case "try":
        return [this.attempt(keyed, second, contexts)];
      default:
        return [this.step(keyed, second, third, contexts)];
    }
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
  private primitive(
    node: SyntaxNode | null | undefined,
    contexts: Contexts,
    place: Place,
  ): OutlineNode[] | undefined {
    const name = primitiveCall(node, this.source, this.imports);
    if (!name || !node) return undefined;
    const at = this.source.at(node);
    const [first, second, third] = argumentsOf(node);
    switch (name) {
      case "emit":
        return [{ kind: "emit", at, ...this.eventOf(first) }];
      case "rollback": {
        const scope = this.source.string(this.source.properties(first).get("scope"));
        return [{ kind: "rollback", at, scope: scope === "run" ? "run" : "block" }];
      }
      case "sleep": {
        const key = this.source.string(this.source.properties(second).get("key")) ?? "sleep";
        return [
          { ...this.keyed(place, key, at), kind: "sleep", duration: this.source.string(first) },
        ];
      }
      case "waitFor": {
        const options = this.source.properties(second);
        const event = this.eventOf(first);
        const key =
          this.source.string(options.get("key")) ??
          `wait:${event.event ?? event.reference?.local ?? "?"}`;
        return [
          {
            ...this.keyed(place, key, at),
            kind: "wait",
            ...event,
            timeout: this.source.string(options.get("timeout")),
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
            body: this.block(fn.body, contexts, {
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
        return [this.step(this.keyed(place, key, at), second, third, contexts)];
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
      return [
        {
          ...this.keyed(place, `${call.field}.${call.method}`, at),
          key: call.method,
          kind: "step",
          does: "function",
          detail: call.field,
          calls: call,
          undo: [],
        },
      ];
    }
    return [this.methodStep(call.method, at, place)];
  }

  private methodStep(name: string, at: Location, place: Place): KeyedNode {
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
    const attempts = this.source.literal(settings.get("attempts"));
    const backoff = this.source.string(settings.get("backoff"));
    const emitted = method.body
      ? findAll(method.body, (candidate) => candidate.name === "CallExpression").flatMap((call) =>
          primitiveCall(call, this.source, this.imports) === "emit"
            ? [this.eventOf(argumentsOf(call)[0])]
            : [],
        )
      : [];
    const emits = emitted.flatMap((event) => (event.event === undefined ? [] : [event.event]));
    const emitReferences = emitted.flatMap((event) => (event.reference ? [event.reference] : []));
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
            ? this.block(undoMethod.getChild("Block"), new Map(), undoPlace)
            : [];
    return {
      ...keyed,
      kind: "step",
      ...work,
      method: this.source.at(method.node),
      ...(typeof attempts === "number" ? { attempts } : {}),
      ...(backoff === undefined ? {} : { backoff }),
      ...skipOf(this.source.properties(settings.get("onFailure")), this.source),
      ...(emits.length > 0 ? { emits } : {}),
      ...(emitReferences.length > 0 ? { emitReferences } : {}),
      undo,
    };
  }

  private step(
    keyed: { key: string; fullKey: string; at: Location },
    fn: SyntaxNode | undefined,
    options: SyntaxNode | undefined,
    contexts: Contexts,
  ): KeyedNode {
    const settings = this.source.properties(options);
    const work =
      this.source.literal(settings.get("transactional")) === true
        ? { does: "transaction" as const }
        : stepWork(fn, this.source);
    const attempts = this.source.literal(settings.get("attempts"));
    // A transaction emits from inside its function: its emissions leave with its writes.
    const body = functionParts(fn, this.source)?.body;
    const emits = body
      ? findAll(body, (node) => node.name === "CallExpression").flatMap((call) => {
          const found = contextCall(call, contexts, this.source);
          const event = found?.method === "emit" ? this.source.string(found.args[0]) : undefined;
          return event === undefined ? [] : [event];
        })
      : [];
    const undo = functionParts(settings.get("undo"), this.source);
    const [undoContext] = undo?.names ?? [];
    return {
      ...keyed,
      kind: "step",
      ...work,
      ...(typeof attempts === "number" ? { attempts } : {}),
      ...(this.source.string(settings.get("backoff")) === undefined
        ? {}
        : { backoff: this.source.string(settings.get("backoff")) }),
      ...skipOf(this.source.properties(settings.get("onFailure")), this.source),
      ...(emits.length > 0 ? { emits } : {}),
      undo:
        undo && undoContext
          ? this.block(
              undo.body,
              new Map(contexts).set(undoContext, `undo:${keyed.fullKey}`),
              rootPlace(),
            )
          : [],
    };
  }

  private attempt(
    keyed: { key: string; fullKey: string; at: Location },
    blocks: SyntaxNode | undefined,
    contexts: Contexts,
  ): OutlineNode {
    const parts = this.source.properties(blocks);
    const part = (name: "try" | "catch" | "finally", property: string) => {
      const fn = functionParts(parts.get(property), this.source);
      const [context] = fn?.names ?? [];
      return fn && context
        ? this.block(
            fn.body,
            new Map(contexts).set(context, `${keyed.fullKey}.${name}`),
            rootPlace(),
          )
        : [];
    };
    return {
      ...keyed,
      kind: "try",
      try: part("try", "steps"),
      catch: part("catch", "catch"),
      finally: part("finally", "finally"),
    };
  }

  /** An ordinary `try`, written as plain code: its steps keep the keys of their place. */
  private ordinaryTry(node: SyntaxNode, contexts: Contexts, place: Place): OutlineNode {
    const before = new Map(place.counts);
    const tried = this.block(node.getChild("Block"), contexts, place);
    // The catch follows a failure, somewhere along the try: it counts from before it.
    const catching = { ...place, counts: new Map(before) };
    const caught = this.block(node.getChild("CatchClause")?.getChild("Block"), contexts, catching);
    joinCounts(place, catching.counts);
    return {
      kind: "try",
      at: this.source.at(node),
      try: tried,
      catch: caught,
      finally: this.block(node.getChild("FinallyClause")?.getChild("Block"), contexts, place),
    };
  }

  private condition(node: SyntaxNode, contexts: Contexts, place: Place): OutlineNode {
    const test = node.getChild("ParenthesizedExpression");
    const checks = test
      ? findAll(test, (candidate) => candidate.name === "CallExpression").flatMap(
          (call) => this.call(call, contexts, place) ?? [],
        )
      : [];
    // Nodes are made again at each access: they are compared by place, not by identity.
    const branches = children(node).filter(
      (child) => child.from !== test?.from && child.name !== "if" && child.name !== "else",
    );
    const [then, otherwise] = branches;
    // Each branch counts from where the condition is; after it, from the furthest either went.
    const whenTrue = { ...place, counts: new Map(place.counts) };
    const whenFalse = { ...place, counts: new Map(place.counts) };
    const outline: OutlineNode = {
      kind: "if",
      at: this.source.at(node),
      condition: test ? this.source.of(test).slice(1, -1).trim() : "",
      checks: checks.filter((check) => check.kind !== "code"),
      whenTrue: this.block(then, contexts, whenTrue),
      whenFalse: otherwise ? this.block(otherwise, contexts, whenFalse) : [],
    };
    joinCounts(place, whenTrue.counts, whenFalse.counts);
    return outline;
  }

  private loop(node: SyntaxNode, contexts: Contexts, place: Place): OutlineNode {
    const spec =
      node.getChild("ForOfSpec") ?? node.getChild("ForInSpec") ?? node.getChild("ForSpec");
    const over = spec
      ? children(spec)
          .filter((child) => child.name !== "const" && child.name !== "let")
          .at(-1)
      : undefined;
    return {
      kind: "for",
      at: this.source.at(node),
      over: over ? this.source.of(over) : "",
      body: this.block(node.getChild("Block"), contexts, place),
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
    return {
      kind: "fail",
      at: this.source.at(node),
      ...(typeof code === "number" ? { status: code } : {}),
      ...(this.source.string(message) === undefined
        ? {}
        : { message: this.source.string(message) }),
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

/**
 * The first parameter of `run` is the context when it is written with one: two parameters, or a
 * name that says so. Written as plain code, `run(input)` has none (ADR 0023).
 */
function contextParameter(parameters: SyntaxNode[], source: Source) {
  const [first] = parameters;
  if (!first) return undefined;
  const name = source.of(first);
  return parameters.length >= 2 || /^_?(ctx|context)$/i.test(name) ? name : undefined;
}

/** The outline of a `run` method, or of the `run` of `defineWorkflow`. */
export function outlineOf(
  method: SyntaxNode,
  source: Source,
  klass: ClassInfo = NO_CLASS,
  imports: Record<string, string> = {},
) {
  const parameters = method.getChild("ParamList");
  const names = parameters
    ? children(parameters).filter((child) => child.name === "VariableDefinition")
    : [];
  const context = contextParameter(names, source);
  const body = method.getChild("Block");
  if (!body) return [];
  const contexts: Contexts = context === undefined ? new Map() : new Map([[context, ""]]);
  return new OutlineReader(source, klass, imports).block(body, contexts, rootPlace());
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
    const event = trigger.get("event");
    const literal = source.string(event);
    if (literal !== undefined) return { type: "event", event: literal };
    // `orderCreatedEvent.name`: the event of that variable, found with the project.
    const path = source.path(event);
    const local = path?.[0];
    if (path?.length === 2 && path[1] === "name" && local) {
      return {
        type: "event",
        reference: { local, ...(imports[local] === undefined ? {} : { from: imports[local] }) },
      };
    }
    return { type: "event" };
  }
  if (type === "manual") return { type: "manual" };
  return { type: "unknown" };
}
