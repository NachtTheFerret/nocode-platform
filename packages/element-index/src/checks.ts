import type { SyntaxNode } from "@lezer/common";

import { said, type Said } from "./say";
import { argumentsOf, children, findAll, type Source } from "./syntax";
import type { Problem } from "./types";
import {
  calleeOf,
  type ClassInfo,
  functionParts,
  isFunctionField,
  pathOf,
  primitiveCall,
  stepCall,
} from "./workflow";

// What the engine cannot see, and the reader can (ADR 0023): the code of `run` is replayed at each
// resumption, a class serves all its runs, and the engine makes one step at a time.

interface Checked {
  path: string;
  source: Source;
  imports: Record<string, string>;
  klass: ClassInfo;
  problems: Problem[];
}

function report(
  checked: Checked,
  severity: Problem["severity"],
  code: string,
  words: Said,
  node: SyntaxNode,
) {
  checked.problems.push({
    severity,
    code,
    ...words,
    path: checked.path,
    at: checked.source.at(node),
  });
}

/** Whether `inner` lies in `outer`. */
const within = (inner: SyntaxNode, outer: SyntaxNode) =>
  inner.from >= outer.from && inner.to <= outer.to;

/** The ancestors of a node up to `top`, the nearest first. */
function ancestors(node: SyntaxNode, top: SyntaxNode) {
  const found: SyntaxNode[] = [];
  for (let parent = node.parent; parent && parent.from >= top.from; parent = parent.parent) {
    found.push(parent);
    if (parent.from === top.from && parent.to === top.to) break;
  }
  return found;
}

/** A call that starts something the engine records: a step, a pause, a wait, an emission. */
function engineCall(node: SyntaxNode, checked: Checked) {
  return (
    stepCall(node, checked.source, checked.klass) !== undefined ||
    primitiveCall(node, checked.source, checked.imports) !== undefined
  );
}

/**
 * The functions defined in `run` whose code is not the code of the workflow as it replays: a step's
 * function, a helper that makes one, a callback kept for later. The body of a `group(…)` is the
 * code of the workflow, run at each replay.
 */
function functionsApart(body: SyntaxNode, checked: Checked) {
  const { source } = checked;
  const replayed = findAll(body, (node) => node.name === "CallExpression").flatMap((call) =>
    primitiveCall(call, source, checked.imports) === "group" ? argumentsOf(call).slice(1, 2) : [],
  );
  return findAll(body, (node) =>
    ["ArrowFunction", "FunctionExpression", "FunctionDeclaration"].includes(node.name),
  ).filter((fn) => !replayed.some((kept) => kept.from === fn.from && kept.to === fn.to));
}

/** The functions of steps written in place: the second argument of `step(…)`. */
function stepFunctions(body: SyntaxNode, checked: Checked) {
  return findAll(body, (node) => node.name === "CallExpression").flatMap((call) => {
    const isStep = primitiveCall(call, checked.source, checked.imports) === "step";
    const fn = isStep ? argumentsOf(call)[1] : undefined;
    return fn && functionParts(fn, checked.source) ? [fn] : [];
  });
}

const NONDETERMINISTIC = new Map([
  ["Date.now", "Date.now()"],
  ["Math.random", "Math.random()"],
  ["crypto.randomUUID", "crypto.randomUUID()"],
  ["randomUUID", "randomUUID()"],
  ["fetch", "fetch()"],
  ["httpRequest", "httpRequest()"],
]);

/** The code of `run`: replayed at each resumption, awaiting one step at a time. */
function checkRun(run: SyntaxNode, checked: Checked) {
  const body = run.getChild("Block") ?? run.lastChild;
  if (!body) return;
  const { source } = checked;
  const apart = functionsApart(body, checked);
  const replayed = (node: SyntaxNode) => !apart.some((fn) => within(node, fn));
  // A step started from a callback is still a step of the run: only the functions of steps are apart.
  const steps = stepFunctions(body, checked);
  const outsideSteps = (node: SyntaxNode) => !steps.some((fn) => within(node, fn));

  for (const node of findAll(body, (candidate) =>
    ["CallExpression", "NewExpression", "MemberExpression"].includes(candidate.name),
  ).filter(replayed)) {
    if (node.name === "NewExpression") {
      const type = node.getChild("VariableName");
      const args = node.getChild("ArgList");
      if (type && source.of(type) === "Date" && (!args || argumentsOf(node).length === 0)) {
        report(checked, "error", "effect-outside-step", said("problem.newDate"), node);
      }
      continue;
    }
    if (node.name === "MemberExpression") {
      // `this.db`: a read or a write that the replay does again.
      const path = pathOf(node, source);
      if (path?.length === 2 && path[1] === "db" && node.parent?.name === "MemberExpression") {
        report(
          checked,
          "error",
          "effect-outside-step",
          said("problem.databaseInRun", { name: path.join(".") }),
          node,
        );
      }
      continue;
    }
    const path = pathOf(calleeOf(node), source);
    const name = path?.join(".");
    const effect = name === undefined ? undefined : NONDETERMINISTIC.get(name);
    if (effect) {
      report(
        checked,
        "error",
        "effect-outside-step",
        said("problem.effectInRun", { name: effect }),
        node,
      );
      continue;
    }
    if (
      path?.length === 3 &&
      path[0] === "this" &&
      checked.klass.fields.has(path[1] as string) &&
      !isFunctionField(checked.klass.fields.get(path[1] as string)) &&
      path[1] !== "db"
    ) {
      report(
        checked,
        "warning",
        "service-outside-step",
        said("problem.serviceInRun", { name: name ?? "" }),
        node,
      );
    }
  }

  for (const call of findAll(body, (candidate) => candidate.name === "CallExpression").filter(
    outsideSteps,
  )) {
    if (!engineCall(call, checked)) continue;
    const text = source.of(call).replaceAll(/\s+/g, " ").slice(0, 60);
    if (call.parent?.name === "ExpressionStatement") {
      report(
        checked,
        "error",
        "step-not-awaited",
        said("problem.notAwaited", { call: text }),
        call,
      );
    }
    const together = ancestors(call, body).find((parent) => {
      const callee =
        parent.name === "CallExpression" ? pathOf(calleeOf(parent), source) : undefined;
      return callee?.[0] === "Promise" && callee.length === 2;
    });
    if (together) {
      report(
        checked,
        "error",
        "step-not-awaited",
        said("problem.together", {
          call: text,
          name: pathOf(calleeOf(together), source)?.join(".") ?? "",
        }),
        call,
      );
    }
    if (
      primitiveCall(call, source, checked.imports) === "rollback" &&
      !ancestors(call, body).some((parent) => parent.name === "CatchClause")
    ) {
      report(checked, "error", "rollback-outside-catch", said("problem.rollback"), call);
    }
  }

  for (const clause of findAll(body, (candidate) => candidate.name === "CatchClause")) {
    for (const test of findAll(clause, (candidate) => candidate.name === "BinaryExpression")) {
      const [, operator, type] = children(test);
      if (operator?.name !== "instanceof" || !type || source.of(type) === "WorkflowError") continue;
      report(
        checked,
        "warning",
        "instanceof-around-step",
        said("problem.instanceof", { type: source.of(type) }),
        test,
      );
    }
  }
}

/** The steps written as methods: what each one calls, writes, and what undoes it. */
function checkSteps(className: string, checked: Checked) {
  const { source, klass } = checked;
  for (const step of klass.steps.values()) {
    const undo = source.string(step.settings.get("undo"));
    if (undo !== undefined && !klass.methods.has(undo)) {
      report(
        checked,
        "error",
        "undo-unknown",
        said("problem.undoUnknown", { step: step.name, undo, class: className }),
        step.settings.get("undo") as SyntaxNode,
      );
    }
    if (!step.body) continue;
    const transactional = source.literal(step.settings.get("transactional")) === true;
    for (const call of findAll(step.body, (node) => node.name === "CallExpression")) {
      const primitive = primitiveCall(call, source, checked.imports);
      if (primitive && primitive !== "emit") {
        report(
          checked,
          "error",
          "primitive-in-step",
          said("problem.primitiveInStep", { step: step.name, name: primitive }),
          call,
        );
        continue;
      }
      const inner = stepCall(call, source, klass);
      if (inner) {
        const name = "field" in inner ? `${inner.field}.${inner.method}` : inner.method;
        report(
          checked,
          "warning",
          "step-in-step",
          said("problem.stepInStep", { step: step.name, name }),
          call,
        );
        continue;
      }
      const path = pathOf(calleeOf(call), source);
      const method = path?.at(-1);
      const onDb =
        path !== undefined && (path[0] === "db" || (path[0] === "this" && path[1] === "db"));
      if (!transactional && onDb && ["insert", "update", "delete"].includes(method ?? "")) {
        report(
          checked,
          "warning",
          "db-write-not-transactional",
          said("problem.notTransactional", { step: step.name }),
          call,
        );
      }
      if (
        transactional &&
        path?.length === 1 &&
        ["httpRequest", "fetch"].includes(path[0] as string)
      ) {
        report(
          checked,
          "warning",
          "http-in-transaction",
          said("problem.httpInTransaction", { step: step.name }),
          call,
        );
      }
    }
  }
}

/** Where `@Step` stands on something that is not a method of the class. */
function checkPlacements(body: SyntaxNode, checked: Checked) {
  const { source } = checked;
  const decorated = (node: SyntaxNode) =>
    node.getChildren("Decorator").some((decorator) => {
      const callee = decorator.getChild("CallExpression")?.firstChild;
      return callee?.name === "VariableName" && source.of(callee) === "Step";
    });
  for (const member of children(body)) {
    const misplaced =
      (member.name === "PropertyDeclaration" && decorated(member)) ||
      (member.name === "MethodDeclaration" &&
        decorated(member) &&
        (member.getChild("static") !== null ||
          member.getChild("PrivatePropertyDefinition") !== null));
    if (misplaced) {
      report(checked, "error", "step-not-method", said("problem.stepPlace"), member);
    }
  }
}

/** A class serves all its runs: nothing is kept on `this` but what the constructor injects. */
function checkState(className: string, body: SyntaxNode, checked: Checked) {
  const { source } = checked;
  for (const method of body.getChildren("MethodDeclaration")) {
    const name = method.getChild("PropertyDefinition");
    if (name && source.of(name) === "constructor") continue;
    const block = method.getChild("Block");
    if (!block) continue;
    for (const node of findAll(block, (candidate) =>
      ["AssignmentExpression", "PostfixExpression", "UnaryExpression"].includes(candidate.name),
    )) {
      const target = node.name === "UnaryExpression" ? node.lastChild : node.firstChild;
      const path = pathOf(target, source);
      if (path?.[0] !== "this" || path.length < 2) continue;
      if (node.name === "UnaryExpression" && !/^(\+\+|--)/.test(source.of(node))) continue;
      report(
        checked,
        "error",
        "this-written",
        said("problem.thisWritten", {
          class: className,
          name: path.slice(0, 2).join("."),
        }),
        node,
      );
    }
  }
}

/** Checks a class `@Workflow` or `@WorkflowFunction`, and the `run` of a workflow. */
export function checkClass(
  className: string,
  body: SyntaxNode | null,
  run: SyntaxNode | undefined,
  context: Checked,
) {
  if (body) {
    checkPlacements(body, context);
    checkState(className, body, context);
  }
  checkSteps(className, context);
  if (run) checkRun(run, context);
}

/** Checks the `run` of `defineWorkflow`. */
export function checkDefinedRun(run: SyntaxNode, context: Checked) {
  checkRun(run, context);
}
