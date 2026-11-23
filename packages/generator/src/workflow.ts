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
const WORKFLOWS_MODULE = "#src/workflows/workflows.module";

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
  /** Replaces `statements` in a transaction, when nothing reads the result. */
  unread?: string[];
}

type StepOf<Op extends Step["op"]> = Extract<Step, { op: Op }>;

/** After these words, an expression starts: a slash starts a regular expression. */
const BEFORE_AN_EXPRESSION = new Set(
  "case delete do else in instanceof new return throw typeof void".split(" "),
);
/** These may name a variable too: a slash after them may be a division. */
const MAYBE_BEFORE_AN_EXPRESSION = new Set(["await", "of", "yield"]);
/** After the parentheses of these comes a statement, which may start with a regular expression. */
const HEADS = new Set(["for", "if", "while", "with"]);

const NAME_START = /[\p{ID_Start}$_]/u;
const NAME_PART = /[\p{ID_Continue}$]/u;

/** Every word of a text: the most a piece of code may mention. */
function everyWord(text: string) {
  return new Set(Array.from(text.matchAll(/[a-zA-Z_$][\w$]*/g), ([word]) => word));
}

/**
 * The names a piece of code mentions: not the words of its comments, of the text of its strings
 * and templates (what their `${}` hold is code), of its regular expressions, nor the names of
 * properties after a dot (a spread is read). Where it cannot tell what a slash starts, or finds a
 * text that does not end, every word counts: a name too many only declares what nothing reads,
 * one too few would leave the code a name it does not have.
 */
function codeNames(code: string): Set<string> {
  return scannedNames(code) ?? everyWord(code);
}

/** What `codeNames` reads token by token, or undefined where it is in doubt. */
function scannedNames(code: string): Set<string> | undefined {
  const names = new Set<string>();
  /** What is open: brackets, and the `${` of templates, whose `}` goes back to their text. */
  const open: string[] = [];
  /** Whether an expression may start here, so that a slash starts a regular expression. */
  let expecting: boolean | "unsure" = true;
  /** After a dot: the next word names a property. */
  let property = false;
  /** The last token, when it was a name. */
  let lastName: string | undefined;
  let at = 0;

  /** Goes over the text of a template, from its backquote or the `}` of one of its `${`. */
  function template() {
    while (at < code.length) {
      const char = code[at];
      if (char === "`") {
        at += 1;
        expecting = false;
        return true;
      }
      if (char === "$" && code[at + 1] === "{") {
        at += 2;
        open.push("${");
        expecting = true;
        return true;
      }
      at += char === "\\" ? 2 : 1;
    }
    return false;
  }

  /** Goes past a string, from its quote: it ends on its line. */
  function string(quote: string) {
    at += 1;
    while (code[at] !== quote) {
      const char = code[at];
      if (char === undefined || char === "\n" || char === "\r") {
        return false;
      }
      at += char === "\\" ? 2 : 1;
    }
    at += 1;
    return true;
  }

  /** Goes past a regular expression and its flags, from its slash: it ends on its line. */
  function regularExpression() {
    let inClass = false;
    at += 1;
    while (inClass || code[at] !== "/") {
      const char = code[at];
      if (char === undefined || char === "\n" || char === "\r") {
        return false;
      }
      if (char === "[") {
        inClass = true;
      } else if (char === "]") {
        inClass = false;
      }
      at += char === "\\" ? 2 : 1;
    }
    at += 1;
    while (at < code.length && NAME_PART.test(code[at]!)) {
      at += 1;
    }
    return true;
  }

  while (at < code.length) {
    const char = code[at]!;
    const next = code[at + 1] ?? "";
    if (/\s/u.test(char)) {
      at += 1;
      continue;
    }
    if (char === "/" && (next === "/" || next === "*")) {
      const end = next === "/" ? code.indexOf("\n", at) : code.indexOf("*/", at + 2);
      if (end === -1 && next === "*") {
        return undefined;
      }
      at = end === -1 ? code.length : end + (next === "*" ? 2 : 0);
      continue;
    }
    const before = lastName;
    lastName = undefined;
    const afterDot = property;
    property = false;
    if (NAME_START.test(char) || (char === "#" && NAME_START.test(next))) {
      const start = at;
      at += 1;
      while (at < code.length && NAME_PART.test(code[at]!)) {
        at += 1;
      }
      const name = code.slice(start, at);
      expecting = false;
      // A property, or a private name: never a variable.
      if (afterDot || char === "#") {
        continue;
      }
      names.add(name);
      lastName = name;
      if (BEFORE_AN_EXPRESSION.has(name)) {
        expecting = true;
      } else if (MAYBE_BEFORE_AN_EXPRESSION.has(name)) {
        expecting = "unsure";
      }
      continue;
    }
    if (/\d/.test(char) || (char === "." && /\d/.test(next))) {
      at += 1;
      while (at < code.length && /[\w.]/.test(code[at]!)) {
        at += 1;
      }
      expecting = false;
      continue;
    }
    if (char === "'" || char === '"') {
      if (!string(char)) {
        return undefined;
      }
      expecting = false;
      continue;
    }
    if (char === "`") {
      // To its end, or into its first `${`: `template` says what may come next.
      at += 1;
      if (!template()) {
        return undefined;
      }
      continue;
    }
    if (char === "/") {
      if (expecting === "unsure") {
        return undefined;
      }
      if (expecting) {
        if (!regularExpression()) {
          return undefined;
        }
        expecting = false;
      } else {
        // A division, or the start of `/=`.
        at += 1;
        expecting = true;
      }
      continue;
    }
    if (char === "." || (char === "?" && next === "." && !/\d/.test(code[at + 2] ?? ""))) {
      if (code.startsWith("...", at)) {
        at += 3;
      } else {
        at += char === "." ? 1 : 2;
        property = true;
      }
      expecting = true;
      continue;
    }
    if (char === "(" || char === "[" || char === "{") {
      open.push(char === "(" && before !== undefined && HEADS.has(before) ? "head" : char);
      at += 1;
      expecting = true;
      continue;
    }
    if (char === ")" || char === "]" || char === "}") {
      const opened = open.pop();
      at += 1;
      if (char === "}" && opened === "${") {
        if (!template()) {
          return undefined;
        }
      } else if (char === ")" && (opened === "(" || opened === "head")) {
        // After the head of an if or of a loop, a statement starts; after other parentheses, a
        // value ends.
        expecting = opened === "head";
      } else if (char === "]" && opened === "[") {
        expecting = false;
      } else if (char === "}" && opened === "{") {
        // The end of a block, before a statement, or of an object, a value.
        expecting = "unsure";
      } else {
        return undefined;
      }
      continue;
    }
    if (char === "!" && next !== "=" && expecting === false) {
      // TypeScript's `value!`: the value ends there still.
      at += 1;
      continue;
    }
    if ((char === "+" || char === "-") && next === char) {
      // After a value, `++` ends it still; before one, an expression starts still.
      at += 2;
      continue;
    }
    if (char === "\\") {
      // An escape in a name.
      return undefined;
    }
    at += 1;
    expecting = true;
  }
  return open.length === 0 ? names : undefined;
}

/** Every name an expression, a reference or a piece of code mentions, outside of `ignored`. */
function mentionedNames(root: unknown, ...ignored: unknown[]) {
  const names = new Set<string>();
  const words = (text: string) => {
    for (const name of codeNames(text)) {
      names.add(name);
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

/** Every step id of a step and of what it holds, its undo included. */
function idsOf(step: Step): string[] {
  const nested = (list: Step[] | undefined) => (list ?? []).flatMap(idsOf);
  return [
    step.id,
    ...("steps" in step ? nested(step.steps as Step[]) : []),
    ...(step.op === "if" ? [...nested(step.then), ...nested(step.else)] : []),
    ...(step.op === "try" ? [...nested(step.catch), ...nested(step.finally)] : []),
    ...("undo" in step && step.undo ? nested(step.undo.steps) : []),
  ];
}

/**
 * Whether steps record something in the journal, out of a transaction: what gives the rounds of a
 * loop a group of their own. A fail never does; an if does when its condition is journaled, or
 * its branches do; a loop when its items are journaled, or its steps do.
 */
function recordsSomething(list: Step[], durable: boolean): boolean {
  return list.some((step) => {
    switch (step.op) {
      case "fail":
        return false;
      case "if":
        return (
          (durable && containsExpr(step.cond)) ||
          recordsSomething([...step.then, ...(step.else ?? [])], durable)
        );
      case "loop":
        return (durable && containsExpr(step.items)) || recordsSomething(step.steps, durable);
      default:
        return true;
    }
  });
}

/**
 * The `.ts` of one workflow. `keptVersion`: an old version, kept for the runs under way.
 *
 * Written as plain code (ADR 0023): each step with an effect is a method decorated `@Step`, which
 * takes what it uses of the code of `run` (the input, the values of the steps before it, the item
 * of a loop) as arguments, typed with `StepOutput`; `run(input)` calls them, and imports the rest
 * of the engine. The steps of a transaction are the statements of its method.
 */
export function workflowSource(
  workflow: Workflow,
  version: number,
  paths: CodePaths,
  keptVersion?: number,
): string {
  const durable = workflow.trigger.type !== "http";
  // From the definition, not the text: a message or a column may say input.
  const mentioned = mentionedNames(workflow);
  /** Whether the value of a step is read, other than by its own undo. */
  const isRead = (step: Step) => {
    const undo = "undo" in step ? step.undo : undefined;
    return mentioned.has(step.id) && (!undo || mentionedNames(workflow, undo).has(step.id));
  };
  /** What each transaction gives, which its step and its undo both ask for. */
  const outputs = new Map<Step, string[]>();
  const outputsOf = (step: StepOf<"transaction">) => {
    const known = outputs.get(step) ?? transactionOutputs(workflow, step);
    outputs.set(step, known);
    return known;
  };
  const nullable = new Set<string>();
  const imports = new Imports();
  const className = workflowClass(workflow.id, keptVersion);

  const value = (item: Value) => valueSource(item, nullable);
  // Settings: their keys name columns or fields, which may be `ref` or `expr`.
  const object = (item: Record<string, Value>) => objectSource(item, nullable);
  const table = (id: string) => imports.add(DB, tableVariable(id));
  const engine = (name: string) => imports.add(ENGINE, name);

  /** The methods of the class after `run`, in the order of the code. */
  const methods: string[] = [];
  /** Whether a step reads or writes the database: the class injects it then. */
  let usesDb = false;
  const db = () => {
    usesDb = true;
    return "this.db";
  };

  /** The names the code of `run` declares, in order, with their types: what a method may take. */
  const declared: string[] = [];
  const types = new Map<string, string>();
  const declare = (name: string, type: string) => {
    if (!types.has(name)) {
      declared.push(name);
    }
    types.set(name, nullable.has(name) ? `${type} | null` : type);
  };
  /** What a method of this class gives, once awaited. */
  const outputType = (method: string) => `StepOutput<${className}, ${json(method)}>`;
  /** A type as a parameter writes it: `StepOutput` is imported only when one says it. */
  const written = (type: string) => {
    if (type.includes("StepOutput<")) {
      imports.add(ENGINE, "type StepOutput");
    }
    return type;
  };

  /** The names of `run` a step takes: those it mentions, its undo included, but its own. */
  function takes(step: Step) {
    const mentions = mentionedNames(step);
    const own = new Set(idsOf(step));
    return declared.filter((name) => mentions.has(name) && !own.has(name));
  }

  /** Parameters of a method: typed, and `_`-prefixed where its body does not read them. */
  function parameters(names: string[], used: ReadonlySet<string>) {
    return names
      .map(
        (name) => `${used.has(name) ? name : `_${name}`}: ${written(types.get(name) ?? "unknown")}`,
      )
      .join(", ");
  }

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
    engine("WorkflowError");
    const args = message === undefined ? `${status}` : `${status}, ${message}`;
    return `throw new WorkflowError(${args});`;
  }

  function operation(step: Step): Operation {
    switch (step.op) {
      case "db.get": {
        const row = local(step.id, "Row");
        const query = `await ${db()}.select().from(${table(step.table)})${conditions(step.table, step.where)}.limit(1)`;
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
            `const [${row}] = await ${db()}.insert(${table(step.table)}).values(${values}).returning();`,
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
        const query = `await ${db()}.update(${variable}).set(${set})${where}.returning({ id: ${variable}.id })`;
        return {
          statements: [`const ${rows} = ${query};`],
          result: `{ count: ${rows}.length }`,
          unread: [`${query};`],
        };
      }
      case "http.request": {
        // Inside its step, it takes the step's idempotency key by itself.
        const http = imports.add(RUNTIME_IMPORT, "httpRequest");
        const parts = [`method: ${json(step.method)}`, `url: ${value(step.url)}`];
        if (step.headers) {
          parts.push(`headers: ${object(step.headers)}`);
        }
        if (step.body !== undefined) {
          parts.push(`body: ${value(step.body)}`);
        }
        return { statements: [], result: `${http}({ ${parts.join(", ")} })`, awaits: true };
      }
      case "custom": {
        const block = imports.addDefault(paths.block(step.block), blockVariable(step.block));
        const info = engine("stepInfo");
        return {
          statements: [],
          result: `${block}.run({ db: ${db()}, ...${info}() }, ${object(step.input)})`,
          awaits: true,
        };
      }
      default:
        throw new Error(`${step.op} is not an operation with an effect`);
    }
  }

  function skipsToNull(step: StepOf<EffectOp>) {
    return step.on_failure?.action === "skip" && step.on_failure.value === null;
  }

  /** The settings of `@Step`: attempts, backoff, what to do on failure, the method that undoes it. */
  function settings(step: StepOf<EffectOp>, place: Place, names: string[], transactional = false) {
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
      entries.push(`undo: ${json(undoMethod(step, place, names))}`);
    }
    return entries.length > 0 ? `{ ${entries.join(", ")} }` : "";
  }

  /**
   * The method that undoes a step: given what the step gave, then what it took. Its steps are
   * methods too, whose keys go under `undo:<key of the step>`.
   */
  function undoMethod(step: StepOf<EffectOp>, place: Place, names: string[]) {
    const { steps: list, attempts, backoff } = step.undo!;
    const name = local(step.id, "Undo");
    const retry = attempts === undefined ? place.retry : { attempts, backoff };
    const inUndo = mentionedNames(step.undo);
    const output = written(outputType(step.id));
    let given = `_output: ${output}`;
    if (step.op === "transaction") {
      const read = outputsOf(step).filter((id) => inUndo.has(id));
      if (read.length > 0) {
        given = `{ ${read.join(", ")} }: ${output}`;
      }
    } else if (givesValue(step) && inUndo.has(step.id)) {
      given = `${step.id}: ${output}`;
    }
    // Its place first: the methods of its steps come after it.
    const at = methods.push("") - 1;
    const body = steps(list, { inTransaction: false, retry });
    const rest = parameters(names, inUndo);
    methods[at] =
      `/** Undoes ${step.id}: given what it gave, then what it took. */\nasync ${name}(${[given, rest].filter(Boolean).join(", ")}) {\n${body}\n}`;
    return name;
  }

  /** A step as a method of the class; what `run` calls it with. */
  function stepMethod(step: StepOf<EffectOp>, place: Place, body: string, transactional = false) {
    const names = takes(step);
    const used = mentionedNames(step, "undo" in step ? step.undo : undefined);
    // Its place first: the method that undoes it comes after it.
    const at = methods.push("") - 1;
    const decorator = `@${engine("Step")}(${settings(step, place, names, transactional)})`;
    methods[at] = `${decorator}\nasync ${step.id}(${parameters(names, used)}) {\n${body}\n}`;
    return `this.${step.id}(${names.join(", ")})`;
  }

  function transaction(step: StepOf<"transaction">, place: Place) {
    const handed = outputsOf(step);
    const afterwards = mentionedNames(workflow, step.steps, step.undo);
    const names = handed.filter((id) => afterwards.has(id));
    const inner = steps(step.steps, { ...place, inTransaction: true, retry: undefined });
    const returned = handed.length > 0 ? `\nreturn { ${handed.join(", ")} };` : "";
    // Its values, for the steps after it and for its undo.
    for (const name of handed) {
      if (skipsToNull(step)) {
        nullable.add(name);
      }
      declare(name, `${outputType(step.id)}[${json(name)}]`);
    }
    const call = `await ${stepMethod(step, place, `${inner}${returned}`, true)}`;
    if (names.length === 0) {
      return `${call};`;
    }
    if (!skipsToNull(step)) {
      return `const { ${names.join(", ")} } = ${call};`;
    }
    // Skipped, the transaction gives null: what it would have written is null too.
    const result = local(step.id, "Result");
    const reads = names.map((name) => `const ${name} = ${result}?.${name} ?? null;`);
    return [`const ${result} = ${call};`, ...reads].join("\n");
  }

  function code(step: StepOf<"code">, place: Place) {
    const read = givesValue(step) && isRead(step);
    const declaration = read ? `const ${step.id} = ` : "";
    if (place.inTransaction) {
      return `${declaration}await (async () => {\n${step.code}\n})();`;
    }
    if (givesValue(step)) {
      declare(step.id, outputType(step.id));
    }
    return `${declaration}await ${stepMethod(step, place, step.code)};`;
  }

  function effect(
    step: StepOf<"db.get" | "db.insert" | "db.update" | "http.request" | "custom">,
    place: Place,
  ) {
    const operated = operation(step);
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
    // Declared before its method is written: its undo takes it.
    declare(step.id, outputType(step.id));
    const body = [...operated.statements, `return ${operated.result};`].join("\n");
    // A write is one with its checkpoint: a crash right after it does not write it twice.
    const writes = step.op === "db.insert" || step.op === "db.update";
    const call = stepMethod(step, place, body, writes);
    return used ? `const ${step.id} = await ${call};` : `await ${call};`;
  }

  /** The condition of an if: an expression may differ on replay, so it is journaled. */
  function condition(step: StepOf<"if">, place: Place) {
    if (durable && !place.inTransaction && containsExpr(step.cond)) {
      return `await ${engine("step")}(${json(step.id)}, async () => (${value(step.cond)}))`;
    }
    return value(step.cond);
  }

  function conditional(step: StepOf<"if">, place: Place) {
    const then = steps(step.then, place);
    const otherwise = step.else ? ` else {\n${steps(step.else, place)}\n}` : "";
    return `if (${condition(step, place)}) {\n${then}\n}${otherwise}`;
  }

  /**
   * A loop: its items come from a method, which gives the type of its item to the methods that
   * take it, and which is a step when an expression may differ on replay; each round of steps is a
   * group of its own, whose keys hold the index of the round.
   */
  function loop(step: StepOf<"loop">, place: Place) {
    const items = local(step.id, "Items");
    const item = mentionedNames(step.steps).has(step.as) ? step.as : `_${step.as}`;
    if (place.inTransaction) {
      const inner = steps(step.steps, place);
      return [
        `const ${items} = ${value(step.items)};`,
        `for (const ${item} of ${items}) {`,
        inner,
        "}",
      ].join("\n");
    }
    const journaled = durable && containsExpr(step.items);
    const mentions = mentionedNames(step.items);
    const names = declared.filter((name) => mentions.has(name));
    const decorator = journaled ? `@${engine("Step")}({ key: ${json(step.id)} })\nasync ` : "";
    methods.push(
      `/** The items of the loop ${step.id}. */\n${decorator}${items}(${parameters(names, mentions)}) {\nreturn ${value(step.items)};\n}`,
    );
    declare(step.as, `${outputType(items)}[number]`);
    const inner = steps(step.steps, place);
    const call = `const ${items} = ${journaled ? "await " : ""}this.${items}(${names.join(", ")});`;
    if (!recordsSomething(step.steps, durable)) {
      return [call, `for (const ${item} of ${items}) {`, inner, "}"].join("\n");
    }
    const index = local(step.as, "Index");
    return [
      call,
      `for (const [${index}, ${item}] of ${items}.entries()) {`,
      `await ${engine("group")}(\`${step.id}[\${${index}}]\`, async () => {\n${inner}\n});`,
      "}",
    ].join("\n");
  }

  /**
   * A try: in a group of its own, so that a rollback in its catch undoes the steps it tried, and
   * only those.
   */
  function tryBlock(step: StepOf<"try">, place: Place) {
    const tried = steps(step.steps, place);
    const caught = step.catch ? ` catch {\n${steps(step.catch, place)}\n}` : "";
    const always = step.finally ? ` finally {\n${steps(step.finally, place)}\n}` : "";
    const statement = `try {\n${tried}\n}${caught}${always}`;
    if (place.inTransaction) {
      return statement;
    }
    return `await ${engine("group")}(${json(step.id)}, async () => {\n${statement}\n});`;
  }

  function waitFor(step: StepOf<"wait_for">) {
    const event = imports.add(paths.event(step.event), eventVariable(step.event));
    const match = step.match ? `match: ${object(step.match)}, ` : "";
    const call = `await ${engine("waitFor")}(${event}, { key: ${json(step.id)}, ${match}timeout: ${json(step.timeout)} });`;
    if (!isRead(step)) {
      return call;
    }
    declare(step.id, `z.output<typeof ${event}.schema>`);
    return `const ${step.id} = ${call}`;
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
        return `await ${engine("rollback")}(${step.scope === "run" ? `{ scope: "run" }` : ""});`;
      case "fail":
        return failure(step);
      case "emit":
        return `await ${engine("emit")}(${json(step.event)}, ${object(step.payload)});`;
      case "sleep":
        return `await ${engine("sleep")}(${json(step.duration)}, { key: ${json(step.id)} });`;
      case "wait_for":
        nullable.add(step.id);
        return waitFor(step);
    }
  }

  function steps(list: Step[], place: Place) {
    return list.map((step) => statement(step, place)).join("\n");
  }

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

  declare("input", "Input");
  const body = steps(workflow.steps, { inTransaction: false });
  const returned = workflow.response === undefined ? "" : `\nreturn ${value(workflow.response)};`;
  const readsInput = mentioned.has("input");
  const constructor = usesDb
    ? [
        `constructor(@${imports.add("@nestjs/common", "Inject")}(${imports.add(WORKFLOWS_MODULE, "WORKFLOW_DB")}) private readonly db: Db) {}`,
      ]
    : [];
  if (usesDb) {
    imports.add(DB, "type Db");
  }

  // A blank line between the members: they read as the methods of a class written by hand.
  const members = [
    ...constructor,
    `async run(${readsInput ? "input: Input" : ""}) {\n${body}${returned}\n}`,
    ...methods,
  ].join("\n\n");
  return [
    imports.toString(),
    "",
    `${inputDeclaration}type Input = ${inputType};`,
    "",
    `@Workflow({`,
    ...properties,
    "})",
    `export class ${className} implements WorkflowRun<Input> {`,
    members,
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
