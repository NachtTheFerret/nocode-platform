import { defineConfig } from "vitest/config";

// fixtures/ and base/ hold tests of the project check-project creates: they run there, not here.
export default defineConfig({ test: { include: ["src/**/*.test.ts"] } });
