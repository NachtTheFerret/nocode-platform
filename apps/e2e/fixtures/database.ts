import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

import { testDatabaseUrl } from "@repo/vitest-config/database";

/**
 * The database the API of the e2e writes in: that of the API's .env, with `_test`, as its own
 * tests do. The global setup empties it of projects, so it is never the developer's.
 */
export function apiDatabaseUrl() {
  let url: string | undefined;
  try {
    url = parseEnv(readFileSync(join(import.meta.dirname, "../../api/.env"), "utf8")).DATABASE_URL;
  } catch {
    // No .env: said below.
  }
  if (!url) {
    throw new Error("The e2e reads DATABASE_URL in apps/api/.env: run pnpm bootstrap first");
  }
  const tests = testDatabaseUrl(url);
  if (!decodeURIComponent(new URL(tests).pathname).endsWith("_test")) {
    throw new Error("The e2e only writes in a database whose name ends with _test");
  }
  return tests;
}
