import { defineConfig } from "oxlint";

export default defineConfig({
  plugins: ["typescript", "unicorn", "oxc", "vitest"],
  categories: {
    correctness: "error",
  },
  // Tests are the contract: none is focused or turned off in what is committed, none asserts
  // nothing, no expect lacks its matcher. A skip that depends on the machine (`skipIf`) is not
  // one of these. An assertion left unawaited is a floating promise, which correctness refuses.
  rules: {
    "vitest/no-focused-tests": "error",
    "vitest/no-disabled-tests": "error",
    // supertest asserts with `.expect(status)`, and the engine's tests with `waitUntil`.
    "vitest/expect-expect": [
      "error",
      { assertFunctionNames: ["expect", "expect.*", "**.expect", "expect*", "*waitUntil*"] },
    ],
    // Vitest takes a message as the second argument of expect.
    "vitest/valid-expect": ["error", { maxArgs: 2 }],
    // A branch per case of a table of cases, which these tests are written as.
    "vitest/no-conditional-expect": "off",
    "vitest/require-mock-type-parameters": "off",
    // A bare toThrow() passes on any error, a TypeError of a bug included: each names its own.
    "vitest/require-to-throw-message": "error",
    // no-floating-promises refuses an expect.poll left alone; this one also refuses a helper that
    // returns it from an arrow, which its callers await.
    "vitest/require-awaited-expect-poll": "off",
  },
  overrides: [
    {
      // The editor of the tool writes a workflow a step at a time: a read step binds its row
      // (`const order = await this.order();`) before the step that uses it is added. Committed in
      // between, an error would fail the checks of each commit; a warning still shows it.
      files: ["**/*.workflow.ts"],
      rules: { "no-unused-vars": "warn" },
    },
  ],
  options: {
    typeAware: true,
  },
});
