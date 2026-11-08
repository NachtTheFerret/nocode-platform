import { registerHooks } from "node:module";

/**
 * Node runs the TypeScript of the workspace as it is, but imports without an extension are the
 * work of a bundler. A worker in a child process has no bundler: this resolves them, in the code
 * of the workspace only.
 */
registerHooks({
  resolve(specifier, context, nextResolve) {
    const needsResolving =
      /^\.{1,2}\//.test(specifier) &&
      !/\.[cm]?[jt]sx?$/.test(specifier) &&
      !context.parentURL?.includes("/node_modules/");
    if (needsResolving) {
      for (const suffix of [".ts", "/index.ts"]) {
        try {
          return nextResolve(`${specifier}${suffix}`, context);
        } catch {
          // Not this one.
        }
      }
    }
    return nextResolve(specifier, context);
  },
});
