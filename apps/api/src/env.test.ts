import { describe, expect, it } from "vitest";

import { apiEnv } from "#src/env";

const SECRET = "ab".repeat(32);
/** What the API needs besides what is tested. */
const needed = {
  DATABASE_URL: "postgres://app_rw:app_rw@localhost:5432/app",
  VALKEY_URL: "redis://localhost:6379/0",
};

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
    expect(() => apiEnv({ ...needed, ENVIRONMENT_ADDRESSES: "private" })).toThrow();
  });

  it("needs the secret of the keys in production, where a missing one would answer 500", () => {
    const executor = { EXECUTOR_SECRET: SECRET };
    expect(() => apiEnv({ ...needed, ...executor, NODE_ENV: "production" })).toThrow();
    expect(
      apiEnv({ ...needed, ...executor, NODE_ENV: "production", ENVIRONMENT_KEYS_SECRET: SECRET })
        .ENVIRONMENT_KEYS_SECRET,
    ).toBe(SECRET);
    expect(apiEnv(needed).ENVIRONMENT_KEYS_SECRET).toBeUndefined();
  });

  it("needs the secret of the executor in production, where the repositories would answer 503", () => {
    const keys = { ENVIRONMENT_KEYS_SECRET: SECRET };
    expect(() => apiEnv({ ...needed, ...keys, NODE_ENV: "production" })).toThrow();
    expect(
      apiEnv({ ...needed, ...keys, NODE_ENV: "production", EXECUTOR_SECRET: SECRET })
        .EXECUTOR_SECRET,
    ).toBe(SECRET);
    expect(() => apiEnv({ ...needed, EXECUTOR_SECRET: "short" })).toThrow();
    expect(apiEnv(needed).EXECUTOR_URL).toBe("http://127.0.0.1:3200");
  });
});
