import { defineConfig } from "vitest/config";

// fixtures/ and base/ hold tests of the project check-project creates: they run there, not here.
// Vitest allows .only outside CI: a stray .only would run its file alone, green.
export default defineConfig({ test: { include: ["src/**/*.test.ts"], allowOnly: false } });
