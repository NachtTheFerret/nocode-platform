import { Agent } from "node:http";
import { Agent as HttpsAgent } from "node:https";

import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { msw } from "msw/vite";
import { configDefaults, defineConfig } from "vitest/config";

// Same paths as behind Caddy in production. /api goes to the API of dev, or to the one
// API_PROXY_TARGET names (the e2e starts its own). An IP: the API listens on 127.0.0.1, which
// `localhost` may not resolve to. An agent that keeps its connections: without one, the proxy
// asks the API to close each connection, and closes the browser's after each response. Of the
// protocol of the target: Node refuses an http agent for an https request (ERR_INVALID_PROTOCOL).
// An https target gets its own name as Host (`changeOrigin`), not the console's (localhost:5173):
// Node takes the TLS name from the Host (sent as SNI, checked against the certificate), and an API
// behind a proxy of its own is found by it.
const target = process.env.API_PROXY_TARGET || "http://127.0.0.1:3000";
const https = new URL(target).protocol === "https:";
const proxy = {
  "/api": {
    target,
    rewrite: (path: string) => path.replace(/^\/api/, ""),
    agent: https ? new HttpsAgent({ keepAlive: true }) : new Agent({ keepAlive: true }),
    changeOrigin: https,
    // The language server of the editor: a WebSocket of the API.
    ws: true,
  },
};

/**
 * The tests that emulate a touch screen. On Linux, a headless Chromium that stops emulating one has
 * no mouse left: in the same page, `:hover` would do nothing in the files that come next.
 */
const EMULATE_TOUCH = ["src/shell.test.tsx"];

export default defineConfig({
  plugins: [
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    react(),
    tailwindcss(),
    // The service worker of MSW, for the tests: served, never built.
    { ...msw({ mode: "worker-only" }), apply: "serve" },
  ],
  resolve: {
    // Mirrors the `#src/*` imports of package.json: Vite only tries the first
    // target of the .ts/.tsx array that TypeScript needs.
    alias: [{ find: /^#src\//, replacement: "/src/" }],
  },
  optimizeDeps: {
    // Routes are split into lazy chunks: without a scan of every source file, Vite
    // finds their dependencies late, re-optimizes and reloads the page (and a running
    // browser test, which then holds two copies of React).
    entries: ["index.html", "src/**/*.{ts,tsx}"],
  },
  // The licences of the bundled libraries ask to go with their code: served as /licenses.md.
  build: { license: { fileName: "licenses.md" } },
  server: { proxy },
  preview: { proxy },
  test: {
    // Off the CI too: a stray `.only` would skip the rest of its file without a word.
    allowOnly: false,
    setupFiles: ["./src/test-setup.ts"],
    // How long `expect.poll` and `expect.element` look: a second by default, which a page takes to
    // show on a busy machine, or on the CI. A test that passes is no slower for it.
    expect: { poll: { timeout: 5000 } },
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [
        { browser: "chromium", exclude: [...configDefaults.exclude, ...EMULATE_TOUCH] },
        // Their own browser: files share its pages, one after the other.
        { browser: "chromium", name: "chromium-touch", include: EMULATE_TOUCH },
      ],
      // A laptop, not the default 414 px: the phone layout is tested where a test asks for it.
      viewport: { width: 1280, height: 800 },
    },
  },
});
