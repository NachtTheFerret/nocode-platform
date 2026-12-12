import { fileURLToPath } from "node:url";

import { defineNestRspackConfig } from "@repo/rspack-config";

const migrations = fileURLToPath(new URL("../migrations", import.meta.resolve("@repo/db")));

export default defineNestRspackConfig({
  appDir: import.meta.dirname,
  entry: { main: "./src/main.ts", openapi: "./src/openapi.ts" },
  // Applied at startup, see src/server.ts.
  copy: [{ from: migrations, to: "migrations" }],
});
