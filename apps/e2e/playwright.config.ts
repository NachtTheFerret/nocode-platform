import { defineConfig } from "@playwright/test";

import { apiDatabaseUrl } from "#fixtures/database";
import {
  ADMIN_ORIGIN,
  ADMIN_PORT,
  API_ORIGIN,
  API_PORT,
  WEB_ORIGIN,
  WEB_PORT,
} from "#fixtures/servers";
import { leftOut, PROJECTS } from "#tests/projects";

// Serves the built apps; run through the `e2e` task, which builds them first, in the projects of
// tests/projects.ts.
export default defineConfig({
  testDir: "tests",
  globalSetup: "./global-setup.ts",
  // Off the CI too: a stray test.only would skip the rest of the suite without a word.
  forbidOnly: true,
  // The machines of the CI are shared, and some tests measure time (motion.spec.ts): a frame that
  // comes late there fails one now and then. Run again, it is reported as flaky, not passed over.
  retries: process.env.CI ? 2 : 0,
  fullyParallel: true,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: WEB_ORIGIN,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  // Each leaves out the tests that are not for it (`where`, tests/projects.ts).
  projects: PROJECTS.map((project) => ({ ...project, grepInvert: leftOut(project.name) })),
  // Never one already running: the dev servers have other settings and other data.
  webServer: [
    {
      command: "node fixtures/fake-admin-api.ts",
      url: `${ADMIN_ORIGIN}/health`,
      env: { E2E_ADMIN_PORT: String(ADMIN_PORT) },
      reuseExistingServer: false,
    },
    {
      command: "node --env-file-if-exists=.env dist/main.js",
      cwd: "../api",
      url: `${API_ORIGIN}/health`,
      // Set here, they win over the .env: a port of its own, the database of the tests, a secret
      // of the tests, which seals the keys of the environments the global setup adds, and every
      // address allowed: the fake admin API is on this machine, which `public` refuses.
      env: {
        PORT: String(API_PORT),
        HOST: "127.0.0.1",
        DATABASE_URL: apiDatabaseUrl(),
        ENVIRONMENT_KEYS_SECRET: "e2e0".repeat(16),
        ENVIRONMENT_ADDRESSES: "any",
      },
      reuseExistingServer: false,
    },
    {
      // Its proxy sends /api to the API, like Caddy in production.
      command: `pnpm exec vite preview --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
      cwd: "../web",
      url: WEB_ORIGIN,
      env: { API_PROXY_TARGET: API_ORIGIN },
      reuseExistingServer: false,
    },
  ],
});
