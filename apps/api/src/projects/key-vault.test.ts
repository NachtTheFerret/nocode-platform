import { createCipheriv, randomBytes } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { apiEnv } from "#src/env";
import { KeyVault } from "#src/projects/key-vault";

const vault = (secret?: string) =>
  new KeyVault(apiEnv({ ...process.env, ENVIRONMENT_KEYS_SECRET: secret ?? "" }));

const SECRET = "ab".repeat(32);
const KEY = "a-key-of-the-admin-api-for-the-tests-only";
const LOCAL = {
  deploymentId: "0198f0b2-7f1c-7a3e-9b2d-4c5e6f708192",
  url: "http://localhost:3000",
};

describe("the key vault", () => {
  it("opens what it sealed, and seals one key differently each time", () => {
    const first = vault(SECRET).seal(KEY, LOCAL);
    const second = vault(SECRET).seal(KEY, LOCAL);

    expect(vault(SECRET).open(first, LOCAL)).toBe(KEY);
    expect(first).not.toBe(second);
    expect(first).not.toContain(KEY);
  });

  it("refuses a sealed key that was changed, or sealed with another secret", () => {
    const sealed = vault(SECRET).seal(KEY, LOCAL);
    const [version, nonce, tag, data] = sealed.split(".");
    const changed = [version, nonce, tag, `${data!.slice(0, -2)}AA`].join(".");

    const refused = `The key of deployment ${LOCAL.deploymentId} does not open for ${LOCAL.url}:`;
    expect(() => vault(SECRET).open(changed, LOCAL)).toThrow(refused);
    expect(() => vault("cd".repeat(32)).open(sealed, LOCAL)).toThrow(refused);
    expect(() => vault(SECRET).open("not.sealed", LOCAL)).toThrow("give it again");
  });

  it("opens a key for the deployment and the address it was sealed for only", () => {
    const sealed = vault(SECRET).seal(KEY, LOCAL);

    expect(() => vault(SECRET).open(sealed, { ...LOCAL, url: "https://attacker.example" })).toThrow(
      `The key of deployment ${LOCAL.deploymentId} does not open for https://attacker.example:`,
    );
    expect(() =>
      vault(SECRET).open(sealed, {
        ...LOCAL,
        deploymentId: "0198f0b2-0000-7000-8000-000000000000",
      }),
    ).toThrow(
      `The key of deployment 0198f0b2-0000-7000-8000-000000000000 does not open for ${LOCAL.url}:`,
    );
  });

  it("refuses a key sealed before keys were bound, which is given again", () => {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", Buffer.from(SECRET, "hex"), nonce);
    const data = Buffer.concat([cipher.update(KEY, "utf8"), cipher.final()]);
    const sealed = [
      "v1",
      ...[nonce, cipher.getAuthTag(), data].map((part) => part.toString("base64")),
    ].join(".");

    expect(() => vault(SECRET).open(sealed, LOCAL)).toThrow("give it again");
  });

  it("says how to get a secret when it has none", () => {
    expect(() => vault().seal(KEY, LOCAL)).toThrow("run pnpm bootstrap");
  });

  it("refuses a secret that is not 32 bytes in hex", () => {
    // t3-env throws one error for every variable it refuses, and prints which ones and why before.
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(() => vault("too-short")).toThrow("Invalid environment variables");
      expect(printed).toHaveBeenCalledWith(expect.any(String), [
        expect.objectContaining({
          path: ["ENVIRONMENT_KEYS_SECRET"],
          message: "32 bytes in hex: run pnpm bootstrap",
        }),
      ]);
    } finally {
      printed.mockRestore();
    }
  });
});
