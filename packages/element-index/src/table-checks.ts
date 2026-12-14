import type { SyntaxNode } from "@lezer/common";

import { argumentsOf, children, type Source } from "./syntax";
import type { Bound, Location, TableColumn } from "./types";

// The constraints of a column (gardening test of 2026-12-13, J23: nothing kept hours from being
// negative), as those of a field of an input (G3): written in the database as the checks of its
// table, `check("heures_min", sql`${table.heures} >= 0`)`, which every write meets, a step, the tab
// Données, an API alike. Read back from the checks the form writes; any other check stays the
// code's, listed with its table.

/** What the checks of a column say, in the words of a field's constraints (G3). */
export interface ColumnConstraints {
  /** A number's value, or a text's length (included, for a length). */
  min?: Bound;
  max?: Bound;
  multipleOf?: number;
  /** A regular expression as written in code, `/^[A-Z]{3}$/`; `i` is its only flag. */
  pattern?: string;
  /** A date's bounds, included: a day, or for a timestamp a moment with its offset. */
  after?: string;
  before?: string;
  /** How many elements a list holds. */
  items?: { min?: number; max?: number };
}

/** A check of a table that is not one the form writes: the code's, shown as it is. */
export interface TableCheck {
  /** Its name, when it is written as a string. */
  name?: string;
  code: string;
  at: Location;
}

/** What constrains a column: its value, its length, its moment, or how many it holds. */
export type ConstraintKind = "number" | "text" | "date" | "list";

const NUMBERS = new Set([
  "integer",
  "smallint",
  "bigint",
  "serial",
  "smallserial",
  "bigserial",
  "numeric",
  "decimal",
  "doublePrecision",
  "real",
]);
/** The numbers Postgres takes the remainder of: `%` has no meaning for a float. */
const EXACT = new Set([...NUMBERS].filter((type) => type !== "doublePrecision" && type !== "real"));
const TEXTS = new Set(["text", "varchar", "char"]);
const DATES = new Set(["date", "timestamp"]);

/** What a column can be constrained by; nothing for a boolean, a list of values, a JSON. */
export function constraintKindOf(
  column: Pick<TableColumn, "type" | "values" | "array">,
): ConstraintKind | undefined {
  if (column.array) return "list";
  if (NUMBERS.has(column.type)) return "number";
  if (TEXTS.has(column.type)) return column.values ? undefined : "text";
  if (DATES.has(column.type)) return "date";
  return undefined;
}

/** A rule of a column: the end of its check's name, and its SQL, `$` standing for the column. */
interface Rule {
  suffix: string;
  sql: string;
}

const quoted = (text: string) => `'${text.replaceAll("'", "''")}'`;

/** A regular expression as written in code, its source and whether it ignores the case. */
function patternParts(pattern: string) {
  const match = /^\/(.+)\/([a-z]*)$/s.exec(pattern);
  return match ? { source: match[1]!, flags: match[2]! } : undefined;
}

/** The rules of constraints, in the order the popover gives them; checked first by the writer. */
export function rulesOf(kind: ConstraintKind, constraints: ColumnConstraints): Rule[] {
  const { min, max, multipleOf, pattern, after, before, items } = constraints;
  const rules: Rule[] = [];
  switch (kind) {
    case "number":
      if (min) rules.push({ suffix: "min", sql: `$ ${min.exclusive ? ">" : ">="} ${min.value}` });
      if (max) rules.push({ suffix: "max", sql: `$ ${max.exclusive ? "<" : "<="} ${max.value}` });
      if (multipleOf !== undefined) {
        rules.push({ suffix: "multiple_of", sql: `$ % ${multipleOf} = 0` });
      }
      break;
    case "text": {
      if (min) rules.push({ suffix: "min_length", sql: `char_length($) >= ${min.value}` });
      if (max) rules.push({ suffix: "max_length", sql: `char_length($) <= ${max.value}` });
      const parts = pattern === undefined ? undefined : patternParts(pattern);
      if (parts) {
        rules.push({
          suffix: "pattern",
          sql: `$ ${parts.flags === "i" ? "~*" : "~"} ${quoted(parts.source)}`,
        });
      }
      break;
    }
    case "date":
      if (after !== undefined) rules.push({ suffix: "after", sql: `$ >= ${quoted(after)}` });
      if (before !== undefined) rules.push({ suffix: "before", sql: `$ <= ${quoted(before)}` });
      break;
    case "list":
      if (items?.min !== undefined) {
        rules.push({ suffix: "min_items", sql: `cardinality($) >= ${items.min}` });
      }
      if (items?.max !== undefined) {
        rules.push({ suffix: "max_items", sql: `cardinality($) <= ${items.max}` });
      }
      break;
  }
  return rules;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Whether a date is one: `2026-02-30` is not, though it has the form of one. */
function isDate(text: string, type: string) {
  if (DAY.test(text)) {
    const day = new Date(`${text}T00:00:00Z`);
    return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(text);
  }
  return type === "timestamp" && MOMENT.test(text) && !Number.isNaN(Date.parse(text));
}

const NAMES: Record<string, string> = {
  integer: "nombre entier",
  smallint: "nombre entier",
  bigint: "nombre entier",
  numeric: "nombre décimal",
  decimal: "nombre décimal",
  doublePrecision: "nombre",
  real: "nombre",
  text: "texte",
  varchar: "texte",
  char: "texte",
  date: "date",
  timestamp: "date et heure",
};

/** The constraints a column takes, by its type: what the form offers it. */
export function constraintKeysOf(
  column: Pick<TableColumn, "type" | "values" | "array">,
): (keyof ColumnConstraints)[] {
  switch (constraintKindOf(column)) {
    case "number":
      return ["min", "max", ...(EXACT.has(column.type) ? (["multipleOf"] as const) : [])];
    case "text":
      return ["min", "max", "pattern"];
    case "date":
      return ["after", "before"];
    case "list":
      return ["items"];
    default:
      return [];
  }
}

/**
 * Why constraints cannot be written on a column, in French; undefined when they can. What does not
 * apply to its type is refused, as the popover would not offer it.
 */
export function constraintsRefusal(
  column: Pick<TableColumn, "name" | "type" | "values" | "array">,
  constraints: ColumnConstraints,
): string | undefined {
  const kind = constraintKindOf(column);
  const given = Object.keys(constraints).filter(
    (key) => constraints[key as keyof ColumnConstraints] !== undefined,
  );
  if (given.length === 0) return undefined;
  const typeName = NAMES[column.type] ?? column.type;
  if (!kind) {
    return `La colonne ${column.name} ne prend pas de contrainte ici : écrivez-la dans la vue Code.`;
  }
  const allowed: readonly string[] = constraintKeysOf(column);
  const stray = given.find((key) => !allowed.includes(key));
  if (stray) {
    return kind === "list"
      ? `Une colonne qui tient une liste ne prend que son nombre d'éléments (${column.name}).`
      : `Une colonne de type ${typeName} ne prend pas cette contrainte (${column.name}).`;
  }
  const { min, max, multipleOf, pattern, after, before, items } = constraints;
  const finite = (bound: Bound | undefined) => bound === undefined || Number.isFinite(bound.value);
  if (!finite(min) || !finite(max)) return "Une borne est un nombre.";
  if (kind === "text") {
    for (const bound of [min, max]) {
      if (bound && (!Number.isInteger(bound.value) || bound.value < 0 || bound.exclusive)) {
        return "Une longueur est un nombre entier, 0 ou plus, compris.";
      }
    }
  }
  if (
    min &&
    max &&
    (min.value > max.value || (min.value === max.value && (min.exclusive || max.exclusive)))
  ) {
    return "Le minimum dépasse le maximum : aucune valeur ne passerait.";
  }
  if (multipleOf !== undefined && !(Number.isFinite(multipleOf) && multipleOf > 0)) {
    return "« Multiple de » est un nombre plus grand que 0.";
  }
  if (pattern !== undefined) {
    const parts = patternParts(pattern);
    if (!parts) return "Une expression régulière s'écrit entre deux /, comme /^[A-Z]{3}$/.";
    if (parts.flags !== "" && parts.flags !== "i") {
      return "Seul le drapeau i (sans tenir compte de la casse) passe dans la base.";
    }
    try {
      new RegExp(parts.source, parts.flags);
    } catch {
      return `L'expression ${pattern} ne se lit pas.`;
    }
  }
  for (const date of [after, before]) {
    if (date !== undefined && !isDate(date, column.type)) {
      return column.type === "timestamp"
        ? `${date} n'est ni un jour (2026-01-31) ni un moment avec son décalage (2026-01-31T09:00:00+01:00).`
        : `${date} n'est pas un jour (2026-01-31).`;
    }
  }
  if (after !== undefined && before !== undefined && Date.parse(after) > Date.parse(before)) {
    return "« Après » dépasse « Avant » : aucune date ne passerait.";
  }
  if (items) {
    for (const count of [items.min, items.max]) {
      if (count !== undefined && !(Number.isInteger(count) && count >= 0)) {
        return "Un nombre d'éléments est un nombre entier, 0 ou plus.";
      }
    }
    if (items.min !== undefined && items.max !== undefined && items.min > items.max) {
      return "Le minimum d'éléments dépasse le maximum.";
    }
  }
  return undefined;
}

/** A text as a template literal holds it: its `\`, its backquotes and its `${` escaped. */
const templated = (text: string) =>
  text.replaceAll("\\", "\\\\").replaceAll("`", "\\`").replaceAll("${", "\\${");

/** A rule as the code of its check: `check("heures_min", sql`${table.heures} >= 0`)`. */
export function checkCode(rule: Rule, column: string, parameter: string) {
  // The column comes before any value of the rule: a `$` of a pattern is the pattern's.
  const at = rule.sql.indexOf("$");
  const [before, after] = [rule.sql.slice(0, at), rule.sql.slice(at + 1)];
  const sql = `${templated(before)}\${${parameter}.${column}}${templated(after)}`;
  return `check(${JSON.stringify(`${column}_${rule.suffix}`)}, sql\`${sql}\`)`;
}

/** The text of a template, cooked, its one interpolation as `$`; undefined when it is not so. */
function cookedWithColumn(template: SyntaxNode, source: Source, parameter: string) {
  const parts = template.getChildren("Interpolation");
  if (parts.length !== 1) return undefined;
  const [part] = parts as [SyntaxNode];
  const expression = part.firstChild?.nextSibling;
  if (expression?.name !== "MemberExpression") return undefined;
  const object = expression.firstChild;
  const property = expression.lastChild;
  if (object?.name !== "VariableName" || source.of(object) !== parameter) return undefined;
  if (property?.name !== "PropertyName" || expression.getChildren(".").length !== 1)
    return undefined;
  const raw = (from: number, to: number) => source.text.slice(from, to);
  // Between the backquotes, without the interpolation.
  const text = `${raw(template.from + 1, part.from)}\u0000${raw(part.to, template.to - 1)}`;
  let cooked = "";
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!;
    if (char !== "\\") {
      cooked += char === "\u0000" ? "$" : char;
      continue;
    }
    const next = text[at + 1];
    // Only the escapes the form writes: any other leaves the check to the code.
    if (next !== "\\" && next !== "`" && next !== "$") return undefined;
    cooked += next;
    at++;
  }
  return { column: source.of(property), sql: cooked.trim().replaceAll(/\s+/g, " ") };
}

const NUMBER = String.raw`-?\d+(?:\.\d+)?(?:e[+-]?\d+)?`;
const COUNT = String.raw`\d+`;

/** The constraints a rule's SQL says for a column of a kind; undefined for any other SQL. */
function constraintOf(kind: ConstraintKind, sql: string): ColumnConstraints | undefined {
  const match = (pattern: string) => new RegExp(`^${pattern}$`, "i").exec(sql);
  switch (kind) {
    case "number": {
      const bound = match(`\\$ (>=|>|<=|<) (${NUMBER})`);
      if (bound) {
        const value = Number(bound[2]);
        const exclusive = bound[1]!.length === 1 ? { exclusive: true as const } : {};
        return bound[1]!.startsWith(">")
          ? { min: { value, ...exclusive } }
          : { max: { value, ...exclusive } };
      }
      const multiple = match(`\\$ % (${NUMBER}) = 0`);
      return multiple ? { multipleOf: Number(multiple[1]) } : undefined;
    }
    case "text": {
      const length = match(`char_length\\(\\$\\) (>=|<=) (${COUNT})`);
      if (length) {
        const bound = { value: Number(length[2]) };
        return length[1] === ">=" ? { min: bound } : { max: bound };
      }
      const pattern = /^\$ (~\*?) '((?:[^']|'')*)'$/s.exec(sql);
      return pattern
        ? { pattern: `/${pattern[2]!.replaceAll("''", "'")}/${pattern[1] === "~*" ? "i" : ""}` }
        : undefined;
    }
    case "date": {
      const date = /^\$ (>=|<=) '([^']+)'$/.exec(sql);
      if (!date) return undefined;
      return date[1] === ">=" ? { after: date[2]! } : { before: date[2]! };
    }
    case "list": {
      const count = match(`cardinality\\(\\$\\) (>=|<=) (${COUNT})`);
      if (!count) return undefined;
      return count[1] === ">="
        ? { items: { min: Number(count[2]) } }
        : { items: { max: Number(count[2]) } };
    }
  }
}

/**
 * The third argument of a table, when it is the form's: `(table) => [ … ]`, its parameter and its
 * list. Undefined for any other: an object, a function given by its name.
 */
export function extrasOf(argument: SyntaxNode | undefined, source: Source) {
  if (argument?.name !== "ArrowFunction") return undefined;
  const parameters = argument.getChild("ParamList")?.getChildren("VariableDefinition") ?? [];
  const list = argument.lastChild;
  if (parameters.length !== 1 || list?.name !== "ArrayExpression") return undefined;
  return { parameter: source.of(parameters[0]!), list };
}

/** The rules constraints set: `min`, `pattern`, `items.max`… */
const keysOf = (constraints: ColumnConstraints) =>
  Object.entries(constraints).flatMap(([key, value]) =>
    key === "items"
      ? Object.keys(value as object).map((count) => `items.${count}`)
      : value === undefined
        ? []
        : [key],
  );

/** A check of the form, for a column of the table: its call, its column, what it says. */
export interface ReadCheck {
  call: SyntaxNode;
  column: string;
  constraints: ColumnConstraints;
}

/**
 * The checks of a table's third argument: those the form writes, by column, the first of each rule
 * (a second one stays the code's), and the others. A column the table does not have, or a kind
 * whose rule the SQL does not say, leaves its check to the code.
 */
export function readChecks(
  argument: SyntaxNode | undefined,
  source: Source,
  columns: readonly Pick<TableColumn, "name" | "type" | "values" | "array">[],
) {
  const read: ReadCheck[] = [];
  const others: TableCheck[] = [];
  // The rules read for each column: `min`, `items.max`…
  const seen = new Map<string, Set<string>>();
  const extras = extrasOf(argument, source);
  const calls = extras ? children(extras.list) : [];
  for (const call of calls) {
    if (call.name !== "CallExpression" || source.of(call.firstChild!) !== "check") continue;
    const [name, value] = argumentsOf(call);
    const other = () =>
      others.push({
        ...(source.string(name) === undefined ? {} : { name: source.string(name)! }),
        code: source.of(call),
        at: source.at(call),
      });
    const template = value?.name === "TaggedTemplateExpression" ? value.lastChild : null;
    const said =
      extras && template?.name === "TemplateString" && source.of(value!.firstChild!) === "sql"
        ? cookedWithColumn(template, source, extras.parameter)
        : undefined;
    const column = said && columns.find((each) => each.name === said.column);
    const kind = column && constraintKindOf(column);
    const constraints = kind && constraintOf(kind, said.sql);
    const rules = seen.get(said?.column ?? "") ?? new Set<string>();
    const keys = constraints ? keysOf(constraints) : [];
    if (!constraints || keys.some((key) => rules.has(key))) {
      other();
      continue;
    }
    for (const key of keys) rules.add(key);
    seen.set(said.column, rules);
    read.push({ call, column: said.column, constraints });
  }
  return { read, others };
}

/** The constraints of a column, its checks put together: `{ min, max }` from two of them. */
export function constraintsOfColumn(read: readonly ReadCheck[], column: string) {
  const constraints: ColumnConstraints = {};
  for (const each of read) {
    if (each.column !== column) continue;
    const { items, ...rest } = each.constraints;
    Object.assign(constraints, rest);
    if (items) constraints.items = { ...constraints.items, ...items };
  }
  return constraints;
}
