import { quoted } from "./edit-writer";
import type { TableColumn } from "./types";

// What a column takes when a row gives it nothing, as the forms write it (gardening test of
// 2026-12-15, K9): `.default(1)`, `.default("prévu")`, `.defaultNow()`. Typed as a person types
// it, « 1 250,50 », and written as its type reads it. A default written as code (`sql`, a function
// of the app) stays the code's.

/** What a default is, by the type of its column. */
export type DefaultKind =
  | "text"
  | "int"
  | "decimal"
  | "number"
  | "boolean"
  | "choice"
  | "day"
  | "moment";

/** The default of a day or a moment: when the row is written, the only one the forms give. */
export const NOW = "now";

const KINDS: Record<string, DefaultKind> = {
  text: "text",
  varchar: "text",
  char: "text",
  integer: "int",
  smallint: "int",
  doublePrecision: "number",
  real: "number",
  boolean: "boolean",
  date: "day",
  timestamp: "moment",
};

/** What Postgres holds in an integer of each size. */
const LARGEST: Record<string, number> = { integer: 2_147_483_647, smallint: 32_767 };

function kindOf(column: TableColumn): DefaultKind | undefined {
  if (column.array || column.primaryKey || column.references) return undefined;
  if (column.values) return "choice";
  if (column.type === "numeric" || column.type === "decimal") {
    // Drizzle keeps every digit of a numeric in a string, unless its mode says otherwise.
    if (column.mode === undefined || column.mode === "string") return "decimal";
    return column.mode === "number" ? "number" : undefined;
  }
  return Object.hasOwn(KINDS, column.type) ? KINDS[column.type] : undefined;
}

const NUMBER = /^-?\d+(\.\d+)?$/;

/** A number as typed in French, as code reads it: « 1 250,50 » is 1250.50. */
const numberTyped = (text: string) => text.replaceAll(/[\s\u00a0\u202f]/g, "").replace(",", ".");

/** A value as the forms give it, read from the code of `.default(…)`; none for other code. */
function valueOf(kind: DefaultKind, code: string): string | undefined {
  if (kind === "day" || kind === "moment") return undefined;
  if (kind === "boolean") return code === "true" || code === "false" ? code : undefined;
  if (kind === "int" || kind === "number") return NUMBER.test(code) ? code : undefined;
  if (!code.startsWith('"')) return undefined;
  try {
    const value: unknown = JSON.parse(code);
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The default of a column the forms can write, and its value now, if it has one; nothing for a
 * column whose default is the code's: a key, a relation, a list, an expression, a function.
 */
export function columnDefaultOf(
  column: TableColumn,
): { kind: DefaultKind; value?: string } | undefined {
  const kind = kindOf(column);
  if (kind === undefined) return undefined;
  if (column.default !== undefined) {
    const value = valueOf(kind, column.default);
    return value === undefined ? undefined : { kind, value };
  }
  if (column.defaultNow)
    return kind === "day" || kind === "moment" ? { kind, value: NOW } : undefined;
  return column.filled ? undefined : { kind };
}

/** What a default is checked against, besides its kind. */
export interface DefaultOf {
  name: string;
  kind: DefaultKind;
  /** The values of a list of choices. */
  values?: readonly string[] | undefined;
  /** The function of its column, when it bounds it: `smallint`. */
  type?: string;
  /** A decimal of « Nouvelle table »: ten digits, two after the point. */
  amount?: boolean;
}

/** The call that gives a column its default, `default(1)`, or why it cannot be written. */
export function defaultCall(
  { name, kind, values, type = "integer", amount = false }: DefaultOf,
  value: string | boolean,
): { call: string } | { refused: string } {
  const refuse = (reason: string) => ({
    refused: `La valeur par défaut de ${name}, ${String(value)}, ${reason}.`,
  });
  switch (kind) {
    case "boolean":
      return typeof value === "boolean"
        ? { call: `default(${value})` }
        : { refused: `La valeur par défaut de ${name} est Oui ou Non.` };
    case "choice":
      return typeof value === "string" && values?.includes(value)
        ? { call: `default(${quoted(value)})` }
        : refuse("n'est pas une de ses valeurs");
    case "day":
    case "moment":
      return value === NOW
        ? { call: "defaultNow()" }
        : {
            refused: `La colonne ${name} ne prend par défaut que le moment de l'écriture : écrivez une autre valeur dans le code.`,
          };
    case "text":
      return { call: `default(${quoted(String(value))})` };
  }
  const typed = numberTyped(String(value));
  if (kind === "int") {
    if (!/^-?\d+$/.test(typed)) return refuse("n'est pas un nombre entier");
    const integer = Number(typed);
    return Math.abs(integer) > (LARGEST[type] ?? LARGEST.integer!)
      ? refuse("dépasse ce qu'un entier contient")
      : { call: `default(${integer})` };
  }
  if (!NUMBER.test(typed)) return refuse("n'est pas un nombre");
  if (kind === "number") return { call: `default(${Number(typed)})` };
  if (amount) {
    const [whole = "", cents = ""] = typed.replace("-", "").split(".");
    if (whole.length > 10) return refuse("a plus de dix chiffres avant la virgule");
    if (cents.length > 2) return refuse("a plus de deux chiffres après la virgule");
  }
  return { call: `default(${quoted(typed)})` };
}
