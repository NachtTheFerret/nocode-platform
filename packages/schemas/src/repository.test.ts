import { describe, expect, it } from "vitest";

import { branchNameSchema, commitConventionSchema, commitTitleProblem } from "./index";

describe("branchNameSchema", () => {
  it("takes the branch names of a project", () => {
    for (const name of ["main", "dev", "feature/orders-v2", "release_1.2", "a/b/c", "a./b"]) {
      expect(branchNameSchema.parse(name), name).toBe(name);
    }
  });

  it("refuses what git or the executor would refuse", () => {
    for (const name of [
      "",
      "-f",
      "a..b",
      "a.lock",
      "a.lock/b",
      "release.",
      ".a",
      "a/.b",
      "a/-b",
      "a//b",
      "a/",
      "a b",
      "a~1",
      "a^",
      "a:b",
      "@{1}",
      "x".repeat(201),
    ]) {
      expect(branchNameSchema.safeParse(name).success, name).toBe(false);
    }
  });

  it("says why in French", () => {
    const result = branchNameSchema.safeParse("a.lock/b");
    expect(result.error?.issues[0]?.message).toMatch(/« \.lock »/);
  });
});

describe("the convention of the titles of commits (ADR 0020)", () => {
  const conventional = { kind: "conventional" } as const;

  it("takes a Conventional Commits title, its scope and its ! optional, its body free", () => {
    for (const message of [
      "feat: prévenir le client",
      "fix(commandes): un total faux",
      "refactor(api)!: renomme les routes\n\nBREAKING CHANGE: /orders devient /commandes",
      "  docs: le README  ",
    ]) {
      expect(commitTitleProblem(message, conventional), message).toBeUndefined();
    }
  });

  it("refuses a title that is not one, in a sentence that shows one", () => {
    for (const message of ["Met à jour le README", "Feat: x", "feat:x", "feat(): x", "feat x"]) {
      expect(commitTitleProblem(message, conventional), message).toContain("Conventional Commits");
    }
  });

  it("holds the title to the regular expression of the project, its first line only", () => {
    const pattern = { kind: "pattern", pattern: "^\\[[A-Z]+-\\d+\\] " } as const;
    expect(commitTitleProblem("[SHOP-12] Met à jour\nfeat: x", pattern)).toBeUndefined();
    expect(commitTitleProblem("feat: x\n[SHOP-12] Met à jour", pattern)).toContain(pattern.pattern);
    expect(commitTitleProblem("n'importe quoi", { kind: "none" })).toBeUndefined();
  });

  it("refuses a regular expression that does not read, and keeps the spaces of one that does", () => {
    expect(commitConventionSchema.safeParse({ kind: "pattern", pattern: "(" }).success).toBe(false);
    expect(commitConventionSchema.safeParse({ kind: "pattern", pattern: "" }).success).toBe(false);
    expect(commitConventionSchema.parse({ kind: "pattern", pattern: "^x " })).toEqual({
      kind: "pattern",
      pattern: "^x ",
    });
  });
});
