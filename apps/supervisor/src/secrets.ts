import { randomBytes } from "node:crypto";
import { chmod, readFile, rename, writeFile } from "node:fs/promises";

/**
 * The secrets of an installation, made at its first start (ADR 0021): the passwords of the API
 * in Postgres and in Valkey, which every start sets again, and the two secrets of the API.
 */
export type Secrets = {
  appRwPassword: string;
  valkeyPassword: string;
  /** Seals the admin keys of the environments: lost, no key opens any more. */
  environmentKeysSecret: string;
  executorSecret: string;
  /** The executor's own, to make the database and the Valkey user of each project's Dev. */
  executorDatabasePassword: string;
  executorValkeyPassword: string;
};

/** The size of each secret, in bytes; it is kept in hex. */
const SIZES: Record<keyof Secrets, number> = {
  appRwPassword: 24,
  valkeyPassword: 24,
  environmentKeysSecret: 32,
  executorSecret: 32,
  executorDatabasePassword: 24,
  executorValkeyPassword: 24,
};

export class SecretsError extends Error {}

function hex(bytes: number) {
  return randomBytes(bytes).toString("hex");
}

/**
 * The secrets of a file, with the ones it lacks made: those of an installation older than this
 * image. A value that is not what it should be stops the start, as making it again could lose
 * every sealed key.
 */
export function completeSecrets(saved: unknown, random: (bytes: number) => string = hex) {
  if (typeof saved !== "object" || saved === null || Array.isArray(saved)) {
    throw new SecretsError("The secrets file must hold a JSON object");
  }
  const values = saved as Record<string, unknown>;
  const secrets: Partial<Secrets> = {};
  let made = false;
  for (const [name, bytes] of Object.entries(SIZES) as [keyof Secrets, number][]) {
    const value = values[name];
    if (value === undefined) {
      secrets[name] = random(bytes);
      made = true;
    } else if (typeof value === "string" && new RegExp(`^[0-9a-f]{${bytes * 2}}$`).test(value)) {
      secrets[name] = value;
    } else {
      throw new SecretsError(`${name} in the secrets file must be ${bytes} bytes in hex`);
    }
  }
  return { secrets: secrets as Secrets, made };
}

/**
 * The secrets of the installation, from `path`, made and written there the first time: a file
 * that root alone reads and writes. `made` when the file was written: the first time, or with a
 * secret it lacked.
 */
export async function loadSecrets(path: string, random?: (bytes: number) => string) {
  let saved: unknown = {};
  try {
    saved = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new SecretsError(`The secrets file cannot be read: ${(error as Error).message}`);
    }
  }
  const { secrets, made } = completeSecrets(saved, random);
  if (made) {
    // Written aside, then put in place: a stop halfway leaves the old file whole.
    const next = `${path}.next`;
    await writeFile(next, `${JSON.stringify(secrets, null, 2)}\n`, { mode: 0o600 });
    await chmod(next, 0o600);
    await rename(next, path);
  }
  await chmod(path, 0o600);
  return { secrets, made };
}
