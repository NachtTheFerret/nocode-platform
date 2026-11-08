import { defineNodeConfig } from "@repo/vitest-config";
import { defineConfig, mergeConfig } from "vitest/config";

const node = defineNodeConfig(import.meta.dirname);

export default defineConfig((env) =>
  mergeConfig(node(env), {
    test: {
      // The engine scans all of the schema `wf`, and the tests empty it: one file at a time.
      fileParallelism: false,
      globalSetup: ["./src/testing/global-setup.ts"],
      testTimeout: 30_000,
      hookTimeout: 30_000,
    },
  }),
);
