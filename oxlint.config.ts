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
});
