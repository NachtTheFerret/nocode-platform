import { testDatabaseUrl } from "@repo/vitest-config/database";
import { defineConfig } from "drizzle-kit";

import config from "./drizzle.config";
import { dbEnv } from "./src/env";

/** The database of the tests, for `db:migrate:test`: migrated as the other one. */
export default defineConfig({
  ...config,
  dbCredentials: { url: testDatabaseUrl(dbEnv().DATABASE_URL) },
});
