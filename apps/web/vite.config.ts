import { Agent } from "node:http";

import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { msw } from "msw/vite";
import { defineConfig } from "vitest/config";

// Same paths as behind Caddy in production. /api goes to the API of dev, or to the one
// API_PROXY_TARGET names (the e2e starts its own). An IP: the API listens on 127.0.0.1, which
// `localhost` may not resolve to. An agent that keeps its connections: without one, the proxy
// asks the API to close each connection, and closes the browser's after each response.
const proxy = {
  "/api": {
    target: process.env.API_PROXY_TARGET || "http://127.0.0.1:3000",
    rewrite: (path: string) => path.replace(/^\/api/, ""),
    agent: new Agent({ keepAlive: true }),
  },
};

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
  server: { proxy },
  preview: { proxy },
  test: {
    // No CI runs here: a stray `.only` would skip the rest of its file without a word.
    allowOnly: false,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
      // A laptop, not the default 414 px: the phone layout is tested where a test asks for it.
      viewport: { width: 1280, height: 800 },
    },
  },
});
