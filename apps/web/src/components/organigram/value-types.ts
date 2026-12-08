import type { SchemaField, TableColumn } from "@repo/element-index";

// What a value of the drawer is (P15), as the schema of the field it is given to says it, or the
// column of the table a database step writes or compares: a fixed value then has the control of
// its type, a boolean its Oui | Non, a list of values its list, a day or a moment its field.

/** What a value is: its type, a list of them or not, the values of a list, the format of a text. */
export type ValueType = Pick<SchemaField, "type" | "array" | "values" | "format">;

/** The functions of Drizzle whose column holds a JavaScript number. */
const NUMBERS = new Set([
  "integer",
  "smallint",
  "serial",
  "smallserial",
  "doublePrecision",
  "real",
]);

/**
 * What a value of a column is, as Drizzle gives it to its query: the values a text lists; a yes or
 * no; a `timestamp` a Date, a text in its mode "string"; a `date` a text, a Date in its mode
 * "date", which has no field of a day; a number. A `bigint` is a number in its mode "number" only,
 * and a `numeric` a text. None for the others, and for a column that holds a list.
 */
export function columnValueType(column: TableColumn): ValueType | undefined {
  if (column.array) return undefined;
  if (column.values && column.values.length > 0) return { type: "enum", values: column.values };
  switch (column.type) {
    case "boolean":
      return { type: "boolean" };
    case "timestamp":
      return column.mode === "string" ? { type: "text", format: "datetime" } : { type: "date" };
    case "date":
      return column.mode === "date" ? undefined : { type: "text", format: "date" };
    case "bigint":
    case "bigserial":
      return column.mode === "number" ? { type: "number" } : undefined;
    default:
      return NUMBERS.has(column.type) ? { type: "number" } : undefined;
  }
}
