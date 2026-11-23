import type { SyntaxNode } from "@lezer/common";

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
  message: string,
  node: SyntaxNode,
) {
  checked.problems.push({
    severity,
    code,
    message,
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
 * function, a helper that makes one, a callback kept for later. The body of a `group(…)` and the
 * blocks of `ctx.try` are the code of the workflow, run at each replay.
 */
function functionsApart(body: SyntaxNode, checked: Checked) {
  const { source } = checked;
  const replayed = findAll(body, (node) => node.name === "CallExpression").flatMap((call) => {
    const args = argumentsOf(call);
    if (primitiveCall(call, source, checked.imports) === "group") return args.slice(1, 2);
    if (source.path(calleeOf(call))?.at(-1) === "try") {
      return [...source.properties(args[1]).values()];
    }
    return [];
  });
  return findAll(body, (node) =>
    ["ArrowFunction", "FunctionExpression", "FunctionDeclaration"].includes(node.name),
  ).filter((fn) => !replayed.some((kept) => kept.from === fn.from && kept.to === fn.to));
}

/** The functions of steps: the second argument of `step(…)` and of `ctx.step(…)`. */
function stepFunctions(body: SyntaxNode, checked: Checked) {
  return findAll(body, (node) => node.name === "CallExpression").flatMap((call) => {
    const isStep =
      primitiveCall(call, checked.source, checked.imports) === "step" ||
      checked.source.path(calleeOf(call))?.at(-1) === "step";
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
        report(
          checked,
          "error",
          "effect-outside-step",
          'Dans run, new Date() donne une autre date à chaque reprise : mettez-le dans une étape, step("now", () => new Date()).',
          node,
        );
      }
      continue;
    }
    if (node.name === "MemberExpression") {
      // `this.db` or `ctx.db`: a read or a write that the replay does again.
      const path = pathOf(node, source);
      if (path?.length === 2 && path[1] === "db" && node.parent?.name === "MemberExpression") {
        report(
          checked,
          "error",
          "effect-outside-step",
          `Dans run, ${path.join(".")} lit ou écrit la base à chaque reprise : faites-le dans une étape.`,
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
        `Dans run, ${effect} se refait à chaque reprise, avec un autre résultat : mettez-le dans une étape.`,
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
        `Dans run, ${name}() n'est pas une étape : s'il a un effet, il se refait à chaque reprise.`,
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
        `${text} n'est pas attendu : le moteur fait une étape à la fois, avec await.`,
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
        `${text} est dans ${pathOf(calleeOf(together), source)?.join(".")} : le moteur fait une étape à la fois.`,
        call,
      );
    }
    if (
      primitiveCall(call, source, checked.imports) === "rollback" &&
      !ancestors(call, body).some((parent) => parent.name === "CatchClause")
    ) {
      report(
        checked,
        "error",
        "rollback-outside-catch",
        "rollback() s'utilise dans un catch.",
        call,
      );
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
        `Au rejeu, une erreur rejouée n'est plus une ${source.of(type)} : comparez error.name, ou le statut d'une WorkflowError.`,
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
    if (undo !== undefined && !klass.steps.has(undo)) {
      report(
        checked,
        "error",
        "undo-unknown",
        `L'undo de ${step.name} nomme ${undo}, qui n'est pas une méthode @Step de ${className}.`,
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
          `${step.name} appelle ${primitive}() : une étape ne fait ni étape sur place, ni pause, ni attente, ni group, ni rollback.`,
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
          `${step.name} appelle l'étape ${name} : elle fait partie de ${step.name}, ses essais et ce qui la défait ne jouent pas.`,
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
          `${step.name} écrit en base sans être transactionnelle : un crash juste après refait l'écriture. Ajoutez transactional: true.`,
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
          `${step.name} fait un appel HTTP dans sa transaction, qui reste ouverte pendant l'appel.`,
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
      report(
        checked,
        "error",
        "step-not-method",
        "@Step se pose sur une méthode de la classe, ni statique, ni privée en #, ni sur une propriété.",
        member,
      );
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
        `${className} écrit dans ${path.slice(0, 2).join(".")} : la classe sert à tous ses runs, ses données passent par les arguments et les résultats.`,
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
