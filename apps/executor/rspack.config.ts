import { defineNestRspackConfig } from "@repo/rspack-config";

export default defineNestRspackConfig({
  appDir: import.meta.dirname,
  entry: { main: "./src/main.ts" },
});
