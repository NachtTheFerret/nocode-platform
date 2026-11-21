import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { completeSecrets, loadSecrets, SecretsError } from "#src/secrets";

const fake = (bytes: number) => "a".repeat(bytes * 2);

describe("completeSecrets", () => {
  it("makes every secret of a new installation, each its size in hex", () => {
    const { secrets, made } = completeSecrets({});
    expect(made).toBe(true);
    expect(secrets.appRwPassword).toMatch(/^[0-9a-f]{48}$/);
    expect(secrets.valkeyPassword).toMatch(/^[0-9a-f]{48}$/);
    expect(secrets.environmentKeysSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(secrets.executorSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(secrets.executorDatabasePassword).toMatch(/^[0-9a-f]{48}$/);
    expect(secrets.executorValkeyPassword).toMatch(/^[0-9a-f]{48}$/);
    // Each one its own.
    expect(new Set(Object.values(secrets)).size).toBe(6);
  });

  it("keeps the secrets it has, and makes only those it lacks", () => {
    const saved = { appRwPassword: "1".repeat(48), environmentKeysSecret: "2".repeat(64) };
    const { secrets, made } = completeSecrets(saved, fake);
    expect(made).toBe(true);
    expect(secrets).toEqual({
      appRwPassword: "1".repeat(48),
      valkeyPassword: "a".repeat(48),
      environmentKeysSecret: "2".repeat(64),
      executorSecret: "a".repeat(64),
      executorDatabasePassword: "a".repeat(48),
      executorValkeyPassword: "a".repeat(48),
    });
    expect(completeSecrets(secrets, fake)).toEqual({ secrets, made: false });
  });

  it("refuses a value it would have to make again, which could lose every sealed key", () => {
    const saved = completeSecrets({}, fake).secrets;
    expect(() => completeSecrets({ ...saved, environmentKeysSecret: "short" })).toThrow(
      SecretsError,
    );
    expect(() => completeSecrets({ ...saved, executorSecret: 42 })).toThrow(SecretsError);
    expect(() => completeSecrets({ ...saved, appRwPassword: "Z".repeat(48) })).toThrow(
      SecretsError,
    );
    expect(() => completeSecrets([])).toThrow(SecretsError);
    expect(() => completeSecrets(null)).toThrow(SecretsError);
  });
});

describe("loadSecrets", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "supervisor-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("writes the secrets the first time, then reads the same ones", async () => {
    const path = join(dir, "secrets.json");
    const first = await loadSecrets(path);
    expect(first.made).toBe(true);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual(first.secrets);
    expect(await loadSecrets(path)).toEqual({ secrets: first.secrets, made: false });
  });

  // The file of an older image: the copy its owner keeps apart lacks the secret made now.
  it("says so when it adds a secret to an existing file, which keeps the others", async () => {
    const path = join(dir, "secrets.json");
    const { secrets } = await loadSecrets(path, fake);
    const { executorValkeyPassword: _lacking, ...older } = secrets;
    await writeFile(path, JSON.stringify({ ...older, appRwPassword: "1".repeat(48) }));
    const completed = await loadSecrets(path, fake);
    expect(completed).toEqual({
      secrets: { ...secrets, appRwPassword: "1".repeat(48) },
      made: true,
    });
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual(completed.secrets);
    expect((await loadSecrets(path, fake)).made).toBe(false);
  });

  it.skipIf(process.platform === "win32")("leaves the file to its owner alone", async () => {
    const path = join(dir, "secrets.json");
    await loadSecrets(path);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    // A file opened up by hand is closed again.
    const { chmod } = await import("node:fs/promises");
    await chmod(path, 0o644);
    await loadSecrets(path);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it("stops on a file that is not JSON, rather than make new secrets", async () => {
    const path = join(dir, "secrets.json");
    await writeFile(path, "{ not json");
    await expect(loadSecrets(path)).rejects.toThrow(SecretsError);
    expect(await readFile(path, "utf8")).toBe("{ not json");
  });
});
