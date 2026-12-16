import { applyChanges } from "@repo/element-index";
import { describe, expect, it } from "vitest";

import {
  editsByPath,
  changesOf,
  isIdentifier,
  locationsOf,
  offsetIn,
  positionIn,
  pathOfUri,
  textAt,
} from "#src/lib/code-locations";
import { ROOT } from "#src/lib/language-server";

const range = (line: number, from: number, to = from) => ({
  start: { line, character: from },
  end: { line, character: to },
});

describe("pathOfUri", () => {
  it("reads a file of the branch as its path, and nothing outside it", () => {
    expect(pathOfUri(`${ROOT}apps/api/src/main.ts`)).toBe("apps/api/src/main.ts");
    expect(pathOfUri(`${ROOT}apps/api/src/caf%C3%A9%20au%20lait.ts`)).toBe(
      "apps/api/src/café au lait.ts",
    );
    expect(pathOfUri(ROOT)).toBeUndefined();
    expect(pathOfUri("file:///usr/lib/node/typescript/lib.d.ts")).toBeUndefined();
  });
});

describe("locationsOf", () => {
  it("reads one place, a list, or links, and names those outside the repository", () => {
    expect(locationsOf(null)).toEqual({ inside: [], outside: [] });
    expect(locationsOf({ uri: `${ROOT}a.ts`, range: range(1, 2, 3) })).toEqual({
      inside: [{ path: "a.ts", range: range(1, 2, 3) }],
      outside: [],
    });
    // A link is shown from its name, not from the whole declaration.
    expect(
      locationsOf([
        {
          targetUri: `${ROOT}b.ts`,
          targetRange: range(0, 0, 40),
          targetSelectionRange: range(0, 9, 12),
        },
      ]).inside,
    ).toEqual([{ path: "b.ts", range: range(0, 9, 12) }]);
    expect(
      locationsOf([
        { uri: `${ROOT}node_modules/zod/index.d.ts`, range: range(0, 0) },
        { uri: "file:///lib/lib.dom.d.ts", range: range(0, 0) },
      ]),
    ).toEqual({ inside: [], outside: ["node_modules/zod/index.d.ts", "file:///lib/lib.dom.d.ts"] });
  });
});

describe("editsByPath", () => {
  const edit = (line: number) => ({ range: range(line, 0, 3), newText: "fee" });

  it("gathers the edits of each file, from changes and from documentChanges", () => {
    expect(
      editsByPath({
        changes: { [`${ROOT}a.ts`]: [edit(0)], [`${ROOT}c.ts`]: [] },
        documentChanges: [
          { textDocument: { uri: `${ROOT}a.ts` }, edits: [edit(4)] },
          { textDocument: { uri: `${ROOT}b.ts` }, edits: [edit(1)] },
        ],
      }),
    ).toEqual(
      new Map([
        ["a.ts", [edit(0), edit(4)]],
        ["b.ts", [edit(1)]],
      ]),
    );
    expect(editsByPath(null)).toBeUndefined();
  });

  it("refuses a rename that would create a file, or write outside the repository", () => {
    expect(
      editsByPath({
        documentChanges: [
          { textDocument: { uri: `${ROOT}a.ts` }, edits: [edit(0)] },
          { kind: "rename" },
        ],
      }),
    ).toBeUndefined();
    expect(
      editsByPath({ changes: { [`${ROOT}node_modules/zod/index.d.ts`]: [edit(0)] } }),
    ).toBeUndefined();
    expect(editsByPath({ changes: { "file:///lib/lib.d.ts": [edit(0)] } })).toBeUndefined();
  });
});

describe("text and positions", () => {
  const text = "const a = 1;\nconst bb = a + a;\n";

  it("finds a position in the text, and holds to the end of its line or of the text", () => {
    expect(offsetIn(text, { line: 1, character: 6 })).toBe(19);
    expect(offsetIn(text, { line: 0, character: 99 })).toBe(12);
    expect(offsetIn(text, { line: 9, character: 0 })).toBe(text.length);
    expect(textAt(text, range(1, 6, 8))).toBe("bb");
  });

  // The form of a table renames a column by where its name is in the text (J3).
  it("gives the position of an offset, the way back of offsetIn", () => {
    expect(positionIn(text, 19)).toEqual({ line: 1, character: 6 });
    expect(positionIn(text, 0)).toEqual({ line: 0, character: 0 });
    expect(positionIn(text, 13)).toEqual({ line: 1, character: 0 });
    expect(offsetIn(text, positionIn(text, 25))).toBe(25);
  });

  it("makes every edit about the text as it was, whatever their order", () => {
    const edits = [
      { range: range(1, 11, 12), newText: "total" },
      { range: range(0, 6, 7), newText: "total" },
      { range: range(1, 15, 16), newText: "total" },
    ];
    expect(applyChanges(text, changesOf(text, edits))).toBe(
      "const total = 1;\nconst bb = total + total;\n",
    );
  });

  it("tells a name from what is none", () => {
    for (const name of ["total", "_id", "$el", "prixTTC", "été2", "Ωmega"]) {
      expect(isIdentifier(name)).toBe(true);
    }
    for (const name of ["", "2labels", "un nom", "a-b", "a.b"]) {
      expect(isIdentifier(name)).toBe(false);
    }
  });
});
