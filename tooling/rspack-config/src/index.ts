import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { isAbsolute, join } from "node:path";

import type * as Rspack from "@rspack/core";

interface NestRspackOptions {
  /** Directory of the app, whose dependencies provide the external packages. */
  appDir: string;
  entry: Record<string, string>;
  /** Files to ship next to the bundle, as they are; `ignore` takes globs. */
  copy?: { from: string; to: string; ignore?: string[] }[];
}

function packageName(request: string) {
  const [scopeOrName, name] = request.split("/");
  return scopeOrName!.startsWith("@") ? `${scopeOrName}/${name}` : scopeOrName!;
}

/**
 * Rspack config factory for the Nest CLI: bundles the app and the @repo/*
 * packages, and leaves every other package to node_modules. Once bundled,
 * @repo/* code resolves its imports from the app, so they must be its
 * dependencies; the build fails otherwise.
 */
export function defineNestRspackConfig({ appDir, entry, copy = [] }: NestRspackOptions) {
  // Not node_modules, which also holds the devDependencies: the production image, made by
  // pnpm deploy --prod, does not.
  const { dependencies = {}, optionalDependencies = {} } = JSON.parse(
    readFileSync(join(appDir, "package.json"), "utf8"),
  ) as Record<string, Record<string, string> | undefined>;
  const shipped = new Set([...Object.keys(dependencies), ...Object.keys(optionalDependencies)]);

  function externals(
    { request }: Rspack.ExternalItemFunctionData,
    callback: (error?: Error, result?: string) => void,
  ) {
    if (!request || /^[./#]/.test(request) || isAbsolute(request) || request.startsWith("@repo/")) {
      return callback();
    }
    if (request.startsWith("node:") || builtinModules.includes(request)) {
      return callback(undefined, `module ${request}`);
    }
    const name = packageName(request);
    if (!shipped.has(name)) {
      return callback(
        new Error(`${name} is imported by the bundle but is not a dependency of the app`),
      );
    }
    callback(undefined, `module ${request}`);
  }

  return (defaults: Rspack.Configuration, rspack: typeof Rspack): Rspack.Configuration => ({
    ...defaults,
    entry,
    output: { ...defaults.output, filename: "[name].js" },
    externals: [externals],
    module: {
      ...defaults.module,
      // Keep import.meta for runtime paths instead of inlining the source location.
      parser: { javascript: { importMeta: false } },
    },
    plugins: [
      ...(defaults.plugins ?? []),
      ...(copy.length > 0
        ? [
            new rspack.CopyRspackPlugin({
              patterns: copy.map(({ from, to, ignore = [] }) => ({
                from,
                to,
                globOptions: { ignore },
                // Copied, never minified: they are data, such as the files of a project.
                info: { minimized: true },
              })),
            }),
          ]
        : []),
    ],
  });
}
