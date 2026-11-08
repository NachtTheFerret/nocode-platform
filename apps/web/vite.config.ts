import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { msw } from "msw/vite";
import { defineConfig } from "vitest/config";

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
  server: {
    // Same paths as behind Caddy in production; `vite preview` uses them too.
    proxy: {
      // feature:auth
      // Ahead of /api, as the first match wins. Better Auth names /api/auth in its links and
      // OAuth callbacks: the path goes on as it is.
      "/api/auth": { target: "http://localhost:3000" },
      // end feature:auth
      "/api": { target: "http://localhost:3000", rewrite: (path) => path.replace(/^\/api/, "") },
      // feature:images
      "/img": { target: "http://localhost:8080", rewrite: (path) => path.replace(/^\/img/, "") },
      // end feature:images
    },
  },
  test: {
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
});
