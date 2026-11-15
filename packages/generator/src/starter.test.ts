import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { formatFiles } from "./project";
import { starterFiles } from "./starter";

describe("starterFiles", () => {
  it("is the base and one application, formatted", async () => {
    const files = await starterFiles("Ma Boutique", "shop");
    const paths = files.map((file) => file.path);
    expect(paths).toContain("apps/shop/package.json");
    expect(paths).toContain("apps/shop/src/app.module.ts");
    expect(paths).toContain("pnpm-workspace.yaml");
    expect(paths.some((path) => path.startsWith("apps/api/"))).toBe(false);
    expect(files.find((file) => file.path === "package.json")?.content).toContain(
      '"name": "ma-boutique"',
    );
    expect(await formatFiles(files)).toEqual(files);
  });

  it("reads a copy of the base, as an app that bundles the generator ships it", async () => {
    const copy = mkdtempSync(join(tmpdir(), "starter-base-"));
    onTestFinished(() => rmSync(copy, { recursive: true, force: true }));
    cpSync(join(import.meta.dirname, "..", "base"), copy, { recursive: true });
    expect(await starterFiles("Boutique", "api", { base: copy })).toEqual(
      await starterFiles("Boutique", "api"),
    );
  });
});
