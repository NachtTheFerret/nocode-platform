import { describe, expect, it } from "vitest";

import { countChanges, diffLines } from "#src/lib/diff";

const kinds = (before: string, after: string) =>
  diffLines(before, after)!.map((line) => `${line.kind[0]}${line.text}`);

describe("diffLines", () => {
  it("keeps what is the same, and says what is added and removed", () => {
    expect(kinds("a\nb\nc\n", "a\nB\nc\nd\n")).toEqual(["sa", "rb", "aB", "sc", "ad"]);
    expect(kinds("", "x\n")).toEqual(["ax"]);
    expect(kinds("x\n", "")).toEqual(["rx"]);
    expect(kinds("same\n", "same\n")).toEqual(["ssame"]);
  });

  it("numbers each line in the text before and after", () => {
    expect(diffLines("a\nb\n", "a\nc\nb\n")).toEqual([
      { kind: "same", text: "a", before: 1, after: 1 },
      { kind: "added", text: "c", before: null, after: 2 },
      { kind: "same", text: "b", before: 2, after: 3 },
    ]);
  });

  it("finds the lines kept between two changes", () => {
    expect(kinds("1\n2\n3\n4\n5\n", "1\nX\n3\n4\nY\n")).toEqual([
      "s1",
      "r2",
      "aX",
      "s3",
      "s4",
      "r5",
      "aY",
    ]);
  });

  it("counts the lines added and removed", () => {
    expect(countChanges(diffLines("a\nb\n", "a\nc\nd\n")!)).toEqual({ added: 2, removed: 1 });
  });

  it("gives up on a part that differs too much to compare in the page", () => {
    const many = (prefix: string) =>
      Array.from({ length: 2500 }, (_, index) => `${prefix}${index}`).join("\n");
    expect(diffLines(many("a"), many("b"))).toBeNull();
    // The same size, mostly alike: the common start and end are set aside first.
    expect(diffLines(many("a"), `${many("a")}\nlast`)).not.toBeNull();
  });
});
