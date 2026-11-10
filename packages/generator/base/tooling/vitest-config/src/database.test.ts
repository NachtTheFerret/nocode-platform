import { describe, expect, it } from "vitest";

import { testDatabaseUrl } from "./database";

describe("testDatabaseUrl", () => {
  it("points at the database of the tests, with the same role and password", () => {
    expect(testDatabaseUrl("postgres://app_rw:secret@localhost:5432/app")).toBe(
      "postgres://app_rw:secret@localhost:5432/app_test",
    );
  });

  it("leaves a URL that already names it", () => {
    const url = "postgres://app_rw:secret@localhost:5432/app_test";
    expect(testDatabaseUrl(url)).toBe(url);
  });
});
