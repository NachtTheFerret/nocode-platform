import { defineNestRspackConfig } from "@repo/rspack-config";

export default defineNestRspackConfig({
  appDir: import.meta.dirname,
  entry: {
    main: "./src/main.ts",
    // Started by the executor for each search, next to it, see src/searcher.ts.
    "search-worker": "./src/search-worker.ts",
  },
});
