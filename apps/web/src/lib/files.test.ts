import { describe, expect, it } from "vitest";

import { isSecondary, languageOf, migrationNote, readOnlyReason } from "#src/lib/files";

describe("the files of a repository", () => {
  it("read in the language of their extension, plain text for the others", () => {
    expect(languageOf("apps/api/src/main.ts")).toBe("typescript");
    expect(languageOf("apps/web/src/App.TSX")).toBe("tsx");
    expect(languageOf("package.json")).toBe("json");
    expect(languageOf(".gitignore")).toBe("text");
    expect(languageOf("LICENSE")).toBe("text");
  });

  it("read YAML, Markdown, environment files and Dockerfiles in their language (lot 6)", () => {
    expect(languageOf("docker/compose.yaml")).toBe("yaml");
    expect(languageOf(".github/workflows/ci.YML")).toBe("yaml");
    expect(languageOf("README.md")).toBe("markdown");
    expect(languageOf("docs/guide.markdown")).toBe("markdown");
    // By their name, which no extension says.
    expect(languageOf(".env")).toBe("env");
    expect(languageOf("apps/api/.env.example")).toBe("env");
    expect(languageOf("config/production.env")).toBe("env");
    expect(languageOf("Dockerfile")).toBe("dockerfile");
    expect(languageOf("docker/Dockerfile.dev")).toBe("dockerfile");
    expect(languageOf("docker/api.dockerfile")).toBe("dockerfile");
    // Close, but not theirs.
    expect(languageOf(".envrc")).toBe("text");
    expect(languageOf("environment.ts")).toBe("typescript");
    expect(languageOf("Dockerfiles.txt")).toBe("text");
  });

  it("read a migration as SQL, and say above it what a migration is (test of 2026-12-14, J33)", () => {
    const migration = "packages/db/migrations/20261214000000_reference/migration.sql";
    expect(languageOf(migration)).toBe("sql");
    expect(languageOf("scripts/seed.SQL")).toBe("sql");
    expect(migrationNote(migration)).toMatch(/^Migration écrite par drizzle-kit/);
    expect(
      migrationNote("apps/api/dist/migrations/20261214000000_reference/migration.sql"),
    ).toMatch(/^Migration écrite par drizzle-kit/);
    // Its snapshot, another SQL file, a file named so elsewhere: no word.
    expect(migrationNote("packages/db/migrations/20261214000000_reference/snapshot.json")).toBe(
      undefined,
    );
    expect(migrationNote("scripts/seed.sql")).toBeUndefined();
    expect(migrationNote("docs/migration.sql")).toBeUndefined();
  });

  it("read a CSV as CSV, its table beside its source (V3-fichier-ordinaire)", () => {
    expect(languageOf("packages/db/seed/products.csv")).toBe("csv");
    expect(languageOf("export.CSV")).toBe("csv");
  });

  it("open read only when a tool writes them, and only then", () => {
    expect(readOnlyReason("pnpm-lock.yaml")).toBe("ce fichier est écrit par pnpm");
    expect(readOnlyReason("apps/web/pnpm-lock.yaml")).toBe("ce fichier est écrit par pnpm");
    expect(readOnlyReason("package.json")).toBeUndefined();
    expect(readOnlyReason("package.json", "symlink")).toBe("c'est un lien symbolique");
  });

  it("open read only when generated (ADR 0019), a migration's SQL left open (J33)", () => {
    const kit = "ce fichier est écrit par drizzle-kit";
    expect(readOnlyReason("packages/db/migrations/20261214_x/snapshot.json")).toBe(kit);
    expect(readOnlyReason("packages/db/migrations/meta/_journal.json")).toBe(kit);
    // Fixed while no environment applied it: the editor says so above it.
    expect(readOnlyReason("packages/db/migrations/20261214_x/migration.sql")).toBeUndefined();
    expect(readOnlyReason("apps/web/src/routeTree.gen.ts")).toBe(
      "ce fichier est écrit par TanStack Router",
    );
    expect(readOnlyReason("apps/web/src/api/generated/api.ts")).toBe(
      "ce fichier est écrit par orval",
    );
    expect(readOnlyReason("apps/web/src/api/client.ts")).toBeUndefined();
    expect(readOnlyReason("docs/snapshot.json")).toBeUndefined();
  });

  it("are secondary when they configure the monorepo at its root, tool it, or a tool writes them (P14)", () => {
    for (const path of [
      "turbo.json",
      "pnpm-workspace.yaml",
      "pnpm-lock.yaml",
      "tsconfig.json",
      "tsconfig.base.json",
      ".oxfmtrc.json",
      "oxlint.config.ts",
      "lefthook.yml",
      ".gitignore",
      ".npmrc",
      "tooling",
      "tooling/tsconfig/base.json",
      "docker",
      "docker/compose.yaml",
      "scripts",
      "scripts/bootstrap.ts",
      "packages/db/migrations",
      "packages/db/migrations/0000_init.sql",
      "apps/web/src/vite-env.d.ts",
      "packages/env/src/types.d.mts",
    ]) {
      expect(isSecondary(path), path).toBe(true);
    }
    for (const path of [
      "package.json",
      "README.md",
      "apps",
      "apps/api/tsconfig.json",
      "apps/api/turbo.json",
      "apps/api/scripts/seed.ts",
      "apps/api/src/orders/orders.workflow.ts",
      "packages/db/src/migrations.test.ts",
      "apps/api/src/address.ts",
      "docker-compose.yaml",
    ]) {
      expect(isSecondary(path), path).toBe(false);
    }
  });

  it("take a name that an object has of itself for a name like any other", () => {
    expect(readOnlyReason("constructor")).toBeUndefined();
    expect(readOnlyReason("src/__proto__")).toBeUndefined();
    expect(readOnlyReason("toString")).toBeUndefined();
    expect(languageOf("a.constructor")).toBe("text");
    expect(languageOf("a.__proto__")).toBe("text");
    expect(languageOf("a.hasOwnProperty")).toBe("text");
  });
});
