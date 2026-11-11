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
    expect(() => apiEnv({ ...needed, NODE_ENV: "production" })).toThrow();
    expect(
      apiEnv({ ...needed, NODE_ENV: "production", ENVIRONMENT_KEYS_SECRET: SECRET })
        .ENVIRONMENT_KEYS_SECRET,
    ).toBe(SECRET);
    expect(apiEnv(needed).ENVIRONMENT_KEYS_SECRET).toBeUndefined();
  });
});
