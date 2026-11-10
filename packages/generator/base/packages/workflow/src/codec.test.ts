import { describe, expect, it } from "vitest";

import { decode, encode } from "./codec";

/** What a value comes back as, through the JSON of a jsonb column. */
function roundTrip(value: unknown) {
  return decode(JSON.parse(JSON.stringify(encode(value))));
}

describe("the codec of the journal", () => {
  it("leaves plain JSON as it is", () => {
    const value = { text: "a", n: 1.5, ok: true, none: null, list: [1, { nested: "b" }] };
    expect(encode(value)).toEqual(value);
  });

  it.each<[string, unknown]>([
    ["a date", new Date("2026-01-02T03:04:05.678Z")],
    ["a bigint", 12_345_678_901_234_567_890n],
    ["undefined", undefined],
    ["a date in an array", [new Date(0), 1]],
    ["undefined in an array", [undefined, 1]],
  ])("gives back %s", (_name, value) => {
    expect(roundTrip(value)).toEqual(value);
  });

  it("gives back an invalid date as invalid", () => {
    expect(Number.isNaN((roundTrip(new Date(Number.NaN)) as Date).getTime())).toBe(true);
  });

  it.each<[string, unknown]>([
    ["its own tag", { $wf: "date", value: "2026-01-01" }],
    ["its own tag, nested", { outer: { $wf: "bigint", value: "1" } }],
    ["its escape", { $wf: "object", value: { a: 1 } }],
    ["its escape, escaped", { $wf: "object", value: { $wf: "undefined" } }],
  ])("does not mistake a user's object for %s", (_name, value) => {
    expect(roundTrip(value)).toEqual(value);
  });

  it("uses toJSON, as JSON does", () => {
    expect(roundTrip({ price: { toJSON: () => "12.50" } })).toEqual({ price: "12.50" });
  });

  it("drops what JSON drops", () => {
    expect(roundTrip({ keep: 1, gone: () => 1, also: undefined })).toEqual({ keep: 1 });
    expect(encode(Number.NaN)).toBeNull();
  });
});
