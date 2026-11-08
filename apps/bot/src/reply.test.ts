import { describe, expect, it } from "vitest";

import { fitLines, MESSAGE_LIMIT, shorten } from "#src/reply";

describe("shorten", () => {
  it("keeps a text at the limit and cuts one beyond it", () => {
    expect(shorten("abcde", 5)).toBe("abcde");
    expect(shorten("abcdef", 5)).toBe("abcd…");
  });

  it("never cuts a character in two", () => {
    expect(shorten("😀".repeat(10), 4).isWellFormed()).toBe(true);
  });
});

describe("fitLines", () => {
  it("joins lines that fit", () => {
    expect(fitLines(["a", "b"])).toBe("a\nb");
  });

  it("keeps a message of exactly the limit", () => {
    const lines = ["x".repeat(MESSAGE_LIMIT - 2), "y"];
    expect(fitLines(lines)).toBe(lines.join("\n"));
  });

  it("leaves out the lines past the limit and says how many", () => {
    const lines = Array.from({ length: 30 }, (_, index) => `${index}`.padEnd(100, "."));
    const text = fitLines(lines);
    // 19 lines of 100 characters and their line breaks (1919), plus the note (12): 1931.
    expect(text).toHaveLength(1931);
    expect(text).toMatch(/…and 11 more$/);
  });

  it("shortens a single line longer than a message", () => {
    expect(fitLines(["z".repeat(5000)])).toHaveLength(MESSAGE_LIMIT);
  });

  it("shortens a first line that does not fit, and still says what is left out", () => {
    const text = fitLines(["z".repeat(5000), "next"]);
    expect(text).toHaveLength(MESSAGE_LIMIT);
    expect(text).toMatch(/…\n…and 1 more$/);
  });

  it("returns an empty text for no lines", () => {
    expect(fitLines([])).toBe("");
  });
});
