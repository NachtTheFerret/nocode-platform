import type { SyntaxNode } from "@lezer/common";

import { argumentsOf, awaited, children, findAll, initializerOf, type Source } from "./syntax";
import type { KeyedNode, Location, OutlineNode, Trigger } from "./types";

/** The calls of a context that the outline knows. */
const CONTEXT_CALLS = new Set(["step", "sleep", "waitFor", "emit", "try", "rollback"]);

/** The contexts in reach, by variable, with the scope each one adds to its keys. */
type Contexts = Map<string, string>;

const withScope = (prefix: string, key: string) => (prefix ? `${prefix}.${key}` : key);

/** A function given as an argument: its parameters and its body. */
function functionParts(node: SyntaxNode | undefined, source: Source) {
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

/** What a step's function does, read from the calls in its body. */
function stepWork(fn: SyntaxNode | undefined, source: Source) {
  const parts = functionParts(fn, source);
  if (!parts) return { does: "code" as const };
  const calls = findAll(parts.body, (node) => node.name === "CallExpression");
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

/** An `if` or a `for` whose parts are all code is one block of code. */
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
  return node;
}

/** Reads the body of `run` (or of a block of it) into its outline. */
class OutlineReader {
  constructor(private readonly source: Source) {}

  block(node: SyntaxNode | null | undefined, contexts: Contexts): OutlineNode[] {
    if (!node) return [];
    const statements = node.name === "Block" ? children(node) : [node];
    const outline: OutlineNode[] = [];
    const local = new Map(contexts);
    for (const statement of statements) {
      for (const item of this.statement(statement, local)) {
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

  private statement(node: SyntaxNode, contexts: Contexts): OutlineNode[] {
    const at = this.source.at(node);
    switch (node.name) {
      // A condition or a loop with nothing but code in it is code: it says nothing to the tool.
      case "IfStatement":
        return [plainOrNot(this.condition(node, contexts), at)];
      case "ForStatement":
        return [plainOrNot(this.loop(node, contexts), at)];
      case "ThrowStatement":
        return [this.failure(node)];
      case "ReturnStatement": {
        const value = node.firstChild?.nextSibling;
        return [
          { kind: "return", at, value: value && value.name !== ";" ? this.source.of(value) : "" },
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
        return this.call(awaited(value), contexts) ?? [{ kind: "code", at }];
      }
      case "ExpressionStatement":
        return this.call(awaited(node.firstChild), contexts) ?? [{ kind: "code", at }];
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

  private call(node: SyntaxNode | null | undefined, contexts: Contexts): OutlineNode[] | undefined {
    const call = contextCall(node, contexts, this.source);
    if (!call) return undefined;
    const at = this.source.at(call.node);
    const [first, second, third] = call.args;
    if (call.method === "emit") {
      return [{ kind: "emit", at, event: this.source.string(first) }];
    }
    if (call.method === "rollback") {
      const scope = this.source.string(this.source.properties(first).get("scope"));
      return [{ kind: "rollback", at, scope: scope === "run" ? "run" : "block" }];
    }
    const key = this.source.string(first);
    if (key === undefined) {
      return [{ kind: "code", at }];
    }
    const fullKey = withScope(call.prefix, key);
    const keyed = { key, fullKey, at };
    switch (call.method) {
      case "sleep":
        return [{ ...keyed, kind: "sleep", duration: this.source.string(second) }];
      case "waitFor":
        return [
          {
            ...keyed,
            kind: "wait",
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
          ? this.block(undo.body, new Map(contexts).set(undoContext, `undo:${keyed.fullKey}`))
          : [],
    };
  }

  private attempt(
    keyed: { key: string; fullKey: string; at: Location },
    blocks: SyntaxNode | undefined,
    contexts: Contexts,
  ): KeyedNode {
    const parts = this.source.properties(blocks);
    const part = (name: "try" | "catch" | "finally", property: string) => {
      const fn = functionParts(parts.get(property), this.source);
      const [context] = fn?.names ?? [];
      return fn && context
        ? this.block(fn.body, new Map(contexts).set(context, `${keyed.fullKey}.${name}`))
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

  private condition(node: SyntaxNode, contexts: Contexts): OutlineNode {
    const test = node.getChild("ParenthesizedExpression");
    const checks = test
      ? findAll(test, (candidate) => candidate.name === "CallExpression").flatMap(
          (call) => this.call(call, contexts) ?? [],
        )
      : [];
    // Nodes are made again at each access: they are compared by place, not by identity.
    const branches = children(node).filter(
      (child) => child.from !== test?.from && child.name !== "if" && child.name !== "else",
    );
    const [then, otherwise] = branches;
    return {
      kind: "if",
      at: this.source.at(node),
      condition: test ? this.source.of(test).slice(1, -1).trim() : "",
      checks: checks.filter((check) => check.kind !== "code"),
      whenTrue: this.block(then, contexts),
      whenFalse: otherwise ? this.block(otherwise, contexts) : [],
    };
  }

  private loop(node: SyntaxNode, contexts: Contexts): OutlineNode {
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
      body: this.block(node.getChild("Block"), contexts),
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
      default:
        break;
    }
  }
}

/** The outline of a `run` method, its first parameter being the context. */
export function outlineOf(method: SyntaxNode, source: Source) {
  const parameters = method.getChild("ParamList");
  const context = parameters?.getChild("VariableDefinition");
  const body = method.getChild("Block");
  if (!context || !body) return [];
  return new OutlineReader(source).block(body, new Map([[source.of(context), ""]]));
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
