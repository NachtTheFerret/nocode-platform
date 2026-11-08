import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { readWorkingTree } from "#scripts/features/git";
import { ALL_FEATURES, type Feature } from "#scripts/features/manifest";
import { readState } from "#scripts/features/project";
import {
  ownersOf,
  pruneCatalog,
  renderTree,
  stripBlocks,
  type Tree,
} from "#scripts/features/render";

const only =
  (...names: string[]) =>
  (name: string) =>
    names.includes(name);

describe("stripBlocks", () => {
  it("removes the blocks of the missing features and keeps the markers of the others", () => {
    const text = [
      "a",
      "// feature:files",
      "b",
      "// end feature:files",
      "# feature:queue",
      "c",
      "# end feature:queue",
      "d",
    ].join("\n");
    expect(stripBlocks(text, only("files"))).toBe(
      ["a", "// feature:files", "b", "// end feature:files", "d"].join("\n"),
    );
  });

  it("removes a block nested in a missing one, and a missing one nested in a kept one", () => {
    const text = [
      "{/* feature:files */}",
      "a",
      "<!-- feature:images -->",
      "b",
      "<!-- end feature:images -->",
      "{/* end feature:files */}",
    ].join("\n");
    expect(stripBlocks(text, only("images"))).toBe("");
    expect(stripBlocks(text, only("files"))).toBe(
      ["{/* feature:files */}", "a", "{/* end feature:files */}"].join("\n"),
    );
  });

  it("leaves no double blank line where a block was", () => {
    const text = [
      "a",
      "",
      "<!-- feature:bot -->",
      "",
      "b",
      "",
      "<!-- end feature:bot -->",
      "",
      "c",
      "",
    ];
    expect(stripBlocks(text.join("\n"), only())).toBe("a\n\nc\n");
  });

  it("refuses a block that is never closed, or closed by another", () => {
    expect(() => stripBlocks("// feature:files\na", only(), "x.ts")).toThrow(
      "x.ts:1: feature:files is never closed",
    );
    expect(() => stripBlocks("// feature:files\n// end feature:queue", only(), "x.ts")).toThrow(
      "x.ts:2: end feature:queue closes feature:files",
    );
  });

  it("takes an ordinary comment for what it is", () => {
    const text = "// feature flags come later\n# feature: none";
    expect(stripBlocks(text, only())).toBe(text);
  });
});

describe("renderTree", () => {
  const features: Record<string, Feature> = {
    files: {
      description: "",
      requires: [],
      paths: ["packages/storage"],
      dependencies: { "apps/api": ["sharp", "@repo/storage"] },
    },
    images: {
      description: "",
      requires: ["files"],
      paths: ["packages/storage/src/imgproxy.test.ts"],
      dependencies: {},
    },
  };
  const pkg = {
    name: "@repo/api",
    dependencies: { "@repo/storage": "workspace:*", sharp: "catalog:", zod: "catalog:" },
  };
  const tree: Tree = new Map(
    Object.entries({
      "apps/api/package.json": `${JSON.stringify(pkg, null, 2)}\n`,
      "packages/storage/src/store.ts": "export {};\n",
      "packages/storage/src/imgproxy.test.ts": "export {};\n",
      "pnpm-workspace.yaml":
        'packages:\n  - apps/*\n\ncatalog:\n  sharp: ^0.35.5\n  "@types/node": ^26.6.6\n  zod: ^4.6.7\n\npermissions:\n  sharp:\n    build: false\n',
    }).map(([path, text]) => [path, Buffer.from(text)]),
  );
  const text = (rendered: Tree, path: string) => rendered.get(path)?.toString("utf8");

  it("keeps a path only with every feature that owns it", () => {
    expect([...renderTree(tree, new Set(["files"]), features).keys()]).not.toContain(
      "packages/storage/src/imgproxy.test.ts",
    );
    expect([...renderTree(tree, new Set(["images"]), features).keys()]).not.toContain(
      "packages/storage/src/imgproxy.test.ts",
    );
    expect([...renderTree(tree, new Set(["files", "images"]), features).keys()]).toContain(
      "packages/storage/src/imgproxy.test.ts",
    );
  });

  it("removes the dependencies of the missing features, written as oxfmt writes them", () => {
    const rendered = renderTree(tree, new Set(), features);
    expect(text(rendered, "apps/api/package.json")).toBe(
      `${JSON.stringify({ name: "@repo/api", dependencies: { zod: "catalog:" } }, null, 2)}\n`,
    );
  });

  it("removes the catalog entries no package uses any more, and only them", () => {
    const rendered = renderTree(tree, new Set(), features);
    expect(text(rendered, "pnpm-workspace.yaml")).toBe(
      "packages:\n  - apps/*\n\ncatalog:\n  zod: ^4.6.7\n\npermissions:\n  sharp:\n    build: false\n",
    );
    expect(text(renderTree(tree, new Set(["files"]), features), "pnpm-workspace.yaml")).toContain(
      "sharp: ^0.35.5",
    );
  });

  it("refuses a marker that names no feature, saying where", () => {
    const bad: Tree = new Map([["a.ts", Buffer.from("// feature:nope\n// end feature:nope\n")]]);
    expect(() => renderTree(bad, new Set(), features)).toThrow("a.ts: unknown feature: nope");
  });

  it("leaves a file it does not change as it is, in whatever encoding", () => {
    const latin1 = Buffer.from("café;1\n", "latin1");
    const tree: Tree = new Map([["data/prices.csv", latin1]]);
    expect(renderTree(tree, new Set())?.get("data/prices.csv")).toEqual(latin1);
  });
});

describe("pruneCatalog", () => {
  it("leaves the other sections alone", () => {
    const yaml = "catalog:\n  a: ^1.0.0\noverrides:\n  a: ^1.0.0\n";
    expect(pruneCatalog(yaml, new Set())).toBe("catalog:\noverrides:\n  a: ^1.0.0\n");
  });

  it("keeps the comments of the catalog, and goes on after them", () => {
    const yaml = "catalog:\n  # Pinned: see ADR 0004\n  a: ^1.0.0\n# Next\n  b: ^1.0.0\n";
    expect(pruneCatalog(yaml, new Set(["a"]))).toBe(
      "catalog:\n  # Pinned: see ADR 0004\n  a: ^1.0.0\n# Next\n",
    );
  });
});

// The markers of this repository, template or project: every one named and closed.
describe("this repository", () => {
  const root = join(import.meta.dirname, "..", "..");
  const tree = readWorkingTree(root);
  const paths = [...tree.keys()];
  // The template holds every feature; a project, those of its template.json.
  const installed = readState(root)?.features ?? Object.keys(ALL_FEATURES);

  it("has well-formed markers, for every feature and for none", () => {
    expect(() => renderTree(tree, new Set(Object.keys(ALL_FEATURES)))).not.toThrow();
    expect(() => renderTree(tree, new Set())).not.toThrow();
  });

  // What several features own exists only with all of them.
  const present = (owners: string[]) => owners.every((owner) => installed.includes(owner));
  const owning = (dependency: string, folder: string) =>
    Object.keys(ALL_FEATURES).filter((owner) =>
      ALL_FEATURES[owner]!.dependencies[folder]?.includes(dependency),
    );

  it("owns only paths that exist", () => {
    for (const name of installed) {
      for (const owned of ALL_FEATURES[name]!.paths.filter((path) => present(ownersOf(path)))) {
        expect(
          paths.some((path) => path === owned || path.startsWith(`${owned}/`)),
          `${name}: ${owned}`,
        ).toBe(true);
      }
    }
  });

  it("adds only dependencies that exist", () => {
    for (const name of installed) {
      for (const [folder, names] of Object.entries(ALL_FEATURES[name]!.dependencies)) {
        const pkg = JSON.parse(tree.get(`${folder}/package.json`)!.toString("utf8"));
        for (const dependency of names.filter((one) => present(owning(one, folder)))) {
          expect(
            { ...pkg.dependencies, ...pkg.devDependencies },
            `${name}: ${folder}`,
          ).toHaveProperty([dependency]);
        }
      }
    }
  });

  it("requires only known features", () => {
    for (const name of installed) {
      for (const required of ALL_FEATURES[name]!.requires) {
        expect(Object.keys(ALL_FEATURES), `${name} requires ${required}`).toContain(required);
      }
    }
  });
});
