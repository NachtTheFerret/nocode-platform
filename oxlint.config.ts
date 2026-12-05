import { defineConfig } from "oxlint";

export default defineConfig({
  // The default plugins, plus react for the hooks rules and vitest for the tests.
  plugins: ["typescript", "unicorn", "oxc", "react", "vitest"],
  categories: {
    correctness: "error",
  },
  // Tests are the contract (AGENTS.md): none is focused or turned off in what is committed, none
  // asserts nothing, no expect lacks its matcher. A skip that depends on the machine (`skipIf`)
  // is not one of these: it says why where it is written. An assertion left unawaited
  // (`expect.poll`, `expect.element`) is a floating promise, which correctness refuses.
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
    // no-floating-promises refuses an expect.poll left alone; this one also refuses a helper that
    // returns it from an arrow, which its callers await.
    "vitest/require-awaited-expect-poll": "off",
    // A branch per case of a table of cases, which these tests are written as.
    "vitest/no-conditional-expect": "off",
    "vitest/require-mock-type-parameters": "off",
    // A bare toThrow() passes on any error, a TypeError of a bug included: each names its own.
    "vitest/require-to-throw-message": "error",
  },
  options: {
    typeAware: true,
  },
  // The base of the monorepos the generator writes: linted where it belongs, in such a project
  // (check-project), with its own dependencies.
  ignorePatterns: ["packages/generator/base/**"],
});
