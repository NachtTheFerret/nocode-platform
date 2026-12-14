import { type Db, deploymentsTable, environmentsTable } from "@repo/db";
import { and, eq, isNotNull, isNull } from "drizzle-orm";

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
 *
 * Before the single key, each API had its own, sealed for its deployment and its address: SQL
 * cannot seal again, so the first use of the environment does. It keeps the newest of those keys
 * that still open (the owner's choice, 14 December 2026), for the addresses whose own key opens:
 * those the platform wrote. An address none vouches for needs the key again.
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
  if (!row) return null;
  if (row.adminKey) {
    return {
      key: vault.open(row.adminKey, environmentBinding(environmentId, row.keyUrls)),
      urls: row.keyUrls,
      setAt: row.keySetAt ?? new Date(0),
    };
  }
  const kept = await db
    .select({
      id: deploymentsTable.id,
      url: deploymentsTable.url,
      adminKey: deploymentsTable.adminKey,
      keySetAt: deploymentsTable.keySetAt,
    })
    .from(deploymentsTable)
    .where(
      and(eq(deploymentsTable.environmentId, environmentId), isNotNull(deploymentsTable.adminKey)),
    );
  const opened: { key: string; url: string; setAt: Date }[] = [];
  for (const deployment of kept) {
    try {
      opened.push({
        key: vault.open(deployment.adminKey!, { deploymentId: deployment.id, url: deployment.url }),
        url: deployment.url,
        setAt: deployment.keySetAt ?? new Date(0),
      });
    } catch {
      // Changed outside the platform, or sealed in a form it no longer opens: it vouches for nothing.
    }
  }
  const newest = opened.toSorted((one, other) => other.setAt.getTime() - one.setAt.getTime())[0];
  if (!newest) return null;
  const urls = urlsOf(opened.map((item) => item.url));
  const [written] = await db
    .update(environmentsTable)
    .set({
      adminKey: vault.seal(newest.key, environmentBinding(environmentId, urls)),
      keySetAt: newest.setAt,
      keyUrls: urls,
    })
    .where(and(eq(environmentsTable.id, environmentId), isNull(environmentsTable.adminKey)))
    .returning({ id: environmentsTable.id });
  // Another request moved it first: its key is the one kept.
  if (!written) return environmentKey(db, vault, environmentId);
  return { key: newest.key, urls, setAt: newest.setAt };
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
