import { describe, expect, it } from "vitest";

import { branchNameSchema } from "./index";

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
