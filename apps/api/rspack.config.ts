import { fileURLToPath } from "node:url";

import { defineNestRspackConfig } from "@repo/rspack-config";

const migrations = fileURLToPath(new URL("../migrations", import.meta.resolve("@repo/db")));
const generatorBase = fileURLToPath(new URL("../base", import.meta.resolve("@repo/generator")));

export default defineNestRspackConfig({
  appDir: import.meta.dirname,
  entry: { main: "./src/main.ts", openapi: "./src/openapi.ts" },
  copy: [
    // Applied at startup, see src/main.ts.
    { from: migrations, to: "migrations" },
    // What a new project starts from, see src/projects/repository.service.ts.
    {
      from: generatorBase,
      to: "generator-base",
      ignore: ["**/node_modules/**", "**/.turbo/**", "**/dist/**", "**/.env"],
    },
  ],
});
