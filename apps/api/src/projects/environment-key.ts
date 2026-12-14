import { type Db, environmentsTable } from "@repo/db";
import { eq } from "drizzle-orm";

import type { Binding, KeyVault } from "#src/projects/key-vault";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The key of an environment, opened, with the addresses it may go to and when it was given. */
export interface EnvironmentKey {
  key: string;
  urls: string[];
  setAt: Date;
}

/** Addresses once each, in one order: what a key is sealed for does not depend on their order. */
export function urlsOf(urls: Iterable<string>) {
  return [...new Set(urls)].toSorted();
}

/**
 * What the key of an environment is sealed for (ADR 0022): the environment, and the addresses it
 * may go to. `environment/` before the id: a key copied from a deployment, whose id is a bare
 * uuid, does not open here. Addresses hold no space: joined by one, they cannot run into each
 * other.
 */
export function environmentBinding(environmentId: string, urls: readonly string[]): Binding {
  return { deploymentId: `environment/${environmentId}`, url: urlsOf(urls).join(" ") };
}

/**
 * The key the APIs of an environment share, opened; null when it has none. A key that does not
 * open (the row changed outside the platform, another ENVIRONMENT_KEYS_SECRET) throws: it is never
 * sent.
 */
export async function environmentKey(
  db: Db | Tx,
  vault: KeyVault,
  environmentId: string,
): Promise<EnvironmentKey | null> {
  const [row] = await db
    .select({
      adminKey: environmentsTable.adminKey,
      keySetAt: environmentsTable.keySetAt,
      keyUrls: environmentsTable.keyUrls,
    })
    .from(environmentsTable)
    .where(eq(environmentsTable.id, environmentId));
  if (!row?.adminKey) return null;
  return {
    key: vault.open(row.adminKey, environmentBinding(environmentId, row.keyUrls)),
    urls: row.keyUrls,
    setAt: row.keySetAt ?? new Date(0),
  };
}

/** Seals `key` for the environment and `urls`: what saving its key, or its addresses, writes. */
export function sealedKey(
  vault: KeyVault,
  environmentId: string,
  key: string,
  urls: Iterable<string>,
  setAt: Date,
) {
  const list = urlsOf(urls);
  return {
    adminKey: vault.seal(key, environmentBinding(environmentId, list)),
    keySetAt: setAt,
    keyUrls: list,
  };
}
