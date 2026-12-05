import type { RuntimeEnv } from "@repo/env";
import { describe, expect, it, vi } from "vitest";

import { apiEnv } from "#src/env";

const SECRET = "ab".repeat(32);
/** What the API needs besides what is tested. */
const needed = {
  DATABASE_URL: "postgres://app_rw:app_rw@localhost:5432/app",
  VALKEY_URL: "redis://localhost:6379/0",
};

/**
 * The variables apiEnv refuses, each with its message: t3-env throws one error for them all, and
 * prints which ones and why before.
 */
function refused(runtimeEnv: RuntimeEnv) {
  const printed = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(() => apiEnv(runtimeEnv)).toThrow("Invalid environment variables");
    const [, issues] = printed.mock.calls[0] as [string, { path: string[]; message: string }[]];
    return Object.fromEntries(issues.map(({ path, message }) => [path.join("."), message]));
  } finally {
    printed.mockRestore();
  }
}

describe("the environment of the API", () => {
  it("listens on this machine only, unless told otherwise", () => {
    expect(apiEnv(needed).HOST).toBe("127.0.0.1");
    expect(apiEnv({ ...needed, HOST: "0.0.0.0" }).HOST).toBe("0.0.0.0");
  });

  it("reads the names it answers under as a list, whatever way they are written", () => {
    expect(apiEnv(needed).ALLOWED_HOSTS).toEqual([]);
    expect(
      apiEnv({
        ...needed,
        ALLOWED_HOSTS: " Console.Example.com, https://www.example.com:443/ .example.org.",
      }).ALLOWED_HOSTS,
    ).toEqual(["console.example.com", "www.example.com", ".example.org"]);
  });

  it("connects to any address of an environment by default, to public ones only when told", () => {
    expect(apiEnv(needed).ENVIRONMENT_ADDRESSES).toBe("any");
    expect(apiEnv({ ...needed, ENVIRONMENT_ADDRESSES: "public" }).ENVIRONMENT_ADDRESSES).toBe(
      "public",
    );
    expect(refused({ ...needed, ENVIRONMENT_ADDRESSES: "private" })).toEqual({
      ENVIRONMENT_ADDRESSES: expect.any(String),
    });
  });

  it("needs the secret of the keys in production, where a missing one would answer 500", () => {
    const executor = { EXECUTOR_SECRET: SECRET };
    expect(refused({ ...needed, ...executor, NODE_ENV: "production" })).toEqual({
      ENVIRONMENT_KEYS_SECRET:
        "Required in production: openssl rand -hex 32, kept apart from the database",
    });
    expect(
      apiEnv({ ...needed, ...executor, NODE_ENV: "production", ENVIRONMENT_KEYS_SECRET: SECRET })
        .ENVIRONMENT_KEYS_SECRET,
    ).toBe(SECRET);
    expect(apiEnv(needed).ENVIRONMENT_KEYS_SECRET).toBeUndefined();
  });

  it("needs the secret of the executor in production, where the repositories would answer 503", () => {
    const keys = { ENVIRONMENT_KEYS_SECRET: SECRET };
    expect(refused({ ...needed, ...keys, NODE_ENV: "production" })).toEqual({
      EXECUTOR_SECRET:
        "Required in production: the secret shared with the executor (pnpm bootstrap)",
    });
    expect(
      apiEnv({ ...needed, ...keys, NODE_ENV: "production", EXECUTOR_SECRET: SECRET })
        .EXECUTOR_SECRET,
    ).toBe(SECRET);
    expect(refused({ ...needed, EXECUTOR_SECRET: "short" })).toEqual({
      EXECUTOR_SECRET: "32 bytes in hex: run pnpm bootstrap",
    });
    expect(apiEnv(needed).EXECUTOR_URL).toBe("http://127.0.0.1:3200");
  });
});
