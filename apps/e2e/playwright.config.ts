import { defineConfig, devices } from "@playwright/test";

import { apiDatabaseUrl } from "#fixtures/database";
import {
  ADMIN_ORIGIN,
  ADMIN_PORT,
  API_ORIGIN,
  API_PORT,
  WEB_ORIGIN,
  WEB_PORT,
} from "#fixtures/servers";

const chrome = devices["Desktop Chrome"];

// Serves the built apps; run through the `e2e` task, which builds them first. Chromium at four
// widths; WebKit (Safari, every browser of an iPad) and Firefox where their engines differ: the
// layouts of touch, the keyboard, the checks of a desktop (README).
export default defineConfig({
  testDir: "tests",
  globalSetup: "./global-setup.ts",
  // No CI runs here: a stray test.only would skip the rest of the suite without a word.
  forbidOnly: true,
  fullyParallel: true,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: WEB_ORIGIN,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "phone",
      testIgnore: "**/smoke.spec.ts",
      use: {
        ...chrome,
        userAgent: devices["Pixel 7"].userAgent,
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: "tablet-portrait",
      testIgnore: "**/smoke.spec.ts",
      use: { ...chrome, viewport: { width: 768, height: 1024 }, hasTouch: true },
    },
    {
      name: "tablet-landscape",
      testIgnore: "**/smoke.spec.ts",
      use: { ...chrome, viewport: { width: 1024, height: 768 }, hasTouch: true },
    },
    { name: "desktop", use: { ...chrome, viewport: { width: 1440, height: 900 } } },
    {
      // An iPad as Playwright measured it: WebKit, touch, its own viewport (834 × 1194), the
      // tablet layout of the console (a drawer, the runs as a table, the pane over them). The
      // specs of what the console draws and of touch; motion.spec measures with Chromium alone.
      name: "ipad",
      testMatch: ["**/layout.spec.ts", "**/mobile.spec.ts", "**/a11y.spec.ts"],
      use: { ...devices["iPad Pro 11"] },
    },
    {
      // Firefox at the width of the desktop: the keyboard, and the checks of a desktop.
      name: "desktop-firefox",
      testMatch: ["**/keyboard.spec.ts", "**/layout.spec.ts", "**/a11y.spec.ts"],
      use: { ...devices["Desktop Firefox"], viewport: { width: 1440, height: 900 } },
    },
  ],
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
