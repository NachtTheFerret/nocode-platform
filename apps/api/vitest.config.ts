import { defineNodeConfig } from "@repo/vitest-config";
import { defineConfig, mergeConfig } from "vitest/config";

const base = defineNodeConfig(import.meta.dirname);

// One file at a time: two engines on one database would take each other's runs.
export default defineConfig((env) => mergeConfig(base(env), { test: { fileParallelism: false } }));
