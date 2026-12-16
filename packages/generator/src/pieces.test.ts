import { describe, expect, it } from "vitest";

import { filesWith, hasPath, type Piece, sharesOf, withNeeds } from "./pieces";
import { pieceFiles, projectFiles, starterFiles } from "./starter";

const pathsOf = (files: { path: string }[]) => files.map((file) => file.path);
const contentOf = (files: { path: string; content: string }[], path: string) =>
  files.find((file) => file.path === path)?.content;
const manifest = (files: { path: string; content: string }[], path = "package.json") =>
  JSON.parse(contentOf(files, path)!) as {
    scripts: Record<string, string>;
    dependencies: Record<string, string>;
  };

const core = await projectFiles("Boutique", { pieces: [] });
const database = await projectFiles("Boutique", { pieces: ["database"] });

describe("projectFiles", () => {
  it("is the core alone for a project with no piece", () => {
    expect(pathsOf(core).filter((path) => /^(apps|packages|docker|scripts)\//.test(path))).toEqual(
      [],
    );
    expect(pathsOf(core).filter((path) => path.startsWith("tooling/"))).toEqual(
      pathsOf(core).filter((path) => path.startsWith("tooling/tsconfig/")),
    );
    expect(Object.keys(manifest(core).scripts)).toEqual([
      "format",
      "format:check",
      "lint",
      "typecheck",
    ]);
    // oxlint fails on a folder that is not there.
    expect(manifest(core).scripts.lint).not.toContain("scripts");
  });

  it("takes from the catalog what its packages use, and nothing else", () => {
    const workspace = contentOf(core, "pnpm-workspace.yaml")!;
    for (const name of ["oxfmt", "oxlint", "turbo", "typescript"]) {
      expect(workspace).toMatch(new RegExp(`^  ${name}: `, "m"));
    }
    expect(workspace).not.toMatch(/nestjs|drizzle|bullmq|zod|permissions/);
    expect(contentOf(database, "pnpm-workspace.yaml")).toMatch(/^ {2}drizzle-orm: /m);
    expect(contentOf(database, "pnpm-workspace.yaml")).not.toMatch(/nestjs|bullmq|msgpackr/);
  });

  it("is the core, Postgres and packages/db with the database alone", () => {
    const paths = pathsOf(database);
    expect(paths).toContain("packages/db/src/client.ts");
    expect(paths).toContain("docker/compose.yaml");
    expect(paths).toContain("scripts/bootstrap.ts");
    expect(
      paths.filter((path) => /^(apps|packages\/(workflow|queue|logger))\//.test(path)),
    ).toEqual([]);
    expect(contentOf(database, "docker/compose.yaml")).not.toContain("valkey");
    expect(manifest(database, "packages/db/package.json").dependencies).not.toHaveProperty(
      "@repo/workflow",
    );
    expect(contentOf(database, "packages/db/src/schema.ts")).not.toContain("@repo/workflow");
    expect(contentOf(database, "packages/db/src/reset.ts")).not.toContain("wf.");
    // No API, so no key of an admin API.
    expect(contentOf(database, "scripts/bootstrap.ts")).not.toContain("ADMIN_API_KEY");
    // Nor a folder apps/, which reading would stop the bootstrap.
    expect(contentOf(database, "scripts/bootstrap.ts")).not.toContain('"apps"');
  });

  it("is the starter of today with an application", async () => {
    expect(
      await projectFiles("Boutique", { pieces: [], apps: [{ id: "api", port: 3000 }] }),
    ).toEqual(await starterFiles("Boutique", "api"));
  });

  it("refuses an API with no application, and a title that names nothing", async () => {
    expect(() => projectFiles("Boutique", { pieces: ["engine"] })).toThrow("say which");
    expect(() => projectFiles("!!!", { pieces: [] })).toThrow("use letters or digits");
  });

  it("leaves no marker in what it writes", async () => {
    const full = await starterFiles("Boutique", "api");
    for (const files of [core, database, full]) {
      expect(files.filter((file) => file.content.includes("piece:"))).toEqual([]);
    }
  });
});

describe("pieceFiles", () => {
  it("is the files the project lacks, and the shared ones with what they were", async () => {
    const files = await pieceFiles("Boutique", "database", { pieces: [] });
    const before = new Map(core.map((file) => [file.path, file.content]));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(file.before).toBe(before.get(file.path));
      expect(file.content).not.toBe(file.before);
    }
    const merged = new Map([...before, ...files.map((file) => [file.path, file.content] as const)]);
    expect(merged).toEqual(new Map(database.map((file) => [file.path, file.content])));
  });

  it("brings the pieces a piece needs, with the application that runs them", async () => {
    const api = [{ id: "shop", port: 3000 }];
    const files = await pieceFiles("Boutique", "engine", { pieces: [] }, api);
    expect(pathsOf(files)).toEqual(
      expect.arrayContaining([
        "apps/shop/package.json",
        "packages/db/package.json",
        "packages/workflow/package.json",
      ]),
    );
  });

  it("is nothing for a piece the project has", async () => {
    expect(await pieceFiles("Boutique", "database", { pieces: ["database"] })).toEqual([]);
  });
});

describe("the shares of the pieces", () => {
  const some = (...pieces: Piece[]) => new Set(pieces);

  it("keeps the blocks of the pieces there, and those of the pieces that are not", () => {
    const text = [
      "a",
      "# piece:engine",
      "b",
      "# end piece:engine",
      "# piece:!engine",
      "c",
      "# end piece:!engine",
      "# piece:api|database",
      "d",
      "# end piece:api|database",
      "e",
    ].join("\n");
    expect(sharesOf(text, some("engine"), "f")).toBe("a\nb\ne");
    expect(sharesOf(text, some("database"), "f")).toBe("a\nc\nd\ne");
  });

  it("drops a block in a dropped block, whatever it says", () => {
    const text = "// piece:api\n// piece:!engine\na\n// end piece:!engine\n// end piece:api\nb";
    expect(sharesOf(text, some(), "f")).toBe("b");
  });

  it("refuses a block left open, closed by another, or of an unknown piece", () => {
    expect(() => sharesOf("// piece:api\na", some(), "f.ts")).toThrow("f.ts:1");
    expect(() => sharesOf("// piece:api\n// end piece:engine", some(), "f.ts")).toThrow("f.ts:2");
    expect(() => sharesOf("// piece:web\n// end piece:web", some(), "f.ts")).toThrow("web");
  });

  it("reads a path by its folder, not by the start of its name", () => {
    expect(hasPath("packages/db/package.json", some())).toBe(false);
    expect(hasPath("packages/db-tools/package.json", some())).toBe(true);
  });

  it("gives the engine its API and its database, and the database nothing", () => {
    expect([...withNeeds(["engine"])].toSorted()).toEqual(["api", "database", "engine"]);
    expect([...withNeeds(["database"])]).toEqual(["database"]);
  });

  it("leaves the JSON of a full project as the base writes it", () => {
    const file = { path: "turbo.json", content: '{ "tasks": {} }' };
    expect(filesWith([file], some("api", "database", "engine"))).toEqual([file]);
  });
});
