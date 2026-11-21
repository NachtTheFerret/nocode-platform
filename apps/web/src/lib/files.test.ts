import { describe, expect, it } from "vitest";

import { languageOf, readOnlyReason } from "#src/lib/files";

describe("the files of a repository", () => {
  it("read in the language of their extension, plain text for the others", () => {
    expect(languageOf("apps/api/src/main.ts")).toBe("typescript");
    expect(languageOf("apps/web/src/App.TSX")).toBe("tsx");
    expect(languageOf("package.json")).toBe("json");
    expect(languageOf("README.md")).toBe("text");
    expect(languageOf(".gitignore")).toBe("text");
  });

  it("open read only when a tool writes them, and only then", () => {
    expect(readOnlyReason("pnpm-lock.yaml")).toBe("ce fichier est écrit par pnpm");
    expect(readOnlyReason("apps/web/pnpm-lock.yaml")).toBe("ce fichier est écrit par pnpm");
    expect(readOnlyReason("package.json")).toBeUndefined();
    expect(readOnlyReason("package.json", "symlink")).toBe("c'est un lien symbolique");
  });

  it("take a name that an object has of itself for a name like any other", () => {
    expect(readOnlyReason("constructor")).toBeUndefined();
    expect(readOnlyReason("src/__proto__")).toBeUndefined();
    expect(readOnlyReason("toString")).toBeUndefined();
    expect(languageOf("a.constructor")).toBe("text");
    expect(languageOf("a.__proto__")).toBe("text");
    expect(languageOf("a.hasOwnProperty")).toBe("text");
  });
});
