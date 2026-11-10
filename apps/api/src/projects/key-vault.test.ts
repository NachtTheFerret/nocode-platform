import { describe, expect, it } from "vitest";

import { apiEnv } from "#src/env";
import { KeyVault } from "#src/projects/key-vault";

const vault = (secret?: string) =>
  new KeyVault(apiEnv({ ...process.env, ENVIRONMENT_KEYS_SECRET: secret ?? "" }));

const SECRET = "ab".repeat(32);
const KEY = "a-key-of-the-admin-api-for-the-tests-only";

describe("the key vault", () => {
  it("opens what it sealed, and seals one key differently each time", () => {
    const first = vault(SECRET).seal(KEY);
    const second = vault(SECRET).seal(KEY);

    expect(vault(SECRET).open(first)).toBe(KEY);
    expect(first).not.toBe(second);
    expect(first).not.toContain(KEY);
  });

  it("refuses a sealed key that was changed, or sealed with another secret", () => {
    const sealed = vault(SECRET).seal(KEY);
    const [version, nonce, tag, data] = sealed.split(".");
    const changed = [version, nonce, tag, `${data!.slice(0, -2)}AA`].join(".");

    expect(() => vault(SECRET).open(changed)).toThrow();
    expect(() => vault("cd".repeat(32)).open(sealed)).toThrow();
    expect(() => vault(SECRET).open("not.sealed")).toThrow("Not a key this platform sealed");
  });

  it("says how to get a secret when it has none", () => {
    expect(() => vault().seal(KEY)).toThrow("run pnpm bootstrap");
  });

  it("refuses a secret that is not 32 bytes in hex", () => {
    expect(() => vault("too-short")).toThrow();
  });
});
