import { describe, expect, it } from "vitest";

import { apiEnv } from "./env";

// ADMIN_API_KEY takes what the platform takes (adminKeySchema of the platform): 32 to 512 visible
// ASCII characters, no space. A key the platform refuses would never link Local; a line break
// would make every request fail, with the key in the error that says so.

const BASE = {
  NODE_ENV: "test",
  DATABASE_URL: "postgres://app:app@localhost:5432/app",
  VALKEY_URL: "redis://localhost:6379",
};

const keyOf = (key: string | undefined) => apiEnv({ ...BASE, ADMIN_API_KEY: key }).ADMIN_API_KEY;

describe("ADMIN_API_KEY", () => {
  it("takes 32 to 512 visible ASCII characters", () => {
    expect(keyOf("a".repeat(32))).toBe("a".repeat(32));
    expect(keyOf("!~".repeat(256))).toBe("!~".repeat(256));
    // Unset or empty: the admin API is closed.
    expect(keyOf(undefined)).toBeUndefined();
    expect(keyOf("")).toBeUndefined();
  });

  it.each([
    ["shorter than 32", "a".repeat(31)],
    ["longer than 512", "a".repeat(513)],
    ["with a space", `${"a".repeat(16)} ${"a".repeat(16)}`],
    ["with a line break", `${"a".repeat(32)}\n`],
    ["with an accent", "é".repeat(32)],
  ])("refuses a key %s", (_, key) => {
    expect(() => keyOf(key)).toThrow("Invalid environment variables");
  });
});
