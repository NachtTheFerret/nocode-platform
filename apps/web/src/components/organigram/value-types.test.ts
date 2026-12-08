import type { TableColumn } from "@repo/element-index";
import { describe, expect, it } from "vitest";

import { columnValueType, parameterValueType } from "#src/components/organigram/value-types";

const at = { from: 0, to: 1, line: 1, endLine: 1 };
const column = (type: string, more: Partial<TableColumn> = {}): TableColumn => ({
  name: "a",
  type,
  at,
  ...more,
});

describe("what a value of a column is, as Drizzle gives it (P15)", () => {
  it("gives a yes or no to a boolean, and the list of a text that lists its values", () => {
    expect(columnValueType(column("boolean"))).toEqual({ type: "boolean" });
    expect(columnValueType(column("text", { values: ["draft", "sent"] }))).toEqual({
      type: "enum",
      values: ["draft", "sent"],
    });
    // A column of a pgEnum is read under the name of its enum: its values say it all the same.
    expect(columnValueType(column("parcelState", { values: ["new"] }))).toEqual({
      type: "enum",
      values: ["new"],
    });
    // No value listed: a text with no control of its own.
    expect(columnValueType(column("text", { values: [] }))).toBeUndefined();
    expect(columnValueType(column("text"))).toBeUndefined();
  });

  it("gives a Date to a timestamp, a text to one in its mode string, and a day to a date", () => {
    expect(columnValueType(column("timestamp"))).toEqual({ type: "date" });
    expect(columnValueType(column("timestamp", { mode: "date" }))).toEqual({ type: "date" });
    expect(columnValueType(column("timestamp", { mode: "string" }))).toEqual({
      type: "text",
      format: "datetime",
    });
    expect(columnValueType(column("date"))).toEqual({ type: "text", format: "date" });
    expect(columnValueType(column("date", { mode: "string" }))).toEqual({
      type: "text",
      format: "date",
    });
    // A day as a Date has no field of its own: an expression gives it.
    expect(columnValueType(column("date", { mode: "date" }))).toBeUndefined();
  });

  it("gives a number to the columns Drizzle reads as one, and none to a bigint or a numeric", () => {
    for (const type of ["integer", "smallint", "serial", "smallserial", "doublePrecision", "real"])
      expect(columnValueType(column(type)), type).toEqual({ type: "number" });
    expect(columnValueType(column("bigint", { mode: "number" }))).toEqual({ type: "number" });
    expect(columnValueType(column("bigserial", { mode: "number" }))).toEqual({ type: "number" });
    // A bigint is a BigInt in its mode bigint, and a numeric a text: no number for them.
    expect(columnValueType(column("bigint", { mode: "bigint" }))).toBeUndefined();
    expect(columnValueType(column("numeric"))).toBeUndefined();
    expect(columnValueType(column("uuid"))).toBeUndefined();
    expect(columnValueType(column("jsonb"))).toBeUndefined();
  });

  it("gives nothing to a column that holds a list", () => {
    expect(columnValueType(column("text", { array: true, values: ["a"] }))).toBeUndefined();
    expect(columnValueType(column("integer", { array: true }))).toBeUndefined();
    expect(columnValueType(column("boolean", { array: true }))).toBeUndefined();
  });
});

describe("what a value given to a parameter is, as its type is written (P15)", () => {
  it("gives a yes or no to a boolean, a number, a Date, and the list of a union of texts", () => {
    expect(parameterValueType("boolean")).toEqual({ type: "boolean" });
    expect(parameterValueType(" number ")).toEqual({ type: "number" });
    expect(parameterValueType("Date")).toEqual({ type: "date" });
    expect(parameterValueType('"low" | "high"')).toEqual({ type: "enum", values: ["low", "high"] });
    // Written on its lines, with a bar first, in single quotes, a text twice, a single text.
    expect(parameterValueType("\n  | 'low'\n  | 'high'\n  | 'low'")).toEqual({
      type: "enum",
      values: ["low", "high"],
    });
    expect(parameterValueType('"express"')).toEqual({ type: "enum", values: ["express"] });
  });

  it("gives nothing to a type the index does not resolve, nor to a text the list could not pick", () => {
    for (const type of [
      undefined,
      "string",
      "Priority",
      "boolean[]",
      "Array<number>",
      "{ id: string }",
      '"low" | null',
      '"low" | string',
      "string | undefined",
      '"" | "low"',
      '"a\\"b" | "c"',
      '"a|b"',
      "",
    ])
      expect(parameterValueType(type), String(type)).toBeUndefined();
  });
});
