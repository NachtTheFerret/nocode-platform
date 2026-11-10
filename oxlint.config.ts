import { defineConfig } from "oxlint";

export default defineConfig({
  // The default plugins, plus react for the hooks rules.
  plugins: ["typescript", "unicorn", "oxc", "react"],
  categories: {
    correctness: "error",
  },
  options: {
    typeAware: true,
  },
  // The base of the monorepos the generator writes: linted where it belongs, in such a project
  // (check-project), with its own dependencies.
  ignorePatterns: ["packages/generator/base/**"],
});
