import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { type Feature, FEATURES } from "#scripts/features/manifest";
import {
  dependents,
  hasTables,
  mergeFile,
  mergeIntoProject,
  removeFeatures,
  withRequirements,
} from "#scripts/features/project";
import type { Tree } from "#scripts/features/render";

const features: Record<string, Feature> = {
  files: { description: "", requires: [], paths: ["packages/storage"], dependencies: {} },
  images: { description: "", requires: ["files"], paths: [], dependencies: {} },
  template: { description: "", requires: [], paths: ["packages/db/migrations"], dependencies: {} },
};

const folders: string[] = [];

afterEach(() => {
  folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true }));
});

function repository(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "features-test-"));
  folders.push(root);
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

describe("hasTables", () => {
  it("sees the tables in packages/db and those that live with a package", () => {
    expect(hasTables(FEATURES.files!)).toBe(true);
    expect(hasTables(FEATURES.workflow!)).toBe(true);
    expect(hasTables(FEATURES.queue!)).toBe(false);
  });
});

describe("removeFeatures", () => {
  const migration = "packages/db/migrations/20261105000000_init/migration.sql";

  it("removes the paths of the features given, and nothing at those of the others", () => {
    // The migrations of the project, where the template has its own.
    const root = repository({ "packages/storage/index.ts": "", [migration]: "" });
    removeFeatures(root, ["files"], features);
    expect(existsSync(join(root, "packages/storage"))).toBe(false);
    expect(existsSync(join(root, migration))).toBe(true);
  });
});

describe("withRequirements", () => {
  it("adds what a feature requires, and refuses an unknown one", () => {
    expect([...withRequirements(["images"], features)].sort()).toEqual(["files", "images"]);
    expect(() => withRequirements(["nope"], features)).toThrow("Unknown feature: nope");
  });

  it("refuses what belongs to the template only", () => {
    expect(() => withRequirements(["template"], FEATURES)).toThrow("Unknown feature: template");
  });
});

describe("dependents", () => {
  it("names the installed features that need a feature", () => {
    expect(dependents("files", ["files", "images"], features)).toEqual(["images"]);
    expect(dependents("images", ["files", "images"], features)).toEqual([]);
  });
});

describe("mergeFile", () => {
  const base = Buffer.from("a\nb\nc\n");

  it("keeps the change of the project and brings that of the template", () => {
    const merged = mergeFile(
      Buffer.from("a\nb\nc\nproject\n"),
      base,
      Buffer.from("template\na\nb\nc\n"),
    );
    expect(merged).toEqual({
      content: Buffer.from("template\na\nb\nc\nproject\n"),
      conflicts: false,
    });
  });

  it("marks where both changed the same line", () => {
    const merged = mergeFile(Buffer.from("a\nB\nc\n"), base, Buffer.from("a\nbb\nc\n"));
    expect(merged.conflicts).toBe(true);
    expect(merged.content.toString()).toContain("<<<<<<< project");
  });
});

describe("mergeIntoProject", () => {
  const tree = (files: Record<string, string>): Tree =>
    new Map(Object.entries(files).map(([path, content]) => [path, Buffer.from(content)]));
  const tracked = (root: string) =>
    execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n");

  // Such as the route tree of the SPA: the checks generate it again before the commit.
  it("untracks a file the template now generates, and only such a file", () => {
    const before = { ".gitignore": "", "routeTree.gen.ts": "routes", "old.ts": "old" };
    // The project added pages: its route tree differs from the template's.
    const root = repository({ ...before, "routeTree.gen.ts": "routes and pages" });
    execFileSync("git", ["add", "--all"], { cwd: root });
    const result = mergeIntoProject(
      root,
      tree(before),
      tree({ ".gitignore": "routeTree.gen.ts\n" }),
    );
    expect(result.conflicts).toEqual([]);
    expect(tracked(root)).not.toContain("routeTree.gen.ts");
    // Removed from the files only, as every other change: the project commits it.
    expect(tracked(root)).toContain("old.ts");
    expect(existsSync(join(root, "old.ts"))).toBe(false);
  });

  it("turns a file into a folder, and a folder into a file, as the template did", () => {
    const root = repository({ "bin/tool": "a", "lib/index.ts": "b" });
    const result = mergeIntoProject(
      root,
      tree({ "bin/tool": "a", "lib/index.ts": "b" }),
      tree({ "bin/tool/index.sh": "c", lib: "d" }),
    );
    expect(result.conflicts).toEqual([]);
    expect(readFileSync(join(root, "bin/tool/index.sh"), "utf8")).toBe("c");
    expect(readFileSync(join(root, "lib"), "utf8")).toBe("d");
  });

  it("keeps a file the project changed where the template has a folder now, as a conflict", () => {
    const root = repository({ "bin/tool": "changed" });
    const result = mergeIntoProject(
      root,
      tree({ "bin/tool": "a" }),
      tree({ "bin/tool/index.sh": "b", "later.ts": "c" }),
    );
    expect(result.conflicts).toEqual([
      "bin/tool (changed here, removed from the template)",
      "bin/tool/index.sh (a file here where the template has a folder)",
    ]);
    expect(readFileSync(join(root, "bin/tool"), "utf8")).toBe("changed");
    expect(readFileSync(join(root, "later.ts"), "utf8")).toBe("c");
  });

  it("leaves a binary file changed on both sides as it is, as a conflict", () => {
    const image = (byte: number) => Buffer.from([0, byte]);
    const root = repository({});
    writeFileSync(join(root, "logo.png"), image(1));
    const result = mergeIntoProject(
      root,
      new Map([["logo.png", image(0)]]),
      new Map([["logo.png", image(2)]]),
    );
    expect(result.conflicts).toEqual(["logo.png (binary: changed here and in the template)"]);
    expect(readFileSync(join(root, "logo.png"))).toEqual(image(1));
  });
});
