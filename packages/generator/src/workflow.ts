import type { Retry, Step, Value, Workflow } from "@repo/definition";

import { objectSchema } from "./fields";
import { RUNTIME_IMPORT } from "./layout";
import { blockVariable, eventVariable, local, tableVariable, workflowClass } from "./names";
import { containsExpr, Imports, isExpr, isRef, json, objectSource, valueSource } from "./source";
import { eventsOfSteps } from "./steps";

/** Where the code of a workflow finds what it uses from other modules. */
export interface CodePaths {
  event(id: string): string;
  block(id: string): string;
}

const DB = "@repo/db";
const DRIZZLE = "drizzle-orm";
const ENGINE = "@repo/workflow";
const DECORATOR = "#src/workflows/workflow.decorator";

const COMPARISONS = new Set(["gte", "gt", "lte", "lt", "ne"]);

/** The keys of a step that hold settings: records whose keys name columns or fields. */
const SETTINGS = new Set(["where", "set", "values", "headers", "payload", "match", "input"]);

/** The keys of a step, an undo or a workflow that hold steps; every other key holds values. */
const STEP_LISTS = new Set(["steps", "then", "else", "catch", "finally", "undo"]);

type Comparison = Record<string, Value>;

function isComparison(test: unknown): test is Comparison {
  if (test === null || typeof test !== "object" || Array.isArray(test)) {
    return false;
  }
  const keys = Object.keys(test);
  return keys.length === 1 && COMPARISONS.has(keys[0]!);
}

/** Where a step is written. */
interface Place {
  /** The variable holding the context here. */
  ctx: string;
  inTransaction: boolean;
  /** The attempts of an undo, for the steps that do not set their own. */
  retry?: Retry | undefined;
}

/** What an operation with an effect does, before its step or its transaction wraps it. */
interface Operation {
  statements: string[];
  result: string;
  /** Whether `result` is a promise. */
  awaits?: boolean;
  usesInfo?: boolean;
  /** Replaces `statements` in a transaction, when nothing reads the result. */
  unread?: string[];
}

type StepOf<Op extends Step["op"]> = Extract<Step, { op: Op }>;

/** Every name an expression, a reference or a piece of code mentions, outside of `ignored`. */
function mentionedNames(root: unknown, ...ignored: unknown[]) {
  const names = new Set<string>();
  const words = (text: string) => {
    for (const [word] of text.matchAll(/[a-zA-Z_$][\w$]*/g)) {
      names.add(word);
    }
  };
  const visit = (value: unknown, inValue = false) => {
    if (ignored.includes(value)) {
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item) => visit(item, inValue));
    } else if (value !== null && typeof value === "object") {
      if (isRef(value)) {
        names.add(value.ref.split(".")[0]!);
      } else if (isExpr(value)) {
        words(value.expr);
      } else if (inValue) {
        // In a value, an object with an `op` is data, not a step: its keys are not settings.
        Object.values(value).forEach((item) => visit(item, true));
      } else {
        const { op, code } = value as { op?: unknown; code?: unknown };
        if (op === "code" && typeof code === "string") {
          words(code);
        }
        for (const [key, item] of Object.entries(value)) {
          if (STEP_LISTS.has(key)) {
            visit(item);
          } else if (typeof op === "string" && SETTINGS.has(key)) {
            // A field or a column may be named `ref` or `expr`: settings are read value by value.
            Object.values(item ?? {}).forEach((setting) => visit(setting, true));
          } else {
            visit(item, true);
          }
        }
      }
    }
  };
  visit(root);
  return names;
}

function givesValue(step: Step) {
  switch (step.op) {
    case "db.get":
    case "db.insert":
    case "db.update":
    case "http.request":
    case "custom":
    case "wait_for":
      return true;
    case "code":
      return step.output !== undefined;
    default:
      return false;
  }
}

/** What a transaction gives: the values of its steps read outside it, after it or by its undo. */
export function transactionOutputs(workflow: Workflow, step: StepOf<"transaction">) {
  const outside = mentionedNames(workflow, step.steps);
  return step.steps
    .filter((inner) => givesValue(inner) && outside.has(inner.id))
    .map((inner) => inner.id);
}

function usesContext(step: Step): boolean {
  switch (step.op) {
    case "fail":
      return false;
    case "if":
      return [...step.then, ...(step.else ?? [])].some(usesContext);
    default:
      return true;
  }
}

/** The `.ts` of one workflow. `keptVersion`: an old version, kept for the runs under way. */
export function workflowSource(
  workflow: Workflow,
  version: number,
  paths: CodePaths,
  keptVersion?: number,
): string {
  const durable = workflow.trigger.type !== "http";
  /** Whether the value of a step is read, other than by its own undo. */
  const isRead = (step: Step) =>
    mentionedNames(workflow, "undo" in step ? step.undo : undefined).has(step.id);
  const nullable = new Set<string>();
  const imports = new Imports();

  const value = (item: Value) => valueSource(item, nullable);
  // Settings: their keys name columns or fields, which may be `ref` or `expr`.
  const object = (item: Record<string, Value>) => objectSource(item, nullable);
  const table = (id: string) => imports.add(DB, tableVariable(id));

  function conditions(tableId: string, where: Record<string, unknown>) {
    const variable = table(tableId);
    const tests = Object.entries(where).map(([column, test]) => {
      const target = `${variable}.${column}`;
      if (isComparison(test)) {
        const [operator, operand] = Object.entries(test)[0] as [string, Value];
        if (operator === "ne" && operand === null) {
          // `<> null` is never true in SQL.
          return `${imports.add(DRIZZLE, "isNotNull")}(${target})`;
        }
        return `${imports.add(DRIZZLE, operator)}(${target}, ${value(operand)})`;
      }
      if (test === null) {
        return `${imports.add(DRIZZLE, "isNull")}(${target})`;
      }
      return `${imports.add(DRIZZLE, "eq")}(${target}, ${value(test as Value)})`;
    });
    if (tests.length === 0) {
      return "";
    }
    const single = tests.length === 1;
    return `.where(${single ? tests[0] : `${imports.add(DRIZZLE, "and")}(${tests.join(", ")})`})`;
  }

  function assignments(tableId: string, set: StepOf<"db.update">["set"]) {
    const variable = table(tableId);
    const entries = Object.entries(set).map(([column, assignment]) => {
      const record = assignment as Record<string, Value> | null;
      for (const [key, sign] of [
        ["increment", "+"],
        ["decrement", "-"],
      ] as const) {
        if (record && typeof record === "object" && key in record) {
          const sql = imports.add(DRIZZLE, "sql");
          return `${column}: ${sql}\`\${${variable}.${column}} ${sign} \${${value(record[key]!)}}\``;
        }
      }
      return `${column}: ${value(assignment as Value)}`;
    });
    return `{ ${entries.join(", ")} }`;
  }

  /** Throws the refusal of the definition; `WorkflowError` carries its status to the response. */
  function refusal(status: number, message: string | undefined) {
    imports.add(ENGINE, "WorkflowError");
    const args = message === undefined ? `${status}` : `${status}, ${message}`;
    return `throw new WorkflowError(${args});`;
  }

  function operation(step: Step, place: Place): Operation {
    const db = `${place.ctx}.db`;
    switch (step.op) {
      case "db.get": {
        const row = local(step.id, "Row");
        const query = `await ${db}.select().from(${table(step.table)})${conditions(step.table, step.where)}.limit(1)`;
        const statements = [`const [${row}] = ${query};`];
        if (!step.or_fail) {
          return { statements, result: `${row} ?? null`, unread: [`${query};`] };
        }
        const { status, message } = step.or_fail;
        const refused = refusal(status, message === undefined ? undefined : json(message));
        return { statements: [...statements, `if (!${row}) { ${refused} }`], result: row };
      }
      case "db.insert": {
        const row = local(step.id, "Row");
        const values = object(step.values);
        return {
          statements: [
            `const [${row}] = await ${db}.insert(${table(step.table)}).values(${values}).returning();`,
            `if (!${row}) { throw new Error(${json(`${step.table}: the row was not written`)}); }`,
          ],
          result: row,
        };
      }
      case "db.update": {
        const rows = local(step.id, "Rows");
        const variable = table(step.table);
        const set = assignments(step.table, step.set);
        const where = conditions(step.table, step.where);
        const query = `await ${db}.update(${variable}).set(${set})${where}.returning({ id: ${variable}.id })`;
        return {
          statements: [`const ${rows} = ${query};`],
          result: `{ count: ${rows}.length }`,
          unread: [`${query};`],
        };
      }
      case "http.request": {
        const http = imports.add(RUNTIME_IMPORT, "httpRequest");
        const parts = [`method: ${json(step.method)}`, `url: ${value(step.url)}`];
        if (step.headers) {
          parts.push(`headers: ${object(step.headers)}`);
        }
        if (step.body !== undefined) {
          parts.push(`body: ${value(step.body)}`);
        }
        return {
          statements: [],
          result: `${http}({ ${parts.join(", ")} }, stepInfo)`,
          awaits: true,
          usesInfo: true,
        };
      }
      case "custom": {
        const block = imports.addDefault(paths.block(step.block), blockVariable(step.block));
        return {
          statements: [],
          result: `${block}.run({ db: ${db}, ...stepInfo }, ${object(step.input)})`,
          awaits: true,
          usesInfo: true,
        };
      }
      default:
        throw new Error(`${step.op} is not an operation with an effect`);
    }
  }

  function options(step: StepOf<EffectOp>, place: Place, transactional = false) {
    const entries: string[] = [];
    if (transactional) {
      entries.push("transactional: true");
    }
    const retry = step.retry ?? place.retry;
    if (retry) {
      entries.push(`attempts: ${retry.attempts}`);
      if (retry.backoff) {
        entries.push(`backoff: ${json(retry.backoff)}`);
      }
    }
    if (step.on_failure?.action === "skip") {
      entries.push(`onFailure: { action: "skip", value: ${value(step.on_failure.value)} }`);
    }
    if (step.undo) {
      entries.push(`undo: ${undo(step, place)}`);
    }
    const shown = journalInput(step);
    if (shown) {
      entries.push(`input: () => (${shown})`);
    }
    return entries.length > 0 ? `, { ${entries.join(", ")} }` : "";
  }

  /**
   * What the journal shows of the settings of a step, resolved. Never the headers of a call, nor
   * the query or the credentials of its address: they often hold a token, and the journal is
   * read by whoever looks at the runs.
   */
  function journalInput(step: StepOf<EffectOp>) {
    const record = (item: object) => object(item as Record<string, Value>);
    switch (step.op) {
      case "db.get":
        return `{ where: ${record(step.where)} }`;
      case "db.insert":
        return `{ values: ${record(step.values)} }`;
      case "db.update":
        return `{ where: ${record(step.where)}, set: ${record(step.set)} }`;
      case "http.request": {
        const body = step.body === undefined ? "" : `, body: ${value(step.body)}`;
        const shown = imports.add(RUNTIME_IMPORT, "shownUrl");
        return `{ method: ${json(step.method)}, url: ${shown}(${value(step.url)})${body} }`;
      }
      case "custom":
        return record(step.input);
      default:
        // What a transaction or a piece of code works on is computed inside it.
        return undefined;
    }
  }

  function undo(step: StepOf<EffectOp>, place: Place) {
    const { steps: list, attempts, backoff } = step.undo!;
    const name = local(step.id, "UndoCtx");
    const retry = attempts === undefined ? place.retry : { attempts, backoff };
    const body = steps(list, { ctx: name, inTransaction: false, retry });
    const inUndo = mentionedNames(step.undo);
    let output = "";
    if (step.op === "transaction") {
      const names = transactionOutputs(workflow, step).filter((id) => inUndo.has(id));
      output = names.length > 0 ? `{ ${names.join(", ")} }` : "";
    } else if (givesValue(step) && inUndo.has(step.id)) {
      output = step.id;
    }
    return `async (${parameters(body, name, output)}) => {\n${body}\n}`;
  }

  /** The context a function gets, named only if it is used, and what follows it. */
  function parameters(body: string, context: string, ...others: string[]) {
    const uses = new RegExp(`\\b${context}\\b`).test(body);
    const rest = others.filter(Boolean);
    return [...(uses ? [context] : rest.length > 0 ? [`_${context}`] : []), ...rest].join(", ");
  }

  const infoParameter = (body: string) => (/\bstepInfo\b/.test(body) ? "stepInfo" : "");

  function skipsToNull(step: StepOf<EffectOp>) {
    return step.on_failure?.action === "skip" && step.on_failure.value === null;
  }

  function transaction(step: StepOf<"transaction">, place: Place) {
    const handed = transactionOutputs(workflow, step);
    const afterwards = mentionedNames(workflow, step.steps, step.undo);
    const names = handed.filter((id) => afterwards.has(id));
    const inner = steps(step.steps, { ...place, inTransaction: true, retry: undefined });
    const returned = handed.length > 0 ? `\nreturn { ${handed.join(", ")} };` : "";
    const call = `await ${place.ctx}.step(${json(step.id)}, async (${infoParameter(inner)}) => {\n${inner}${returned}\n}${options(step, place, true)});`;
    if (names.length === 0) {
      return call;
    }
    if (!skipsToNull(step)) {
      return `const { ${names.join(", ")} } = ${call}`;
    }
    // Skipped, the transaction gives null: what it would have written is null too.
    const result = local(step.id, "Result");
    for (const name of names) {
      nullable.add(name);
    }
    const reads = names.map((name) => `const ${name} = ${result}?.${name} ?? null;`);
    return [`const ${result} = ${call}`, ...reads].join("\n");
  }

  function code(step: StepOf<"code">, place: Place) {
    const declared = givesValue(step) && isRead(step) ? `const ${step.id} = ` : "";
    if (place.inTransaction) {
      return `${declared}await (async () => {\n${step.code}\n})();`;
    }
    return `${declared}await ${place.ctx}.step(${json(step.id)}, async (${infoParameter(step.code)}) => {\n${step.code}\n}${options(step, place)});`;
  }

  function effect(
    step: StepOf<"db.get" | "db.insert" | "db.update" | "http.request" | "custom">,
    place: Place,
  ) {
    const operated = operation(step, place);
    const used = isRead(step);
    const awaited = operated.awaits ? "await " : "";
    if (place.inTransaction) {
      if (used) {
        return [...operated.statements, `const ${step.id} = ${awaited}${operated.result};`].join(
          "\n",
        );
      }
      if (operated.awaits) {
        return `await ${operated.result};`;
      }
      return (operated.unread ?? operated.statements).join("\n");
    }
    const parameter = operated.usesInfo ? "stepInfo" : "";
    const body =
      operated.statements.length > 0
        ? `async (${parameter}) => {\n${operated.statements.join("\n")}\nreturn ${operated.result};\n}`
        : `(${parameter}) => ${operated.result}`;
    const declared = used ? `const ${step.id} = ` : "";
    return `${declared}await ${place.ctx}.step(${json(step.id)}, ${body}${options(step, place)});`;
  }

  /** The value of a condition or of a loop: an expression may differ on replay, so it is journaled. */
  function controlValue(id: string, item: Value, place: Place) {
    if (durable && !place.inTransaction && containsExpr(item)) {
      return `await ${place.ctx}.step(${json(id)}, async () => (${value(item)}))`;
    }
    return value(item);
  }

  /** The steps of a branch, in a context of their own when they need one. */
  function branch(list: Step[], path: string, name: string, place: Place) {
    if (place.inTransaction || !list.some(usesContext)) {
      return steps(list, place);
    }
    const scoped = steps(list, { ...place, ctx: name });
    return `const ${name} = ${place.ctx}.scope(${json(path)});\n${scoped}`;
  }

  function conditional(step: StepOf<"if">, place: Place) {
    const then = branch(step.then, `${step.id}.then`, local(step.id, "ThenCtx"), place);
    const otherwise = step.else
      ? ` else {\n${branch(step.else, `${step.id}.else`, local(step.id, "ElseCtx"), place)}\n}`
      : "";
    return `if (${controlValue(step.id, step.cond, place)}) {\n${then}\n}${otherwise}`;
  }

  function loop(step: StepOf<"loop">, place: Place) {
    const items = local(step.id, "Items");
    const index = local(step.as, "Index");
    const name = local(step.id, "LoopCtx");
    const scope = `const ${name} = ${place.ctx}.scope(\`${step.id}.\${${index}}\`);`;
    const inner = steps(step.steps, { ...place, ctx: name });
    return [
      `const ${items} = ${controlValue(step.id, step.items, place)};`,
      `for (const [${index}, ${step.as}] of ${items}.entries()) {`,
      scope,
      inner,
      "}",
    ].join("\n");
  }

  function tryBlock(step: StepOf<"try">, place: Place) {
    const part = (key: "steps" | "catch" | "finally", list: Step[] | undefined, suffix: string) => {
      if (!list) {
        return "";
      }
      const name = local(step.id, suffix);
      const body = steps(list, { ...place, ctx: name });
      return `${key}: async (${parameters(body, name)}) => {\n${body}\n},\n`;
    };
    const parts = [
      part("steps", step.steps, "TryCtx"),
      part("catch", step.catch, "CatchCtx"),
      part("finally", step.finally, "FinallyCtx"),
    ];
    return `await ${place.ctx}.try(${json(step.id)}, {\n${parts.join("")}});`;
  }

  function waitFor(step: StepOf<"wait_for">, place: Place) {
    const declared = isRead(step) ? `const ${step.id} = ` : "";
    const event = imports.add(paths.event(step.event), eventVariable(step.event));
    const match = step.match ? `match: ${object(step.match)}, ` : "";
    return `${declared}await ${place.ctx}.waitFor<z.output<typeof ${event}.schema>>(${json(step.id)}, ${json(step.event)}, { ${match}timeout: ${json(step.timeout)} });`;
  }

  function failure(step: StepOf<"fail">) {
    if (step.message === undefined) {
      return refusal(step.status, undefined);
    }
    const message =
      typeof step.message === "string" ? json(step.message) : `String(${value(step.message)})`;
    return refusal(step.status, message);
  }

  function statement(step: Step, place: Place): string {
    if ("on_failure" in step && step.op !== "transaction" && skipsToNull(step)) {
      nullable.add(step.id);
    }
    switch (step.op) {
      case "db.get":
        if (!step.or_fail) {
          nullable.add(step.id);
        }
        return effect(step, place);
      case "db.insert":
      case "db.update":
      case "http.request":
      case "custom":
        return effect(step, place);
      case "code":
        return code(step, place);
      case "transaction":
        return transaction(step, place);
      case "if":
        return conditional(step, place);
      case "loop":
        return loop(step, place);
      case "try":
        return tryBlock(step, place);
      case "rollback":
        return `await ${place.ctx}.rollback(${step.scope ? `{ scope: ${json(step.scope)} }` : ""});`;
      case "fail":
        return failure(step);
      case "emit":
        return `await ${place.ctx}.emit(${json(step.event)}, ${object(step.payload)});`;
      case "sleep":
        return `await ${place.ctx}.sleep(${json(step.id)}, ${json(step.duration)});`;
      case "wait_for":
        nullable.add(step.id);
        return waitFor(step, place);
    }
  }

  function steps(list: Step[], place: Place) {
    return list.map((step) => statement(step, place)).join("\n");
  }

  const body = steps(workflow.steps, { ctx: "ctx", inTransaction: false });
  const returned = workflow.response === undefined ? "" : `\nreturn ${value(workflow.response)};`;

  const className = workflowClass(workflow.id, keptVersion);
  imports.add(DECORATOR, "Workflow");
  imports.add(DECORATOR, "type WorkflowRun");
  imports.add("zod", "z");

  const properties = [
    `slug: ${json(workflow.id)},`,
    ...(workflow.label ? [`name: ${json(workflow.label)},`] : []),
    ...(workflow.description ? [`description: ${json(workflow.description)},`] : []),
    ...(workflow.module ? [`module: ${json(workflow.module)},`] : []),
    `version: ${version},`,
  ];
  let inputDeclaration = "";
  let inputType: string;
  if (workflow.trigger.type === "http") {
    const name = local(workflow.id, "Input");
    inputDeclaration = `export const ${name} = ${objectSchema(workflow.input ?? {}, "workflow")};\n\n`;
    inputType = `z.output<typeof ${name}>`;
    const { method, path } = workflow.trigger;
    properties.push(
      `trigger: { type: "http" },`,
      // The route of its controller: what the admin API says starts it.
      `route: { method: ${json(method)}, path: ${json(path)} },`,
      `input: ${name},`,
    );
  } else {
    const event = imports.add(
      paths.event(workflow.trigger.event),
      eventVariable(workflow.trigger.event),
    );
    inputType = `z.output<typeof ${event}.schema>`;
    properties.push(`trigger: { type: "event", event: ${event}.name },`, `input: ${event}.schema,`);
  }
  if (workflow.rollback_on_failure === false) {
    properties.push("rollbackOnFailure: false,");
  }
  // What its steps emit and wait for, for the admin API; a custom block's emissions are its own.
  const { emits, waits } = eventsOfSteps(workflow.steps);
  if (emits.length > 0) {
    properties.push(`emits: ${json(emits)},`);
  }
  if (waits.length > 0) {
    properties.push(`waits: ${json(waits)},`);
  }
  const runBody = `${body}${returned}`;
  // From the definition, not the text: a message or a column may say input, or ctx.
  const mentioned = mentionedNames(workflow);
  const readsInput = mentioned.has("input");
  /**
   * Whether steps use the context they are written with. A fail never does; an if does when its
   * condition may differ on replay, which makes it a step, or when its branches do: they scope
   * that context or use it as it is.
   */
  const writesContext = (list: Step[]): boolean =>
    list.some(
      (step) =>
        step.op !== "fail" &&
        (step.op !== "if" ||
          (durable && containsExpr(step.cond)) ||
          writesContext([...step.then, ...(step.else ?? [])])),
    );
  // An expression is code: it may use the context where no step does.
  const readsContext = writesContext(workflow.steps) || mentioned.has("ctx");
  const context = readsContext ? "ctx: WorkflowContext" : "_ctx: WorkflowContext";
  const runParameters = readsInput
    ? `${context}, input: ${inputType}`
    : readsContext
      ? context
      : "";
  if (runParameters) {
    imports.add(ENGINE, "type WorkflowContext");
  }

  return [
    imports.toString(),
    "",
    `${inputDeclaration}@Workflow({`,
    ...properties,
    "})",
    `export class ${className} implements WorkflowRun<${inputType}> {`,
    `async run(${runParameters}) {\n${runBody}\n}`,
    "}",
  ].join("\n");
}

type EffectOp =
  | "db.get"
  | "db.insert"
  | "db.update"
  | "http.request"
  | "custom"
  | "code"
  | "transaction";
