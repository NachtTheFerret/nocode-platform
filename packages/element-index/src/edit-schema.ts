import type { SyntaxNode } from "@lezer/common";

import type { TextChange } from "./edit";
import { quoted, refuse, type Writer } from "./edit-writer";
import {
  apply,
  chainOf,
  isDateText,
  isUnique,
  type Method,
  OTHER_FORMATS,
  type Read,
  readOf,
  UNIQUE_CHECK,
  UNIQUE_MESSAGE,
  UNIQUE_TYPES,
} from "./schema-fields";
import type { Source } from "./syntax";
import type { Bound, SchemaField } from "./types";

// The writer of zod (G3 of the big test): the constraints of a field, as the popover « Contraintes
// · champ » sets them, written in its code. It reads the field as the reader does, method by
// method, to know which method says which constraint; it changes only those whose value changes,
// and keeps the rest as written: a message (`.min(1, "Au moins un")`), a rule in code, the order.
// Zod 4 (4.6.7 checked): a format is its own constructor (`z.email()`, `z.iso.date()`), a whole
// number is `z.int()`, whose `.int()` method zod calls legacy. A date's bounds are `.min(Date)`
// and `.max(Date)`, each included; a list has no method for « Sans doublon »: the tool writes it
// as a `.refine` of one form, which the reader knows.

/** The constraints of a field the popover sets, by its type; absent, a constraint is not there. */
export interface FieldConstraints {
  /** A number's value, a text's length (inclusive only). */
  min?: Bound;
  max?: Bound;
  int?: true;
  multipleOf?: number;
  /** As the reader says it: `email`, `url`, `uuid`, `date`, `datetime`, `ip`, or a zod name. */
  format?: string;
  /** A regular expression, as written in code: `/^[A-Z]{3}$/`. */
  pattern?: string;
  /** How many elements a list holds, and whether one may be there twice (« Sans doublon »). */
  items?: { min?: number; max?: number; unique?: true };
  /** A date's bounds, included: `2026-01-31`, or a moment with its offset. */
  after?: string;
  before?: string;
  /** The values of a list of values. */
  values?: string[];
}

/** The constraints of a field written in its file: `editWorkflow`'s edit `constraints`. */
export interface FieldConstraintsEdit {
  /** Where the zod of the field starts, and that zod, as the reader read them. */
  at: number;
  code: string;
  constraints: FieldConstraints;
  /**
   * The constraints `constraints` was composed from, as the field said them then. Given, a field
   * whose zod changed since is still the one at `at` (an edit that landed before this one moved
   * it there), and only what `constraints` changes from them is written over what it says now:
   * two bounds typed in a row, the second composed before the first was written (J24).
   */
  from?: FieldConstraints;
}

/** The keys of the constraints a field has, as {@link constraintsOf} reads them. */
type Constrained = Pick<
  SchemaField,
  | "min"
  | "max"
  | "int"
  | "multipleOf"
  | "format"
  | "pattern"
  | "items"
  | "after"
  | "before"
  | "values"
>;

/** The constraints of a field as the reader read it: where the popover starts. */
export function constraintsOf(field: Constrained): FieldConstraints {
  const { min, max, int, multipleOf, format, pattern, items, after, before, values } = field;
  return {
    ...(min && { min }),
    ...(max && { max }),
    ...(int && { int }),
    ...(multipleOf !== undefined && { multipleOf }),
    ...(format !== undefined && { format }),
    ...(pattern !== undefined && { pattern }),
    ...(items && (items.min !== undefined || items.max !== undefined || items.unique) && { items }),
    ...(after !== undefined && { after }),
    ...(before !== undefined && { before }),
    ...(values && { values }),
  };
}

/** The constructor of each format the popover offers, as zod 4 writes it. */
const FORMAT_CONSTRUCTORS: Record<string, string> = {
  email: "email",
  url: "url",
  uuid: "uuid",
  date: "iso.date",
  datetime: "iso.datetime",
  // Zod 4 has no `z.ip()`: an address of either kind is two schemas.
  ip: "ipv4",
};

/**
 * Methods that change what follows them (a list, a field that may be left out, another type) or
 * only document it: a new constraint goes before the first of them.
 */
const STOPS = new Set([
  "array",
  "optional",
  "nullable",
  "nullish",
  "default",
  "prefault",
  "catch",
  "transform",
  "pipe",
  "brand",
  "readonly",
  "describe",
  "meta",
  "or",
  "and",
]);

type Key = "min" | "max" | "int" | "multipleOf" | "format" | "pattern" | "after" | "before";
const KEYS: readonly Key[] = [
  "format",
  "min",
  "max",
  "int",
  "multipleOf",
  "pattern",
  "after",
  "before",
];

/** The keys of a layer: those of a field's value, or the bounds of its list. */
type Values = Partial<Record<Key, unknown>>;

/** A method written: `.min(3)`, or `.positive()` with no argument. */
interface Written {
  name: string;
  arg?: string;
}

const GONE = "Ce champ n'est plus dans le code : il a changé depuis.";

/** A field's zod as the reader reads it: its constructor, then its methods. */
type Chain = NonNullable<ReturnType<typeof chainOf>>;

/** The methods of one layer of a field (its value, or its list) and where a new one goes. */
interface Layer {
  methods: readonly Method[];
  /** The keys each method says, given the type of the field. */
  owned: Map<Method, Key[]>;
  /** Where a new method goes: after the last constraint, before the first of {@link STOPS}. */
  end: number;
  /** What comes before the dot of its methods, when they are on lines of their own. */
  lead: string;
}

function layerOf(
  methods: readonly Method[],
  start: number,
  type: Read["type"],
  items: boolean,
  source: Source,
): Layer {
  const owned = new Map<Method, Key[]>();
  let end = start;
  let stopped = false;
  let lead = "";
  for (const method of methods) {
    if (STOPS.has(method.name)) stopped = true;
    if (!stopped) {
      end = method.to;
      lead = leadOf(method, source);
    }
    // What the method says alone, on a field of the same type: the keys it owns.
    const probe: Read = items ? { type, array: true } : { type };
    if (apply(probe, method, source) !== "read") continue;
    const keys = items
      ? (["min", "max"] as const).filter((key) => probe.items?.[key] !== undefined)
      : KEYS.filter((key) => probe[key] !== undefined);
    if (keys.length > 0) owned.set(method, keys);
  }
  return { methods, owned, end, lead };
}

/** The spaces and lines between a method and what it is called on. */
export function leadOf(method: Method, source: Source) {
  const text = source.text.slice(method.from, method.to);
  return text.slice(0, text.indexOf("."));
}

function render(written: readonly Written[], lead: string) {
  return written.map(({ name, arg }) => `${lead}.${name}(${arg ?? ""})`).join("");
}

/** A number as code; a finite one only. */
function numberCode(value: number) {
  if (!Number.isFinite(value)) refuse("Une contrainte se donne par un nombre.");
  return String(value);
}

/** A bound of a number, in the method the code already uses for it when it can. */
function bound(side: "min" | "max", value: Bound, before: Method | undefined): Written {
  const names = value.exclusive
    ? [side === "min" ? "gt" : "lt"]
    : side === "min"
      ? ["min", "gte"]
      : ["max", "lte"];
  if (before && names.includes(before.name)) {
    return { name: before.name, arg: numberCode(value.value) };
  }
  if (value.exclusive && value.value === 0)
    return { name: side === "min" ? "positive" : "negative" };
  return { name: names[0] ?? side, arg: numberCode(value.value) };
}

/**
 * The methods that say `keys` with the values wanted, in the place of `before` (the method that
 * said them) or at the end of the layer. The format and a whole number are their constructor's.
 */
function written(
  keys: readonly Key[],
  wanted: Values,
  type: Read["type"],
  items: boolean,
  before: Method | undefined,
): Written[] {
  const methods: Written[] = [];
  const min = wanted.min as Bound | number | undefined;
  const max = wanted.max as Bound | number | undefined;
  const count = (value: Bound | number) => (typeof value === "number" ? value : value.value);
  if (
    (items || type === "text") &&
    keys.includes("min") &&
    keys.includes("max") &&
    min !== undefined &&
    max !== undefined &&
    count(min) === count(max) &&
    before?.name === "length"
  ) {
    return [{ name: "length", arg: numberCode(count(min)) }];
  }
  for (const key of keys) {
    const value = wanted[key];
    if (value === undefined) continue;
    switch (key) {
      case "min":
      case "max":
        methods.push(
          items || type === "text"
            ? { name: key, arg: numberCode(count(value as Bound | number)) }
            : bound(key, value as Bound, before),
        );
        break;
      case "int":
        methods.push({ name: "int" });
        break;
      case "multipleOf":
        methods.push({
          name: before?.name === "step" ? "step" : "multipleOf",
          arg: numberCode(value as number),
        });
        break;
      case "pattern":
        methods.push({ name: "regex", arg: value as string });
        break;
      case "after":
      case "before":
        methods.push({
          name: key === "after" ? "min" : "max",
          arg: `new Date(${quoted(value as string)})`,
        });
        break;
      case "format":
        // Its constructor says it.
        break;
    }
  }
  return methods;
}

/**
 * Rewrites the methods of a layer whose keys change, and adds those no method says yet at its end:
 * the changes, in `changes`. `skip` are the keys a constructor says, written apart.
 */
function rewrite(
  layer: Layer,
  current: Values,
  wanted: Values,
  type: Read["type"],
  items: boolean,
  skip: ReadonlySet<Key>,
  source: Source,
  changes: TextChange[],
) {
  const same = (key: Key) => JSON.stringify(current[key]) === JSON.stringify(wanted[key]);
  const changed = new Set(KEYS.filter((key) => !same(key)));
  // The last method that says a key gives its value: it is the one rewritten, the others go.
  const last = new Map<Key, Method>();
  for (const method of layer.methods) {
    for (const key of layer.owned.get(method) ?? []) last.set(key, method);
  }
  for (const [method, keys] of layer.owned) {
    if (!keys.some((key) => changed.has(key))) continue;
    const kept = keys.filter((key) => last.get(key) === method && !skip.has(key));
    const methods = written(kept, wanted, type, items, method);
    const [only] = methods;
    const [first] = method.args;
    if (methods.length === 1 && only?.name === method.name && only.arg !== undefined && first) {
      // The same method with another value: its message, if any, stays.
      changes.push({ from: first.from, to: first.to, insert: only.arg });
      continue;
    }
    const lead = leadOf(method, source);
    const from = methods.length === 0 ? method.from : method.from + lead.length;
    changes.push({ from, to: method.to, insert: render(methods, "") });
  }
  const added = KEYS.filter(
    (key) => changed.has(key) && !skip.has(key) && !last.has(key) && wanted[key] !== undefined,
  );
  if (added.length > 0) {
    changes.push({
      from: layer.end,
      to: layer.end,
      insert: render(written(added, wanted, type, items, undefined), layer.lead),
    });
  }
}

/** The constructor of a format, by what the reader says of it. */
function constructorOf(format: string | undefined) {
  if (format === undefined) return "string";
  const known = FORMAT_CONSTRUCTORS[format] ?? (OTHER_FORMATS.has(format) ? format : undefined);
  return known ?? refuse(`L'outil n'écrit pas le format « ${format} ».`);
}

const PATTERN = /^\/((?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+)\/([dgimsuvy]*)$/;

/** Refuses constraints that no code can hold, or that the type of the field does not take. */
function check(wanted: FieldConstraints, type: Read["type"], array: boolean) {
  const { min, max, multipleOf, format, pattern, items, after, before, values } = wanted;
  const count = (value: number | undefined, what: string) => {
    if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
      refuse(`${what} est un nombre entier, positif ou nul.`);
    }
  };
  const ordered = (low: Bound | undefined, high: Bound | undefined) => {
    if (!low || !high) return;
    if (low.value > high.value || (low.value === high.value && (low.exclusive || high.exclusive))) {
      refuse("Le minimum dépasse le maximum.");
    }
  };
  const takes: Record<Read["type"], readonly (keyof FieldConstraints)[]> = {
    text: ["min", "max", "format", "pattern"],
    number: ["min", "max", "int", "multipleOf"],
    enum: ["values"],
    boolean: [],
    date: ["after", "before"],
    object: [],
    code: [],
  };
  for (const key of Object.keys(wanted) as (keyof FieldConstraints)[]) {
    if (wanted[key] === undefined) continue;
    if (key === "items") {
      if (!array) refuse("Ce champ n'est pas un tableau : il n'a pas de nombre d'éléments.");
      continue;
    }
    if (!takes[type].includes(key)) {
      refuse("Ce type de champ n'a pas cette contrainte : elle s'écrit dans la vue Code.");
    }
  }
  if (type === "text") {
    if (min?.exclusive || max?.exclusive) refuse("Une longueur se borne au nombre près.");
    count(min?.value, "Une longueur");
    count(max?.value, "Une longueur");
    if (format !== undefined) constructorOf(format);
    if (pattern !== undefined) {
      const [, body, flags] = PATTERN.exec(pattern) ?? [];
      let valid = body !== undefined;
      try {
        if (valid) new RegExp(body ?? "", flags);
      } catch {
        valid = false;
      }
      if (!valid) refuse("Ce motif n'est pas une expression régulière : /^[A-Z]{3}$/.");
    }
  }
  if (type === "number") {
    for (const value of [min?.value, max?.value, multipleOf]) {
      if (value !== undefined) numberCode(value);
    }
    if (multipleOf !== undefined && multipleOf <= 0)
      refuse("Un multiple se donne par un nombre positif.");
  }
  ordered(min, max);
  count(items?.min, "Un nombre d'éléments");
  count(items?.max, "Un nombre d'éléments");
  if (items?.min !== undefined && items.max !== undefined && items.min > items.max) {
    refuse("Le minimum dépasse le maximum.");
  }
  if (items?.unique && !UNIQUE_TYPES.has(type)) {
    refuse(
      "« Sans doublon » compare des textes, des nombres, des valeurs ou des booléens : cette liste se vérifie dans la vue Code.",
    );
  }
  for (const day of [after, before]) {
    if (day !== undefined && !isDateText(day)) {
      refuse("Une date s'écrit 2026-01-31, ou 2026-01-31T09:00:00Z.");
    }
  }
  if (after !== undefined && before !== undefined && Date.parse(after) > Date.parse(before)) {
    refuse("La date « Après » dépasse la date « Avant ».");
  }
  if (values) {
    if (values.length === 0) refuse("Une liste de valeurs en a au moins une.");
    if (values.some((value) => value === "")) refuse("Une valeur de la liste n'est pas vide.");
    if (new Set(values).size !== values.length) refuse("Chaque valeur de la liste est unique.");
  }
}

/**
 * The zod of the field that starts at `at`: the one written `code`, or with no code the whole
 * value of its property, whatever it says now. Undefined when none starts there.
 */
function zodAt(source: Source, at: number, code?: string) {
  let node: SyntaxNode | null = source.top.resolveInner(at, 1);
  while (node && node.from === at) {
    const call = node.name === "CallExpression" && node.parent?.name === "Property";
    if (call && (code === undefined || source.of(node) === code)) return node;
    if (code !== undefined && node.name === "CallExpression" && source.of(node) === code) break;
    node = node.parent;
  }
  return undefined;
}

/** The zod of the field at `at`, as the reader read it; refused when the code changed since. */
export function fieldAt(source: Source, at: number, code: string) {
  return zodAt(source, at, code) ?? refuse(GONE);
}

/**
 * The zod a constraints edit writes: the field as read, or once it changed since, the one at its
 * place when the edit says what it was composed from (`from`). Undefined when it is gone.
 */
export function constrainedField(source: Source, { at, code, from }: FieldConstraintsEdit) {
  const read = zodAt(source, at, code);
  return { node: read ?? (from ? zodAt(source, at) : undefined), moved: !read };
}

/**
 * What a change composed from `from` asks of a field that says `now`: each constraint it changes
 * from `from`, the others as the field says them now; the bounds of a list one by one.
 */
export function rebased(
  from: FieldConstraints,
  wanted: FieldConstraints,
  now: FieldConstraints,
): FieldConstraints {
  const merge = <T extends object>(base: T, mine: T, theirs: T): Partial<T> => {
    const result: Partial<T> = {};
    const keys = new Set([...Object.keys(base), ...Object.keys(mine), ...Object.keys(theirs)]);
    for (const key of keys as Set<keyof T>) {
      const changed = JSON.stringify(base[key]) !== JSON.stringify(mine[key]);
      const value = changed ? mine[key] : theirs[key];
      if (value !== undefined) result[key] = value;
    }
    return result;
  };
  const merged = merge(from, wanted, now);
  const list = merge(from.items ?? {}, wanted.items ?? {}, now.items ?? {});
  if (Object.keys(list).length > 0) merged.items = list;
  else delete merged.items;
  return merged;
}

/**
 * Writes the constraints of a field of a zod schema (G3): the changes, in the writer; refused, in
 * French, when it cannot. `at` and `code` are the reader's.
 */
export function constrainField(writer: Writer, edit: FieldConstraintsEdit) {
  const { source } = writer;
  const { node, moved } = constrainedField(source, edit);
  if (!node) refuse(GONE);
  const read = readOf(node, source);
  const chain = chainOf(node, source);
  if (!read || !chain)
    refuse("Ce champ s'écrit en code : ses contraintes se changent dans la vue Code.");
  const constraints =
    moved && edit.from
      ? rebased(edit.from, edit.constraints, constraintsOf(read))
      : edit.constraints;
  if (chain.head === "optional") {
    refuse("Ce champ est écrit z.optional(…) : ses contraintes se changent dans la vue Code.");
  }
  check(constraints, read.type, read.array === true);
  const changes: TextChange[] = [];

  // Its layers: the value, then its list. `z.array(z.string().min(3)).min(1)`, or
  // `z.string().min(3).array().min(1)`.
  let value: Chain;
  let list: Layer | undefined;
  if (chain.head === "array") {
    const element = chain.args[0];
    const inner = element && chainOf(element, source);
    if (!inner) refuse("Ce champ s'écrit en code : ses contraintes se changent dans la vue Code.");
    value = inner;
    list = layerOf(chain.methods, chain.call.to, read.type, true, source);
  } else if (read.array) {
    const index = chain.methods.findIndex((method) => method.name === "array");
    const arrayCall = chain.methods[index];
    if (!arrayCall) refuse(GONE);
    value = { ...chain, methods: chain.methods.slice(0, index) };
    list = layerOf(chain.methods.slice(index + 1), arrayCall.to, read.type, true, source);
  } else {
    value = chain;
  }
  const layer = layerOf(value.methods, value.call.to, read.type, false, source);

  // What the constructor says: a format, a whole number, the values of a list.
  const skip = new Set<Key>();
  const callee = value.callee;
  const path = source.path(callee) ?? [];
  const coerced = path.includes("coerce");
  const head = (name: string) => {
    if (coerced) refuse("Ce champ est écrit z.coerce : son type se change dans la vue Code.");
    changes.push({ from: callee.from, to: callee.to, insert: `${path[0]}.${name}` });
  };
  if (read.type === "text") {
    skip.add("format");
    if (read.format !== constraints.format) {
      const next = constructorOf(constraints.format);
      if (next !== value.head) head(next);
    }
  }
  if (read.type === "number" && read.int !== constraints.int) {
    const integer = value.head === "int" || value.head === "int32" || value.head === "uint32";
    if (constraints.int && value.head === "number" && !coerced) {
      skip.add("int");
      head("int");
    } else if (!constraints.int && integer) {
      if (value.head !== "int") {
        refuse(`z.${value.head}() borne aussi le nombre : changez-le dans la vue Code.`);
      }
      head("number");
    }
  }
  if (read.type === "enum" && JSON.stringify(read.values) !== JSON.stringify(constraints.values)) {
    const [list] = value.args;
    if (read.values === undefined || !list) {
      refuse(
        "Ces valeurs ne sont pas écrites telles quelles : elles se changent dans la vue Code.",
      );
    }
    if (!constraints.values) refuse("Une liste de valeurs en a au moins une.");
    changes.push({
      from: list.from,
      to: list.to,
      insert: `[${constraints.values.map((each) => JSON.stringify(each)).join(", ")}]`,
    });
  }

  const current: Values = { ...read };
  rewrite(layer, current, { ...constraints }, read.type, false, skip, source, changes);
  if (list) {
    rewrite(
      list,
      { ...read.items },
      { ...constraints.items },
      read.type,
      true,
      new Set(),
      source,
      changes,
    );
    // « Sans doublon »: its `.refine` at the end of the list, after a bound added there (the
    // editor joins two insertions at one place in their order), or each of them gone.
    const unique = constraints.items?.unique === true;
    if ((read.items?.unique === true) !== unique) {
      if (unique) {
        changes.push({
          from: list.end,
          to: list.end,
          insert: `${list.lead}.refine(${UNIQUE_CHECK}, ${quoted(UNIQUE_MESSAGE)})`,
        });
      } else {
        for (const method of list.methods) {
          if (isUnique(method, source))
            changes.push({ from: method.from, to: method.to, insert: "" });
        }
      }
    }
  }
  for (const change of changes) writer.change(change.from, change.to, change.insert);
}
