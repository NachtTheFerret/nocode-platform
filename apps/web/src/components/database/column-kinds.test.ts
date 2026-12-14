import { describe, expect, it } from "vitest";

import {
  choiceSaid,
  fieldOf,
  kindOf,
  numberKindOf,
  numberOf,
  shortType,
  typedOf,
} from "#src/components/database/column-kinds";

// The lists of the form showed `en_cours`, `termine` as the code writes them (gardening test of
// 2026-12-13).
describe("a value of a list said in words", () => {
  it("reads its underscores and dashes as spaces, its first letter upper case", () => {
    expect(choiceSaid("en_cours")).toBe("En cours");
    expect(choiceSaid("a-faire")).toBe("A faire");
    expect(choiceSaid("termine")).toBe("Termine");
    expect(choiceSaid("EUR")).toBe("EUR");
    expect(choiceSaid("été")).toBe("Été");
  });

  it("keeps a value with no word as it is", () => {
    expect(choiceSaid("_")).toBe("_");
    expect(choiceSaid("")).toBe("");
  });
});

describe("the kind of a column, by its type in Postgres", () => {
  it("knows booleans, dates, moments, dates and times and times, with their precision", () => {
    expect(kindOf("boolean")).toBe("boolean");
    expect(kindOf("date")).toBe("date");
    expect(kindOf("timestamp with time zone")).toBe("instant");
    expect(kindOf("timestamp(3) with time zone")).toBe("instant");
    expect(kindOf("timestamp")).toBe("timestamp");
    expect(kindOf("timestamp(6) without time zone")).toBe("timestamp");
    expect(kindOf("time")).toBe("time");
    expect(kindOf("time(0) without time zone")).toBe("time");
  });

  it("leaves any other type to its text, a time with a zone too", () => {
    for (const type of ["text", "uuid", "integer", "jsonb", "time with time zone", "interval"]) {
      expect(kindOf(type)).toBe("text");
    }
  });
});

describe("a type written short", () => {
  it("writes the long names of Postgres as its users do, and leaves the others", () => {
    expect(shortType("timestamp with time zone")).toBe("timestamptz");
    expect(shortType("timestamp(3) with time zone")).toBe("timestamptz(3)");
    expect(shortType("timestamp without time zone")).toBe("timestamp");
    expect(shortType("time with time zone")).toBe("timetz");
    expect(shortType("character varying(255)")).toBe("varchar(255)");
    expect(shortType("character(2)")).toBe("char(2)");
    expect(shortType("double precision")).toBe("float8");
    expect(shortType("timestamp with time zone[]")).toBe("timestamptz[]");
    expect(shortType("uuid")).toBe("uuid");
    expect(shortType("text")).toBe("text");
  });
});

describe("a number typed in the field of its column", () => {
  it("knows the columns that hold a number, whole or not", () => {
    for (const type of ["smallint", "integer", "bigint"])
      expect(numberKindOf(type)).toBe("integer");
    for (const type of ["real", "double precision", "numeric", "numeric(10,2)", "numeric(10, 2)"]) {
      expect(numberKindOf(type)).toBe("decimal");
    }
    for (const type of ["text", "uuid", "interval", "integer[]"]) {
      expect(numberKindOf(type)).toBeUndefined();
    }
  });

  // « 25,5 » was refused by Postgres, in English (test of 2026-12-13).
  it("reads a number as French writes it, and nothing that is not one", () => {
    expect(numberOf("25,5", "decimal")).toBe("25.5");
    expect(numberOf(" 1 250,75 ", "decimal")).toBe("1250.75");
    expect(numberOf("1\u202f250", "integer")).toBe("1250");
    expect(numberOf("-3", "integer")).toBe("-3");
    expect(numberOf(",5", "decimal")).toBe(".5");
    expect(numberOf("25,5", "integer")).toBeUndefined();
    expect(numberOf("abc", "decimal")).toBeUndefined();
    expect(numberOf("1,2,3", "decimal")).toBeUndefined();
    expect(numberOf("1e3", "decimal")).toBeUndefined();
  });
});

describe("a value of a date or a time as the browser's field writes it", () => {
  it("writes a date and time with no zone by its digits, seconds only when there are some", () => {
    // As Postgres writes them, which Drizzle reads as text; or as JSON.
    expect(fieldOf("timestamp", "2026-12-09 08:00:00")).toBe("2026-12-09T08:00");
    expect(fieldOf("timestamp", "2026-12-09 08:00:17")).toBe("2026-12-09T08:00:17");
    expect(fieldOf("timestamp", "2026-12-09T08:00:00.000Z")).toBe("2026-12-09T08:00");
    expect(fieldOf("timestamp", "2026-12-09 08:00:17.5")).toBe("2026-12-09T08:00:17.500");
    expect(fieldOf("date", "2026-12-24")).toBe("2026-12-24");
    expect(fieldOf("time", "14:30:00")).toBe("14:30");
    expect(fieldOf("time", "14:30:05")).toBe("14:30:05");
  });

  it("shows at most milliseconds, as far as the browser's fields go", () => {
    expect(fieldOf("timestamp", "2026-12-09 08:00:17.123456")).toBe("2026-12-09T08:00:17.123");
    expect(fieldOf("timestamp", "2026-12-09 08:00:00.000456")).toBe("2026-12-09T08:00");
    expect(fieldOf("time", "14:30:00.123456")).toBe("14:30:00.123");
  });

  it("cannot write what the browser does not read: its field is then its text", () => {
    expect(fieldOf("instant", "infinity")).toBeUndefined();
    expect(fieldOf("timestamp", "-infinity")).toBeUndefined();
    expect(fieldOf("date", 20_261_224)).toBeUndefined();
    expect(fieldOf("instant", "12026-01-01T00:00:00.000Z")).toBeUndefined();
    expect(fieldOf("instant", "2026-12-08 09:30:00+00 BC")).toBeUndefined();
    // A moment names its zone: without one, it is no moment.
    expect(fieldOf("instant", "2026-12-08 09:30:00")).toBeUndefined();
  });

  it("writes a moment at this browser's hour, and sends what is typed as its instant in UTC", () => {
    const typed = fieldOf("instant", "2026-12-08T09:30:00.000Z")!;
    expect(new Date(typed).toISOString()).toBe("2026-12-08T09:30:00.000Z");
    // Its zone as Postgres writes it, by hours, minutes and seconds.
    for (const [written, instant] of [
      ["2026-12-08 09:30:00.123456+00", "2026-12-08T09:30:00.123Z"],
      ["2026-12-08 09:30:00+01", "2026-12-08T08:30:00.000Z"],
      ["2026-12-08 09:30:00+05:30", "2026-12-08T04:00:00.000Z"],
      ["2026-12-08 09:30:00-03", "2026-12-08T12:30:00.000Z"],
      ["1871-03-18 08:00:00+00:09:21", "1871-03-18T07:50:39.000Z"],
      // A year under 100 is no year of the 1900s.
      ["0099-12-08 09:30:00+00", "0099-12-08T09:30:00.000Z"],
    ]) {
      expect(new Date(fieldOf("instant", written)!).toISOString()).toBe(instant);
    }
    expect(typedOf("instant", typed)).toBe("2026-12-08T09:30:00.000Z");
    expect(typedOf("timestamp", "2026-12-09T08:00")).toBe("2026-12-09T08:00");
  });
});
