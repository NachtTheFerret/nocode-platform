// The one list of types (test of 2026-12-13, J15): a column of a table, a field of an input and a
// field of a new event's payload say their types in the same words, in the same order. Each place
// offers those it can hold: a decimal and a relation are a column's, an object a field's.

/** The types, in the order every list gives them. */
export const TYPE_ORDER = [
  "text",
  "int",
  "decimal",
  "number",
  "boolean",
  "uuid",
  "date",
  "datetime",
  "enum",
  "object",
  "relation",
] as const;
export type TypeName = (typeof TYPE_ORDER)[number];

/** The types in words: « texte », not `string`. */
export const TYPE_WORDS: Record<TypeName, string> = {
  text: "texte",
  int: "entier",
  decimal: "décimal",
  number: "nombre",
  boolean: "booléen",
  uuid: "uuid",
  date: "date",
  datetime: "date et heure",
  enum: "liste de choix",
  object: "objet",
  relation: "relation",
};

/** The words of a type as a writer names it: its `string` is a text. */
export const wordsOf = (type: string) =>
  TYPE_WORDS[(type === "string" ? "text" : type) as TypeName] ?? type;
