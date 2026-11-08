import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

import { defineConfig, devices } from "@playwright/test";
import { testDatabaseUrl } from "@repo/vitest-config/database";

/** The API writes in the database of the tests, as its own tests do: that of its .env, _test. */
function testDatabase(): Record<string, string> {
  try {
    const { DATABASE_URL } = parseEnv(
      readFileSync(join(import.meta.dirname, "../api/.env"), "utf8"),
    );
    return DATABASE_URL ? { DATABASE_URL: testDatabaseUrl(DATABASE_URL) } : {};
  } catch {
    // No .env: the API says what it misses.
    return {};
  }
}

// Serves the built apps; run through the `e2e` task, which builds them first.
export default defineConfig({
  testDir: "tests",
  forbidOnly: !!process.env.CI,
  use: { baseURL: "http://localhost:4173" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "node --env-file-if-exists=.env dist/main.js",
      cwd: "../api",
      url: "http://localhost:3000/health",
      env: {
        ...testDatabase(),
        // feature:auth
        // The site of the tests: Better Auth names it in its links and refuses other origins.
        BETTER_AUTH_URL: "http://localhost:4173/api/auth",
        // end feature:auth
      },
      // The built API, never one running in dev, whose settings differ; the same for the SPA.
      reuseExistingServer: false,
    },
    {
      // Proxies /api to the API, like Caddy in production.
      command: "pnpm exec vite preview --port 4173 --strictPort",
      cwd: "../web",
      url: "http://localhost:4173",
      reuseExistingServer: false,
    },
  ],
});
