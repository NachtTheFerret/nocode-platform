import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type * as Rspack from "@rspack/core";
import { afterAll, describe, expect, it } from "vitest";

import { defineNestRspackConfig } from "./index";

// An app with a dependency and a devDependency, both linked in its node_modules, as pnpm does.
const appDir = mkdtempSync(join(tmpdir(), "rspack-config-"));
writeFileSync(
  join(appDir, "package.json"),
  JSON.stringify({ dependencies: { runtime: "1.0.0" }, devDependencies: { tooling: "1.0.0" } }),
);
for (const name of ["runtime", "tooling"]) {
  mkdirSync(join(appDir, "node_modules", name), { recursive: true });
}
afterAll(() => rmSync(appDir, { recursive: true, force: true }));

type Externals = (
  data: { request: string },
  callback: (error?: Error, result?: string) => void,
) => void;

/** How the bundle of the app resolves an import from @repo/* code. */
function resolveExternal(request: string) {
  const config = defineNestRspackConfig({ appDir, entry: {} })({}, {} as typeof Rspack);
  const [externals] = config.externals as [Externals];
  return new Promise<{ error?: Error; result?: string }>((resolve) => {
    externals({ request }, (error, result) => resolve({ error, result }));
  });
}

describe("the externals of a Nest app", () => {
  it("leaves a dependency of the app to node_modules", async () => {
    expect(await resolveExternal("runtime/sub/path")).toEqual({
      error: undefined,
      result: "module runtime/sub/path",
    });
  });

  // pnpm deploy --prod leaves the devDependencies out of the Docker image.
  it("fails the build for a devDependency, missing from the production image", async () => {
    const { error } = await resolveExternal("tooling");
    expect(error?.message).toMatch(/tooling .* not a dependency of the app/);
  });
});

describe("the bundle of a Nest app", () => {
  it("comes with its source maps, so that a stack trace names the sources", () => {
    const config = defineNestRspackConfig({ appDir, entry: {} })({}, {} as typeof Rspack);
    expect(config.devtool).toBe("source-map");
  });
});
