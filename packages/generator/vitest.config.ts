import { defineConfig } from "vitest/config";

// fixtures/ holds the tests of the project check-project creates: they run there, not here.
export default defineConfig({ test: { include: ["src/**/*.test.ts"] } });
