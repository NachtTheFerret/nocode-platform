import { describe, expect, it } from "vitest";

import { LINE_SHOWN, patternOf, type SearchInput, searchFiles } from "#src/search";

const query = { caseSensitive: false, wholeWord: false, regex: false };

/** A search of one text, its lines as `[line, text, ranges as [from, to]]`. */
function linesOf(text: string, input: Partial<SearchInput> & { query: string }) {
  const { files } = searchFiles({
    ...query,
    files: [{ path: "a.ts", text, draft: false }],
    limit: 2000,
    ...input,
  });
  return (files[0]?.lines ?? []).map((line) => [
    line.line,
    line.text,
    line.ranges.map((range) => [range.from, range.to]),
  ]);
}

describe("the search in the files of a branch", () => {
  it("finds a text as it is, whatever its case, every match of a line", () => {
    expect(linesOf("const order = 1;\nOrder.id(order)\nnone\n", { query: "order" })).toEqual([
      [1, "const order = 1;", [[6, 11]]],
      [
        2,
        "Order.id(order)",
        [
          [0, 5],
          [9, 14],
        ],
      ],
    ]);
    // Its characters are no pattern.
    expect(linesOf("a.b axb a+b\n", { query: "a.b" })).toEqual([[1, "a.b axb a+b", [[0, 3]]]]);
  });

  it("matches the case, or a whole word, which letters of any script and `_` and `$` continue", () => {
    expect(linesOf("Order order\n", { query: "Order", caseSensitive: true })).toEqual([
      [1, "Order order", [[0, 5]]],
    ]);
    expect(
      linesOf("orders order_id $order orderé order\n", { query: "order", wholeWord: true }),
    ).toEqual([[1, "orders order_id $order orderé order", [[30, 35]]]]);
  });

  it("reads a regular expression of JavaScript, and skips the matches that are empty", () => {
    expect(
      linesOf("const a = 1;\nlet b;\n", { query: String.raw`^(const|let) (\w)`, regex: true }),
    ).toEqual([
      [1, "const a = 1;", [[0, 7]]],
      [2, "let b;", [[0, 5]]],
    ]);
    expect(linesOf("axb\n", { query: "x*", regex: true })).toEqual([[1, "axb", [[1, 2]]]]);
    expect(() => patternOf({ ...query, query: "(", regex: true })).toThrow(SyntaxError);
  });

  it("counts in UTF-16 as the editor does, past a character outside the basic plane", () => {
    expect(linesOf("📦 x 📦x\n", { query: "x" })).toEqual([
      [
        1,
        "📦 x 📦x",
        [
          [3, 4],
          [7, 8],
        ],
      ],
    ]);
    // An empty match next to one moves past the whole character.
    expect(linesOf("📦x\n", { query: "x?", regex: true })).toEqual([[1, "📦x", [[2, 3]]]]);
  });

  it("reads a line ended by CRLF without its CR, and the last line without its end", () => {
    expect(linesOf("one\r\ntwo\r\nthree", { query: "o" })).toEqual([
      [1, "one", [[0, 1]]],
      [2, "two", [[2, 3]]],
    ]);
    expect(linesOf("one\r\ntwo\r\nthree", { query: "e$", regex: true })).toEqual([
      [1, "one", [[2, 3]]],
      [3, "three", [[4, 5]]],
    ]);
  });

  it("cuts a long line around its first match, and says where the part shown starts", () => {
    const line = `${"a".repeat(1000)}needle${"b".repeat(1000)}`;
    const [found] = searchFiles({
      ...query,
      query: "needle",
      files: [{ path: "a.ts", text: line, draft: false }],
      limit: 10,
    }).files[0]!.lines;
    expect(found!.text).toHaveLength(LINE_SHOWN);
    expect(found!.offset).toBe(960);
    expect(found!.text.slice(found!.ranges[0]!.from, found!.ranges[0]!.to)).toBe("needle");
    // A match near the end shows the end of the line.
    const end = searchFiles({
      ...query,
      query: "needle",
      files: [{ path: "a.ts", text: `${"a".repeat(1000)}needle`, draft: false }],
      limit: 10,
    }).files[0]!.lines[0]!;
    expect(end.offset + end.text.length).toBe(1006);
  });

  it("stops at its limit of lines, and says when more were left", () => {
    const files = [
      { path: "a.ts", text: "x\nx\n", draft: false },
      { path: "b.ts", text: "y\n", draft: true },
      { path: "c.ts", text: "x\n", draft: false },
    ];
    const at = (limit: number) => searchFiles({ ...query, query: "x", files, limit });
    expect(at(1)).toEqual({
      files: [{ path: "a.ts", draft: false, lines: [expect.objectContaining({ line: 1 })] }],
      total: 1,
      truncated: true,
    });
    // Full after a.ts, with a match in c.ts still: more were left.
    expect(at(2)).toMatchObject({ total: 2, truncated: true });
    expect(at(3)).toMatchObject({ total: 3, truncated: false });
    expect(at(3).files.map((file) => file.path)).toEqual(["a.ts", "c.ts"]);
    // Full with nothing after it.
    expect(searchFiles({ ...query, query: "y", files, limit: 1 })).toMatchObject({
      total: 1,
      truncated: false,
      files: [{ path: "b.ts", draft: true }],
    });
  });
});
