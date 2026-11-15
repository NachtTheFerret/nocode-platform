import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { completeEnv, envDirs, parseFeatures, projectName, sharedSecret } from "#scripts/bootstrap";

describe("projectName", () => {
  it("names a fresh copy of the template after its folder", () => {
    expect(projectName(undefined, "template-monorepo", "my-shop")).toBe("my-shop");
  });

  // The name is the Docker project: renamed, production would start on new, empty volumes.
  it("keeps the name of a project bootstrapped before, whatever its folder", () => {
    expect(projectName(undefined, "my-shop", "my-shop-worktree")).toBe("my-shop");
  });

  it("takes the name given, to rename on purpose", () => {
    expect(projectName("new-shop", "my-shop", "my-shop")).toBe("new-shop");
  });

  it("reads ligatures and full-width letters as the letters they are", () => {
    expect(projectName("ﬁle", "x", "x")).toBe("file");
    expect(projectName("Ａｐｐ", "x", "x")).toBe("app");
  });

  it("turns spaces, capitals and accents into a valid name", () => {
    expect(projectName("Café de la Gare", "template-monorepo", "x")).toBe("cafe-de-la-gare");
  });
});

describe("parseFeatures", () => {
  it("reads an answer typed loosely, with the features required", () => {
    expect(parseFeatures(" None ")).toEqual(new Set());
    expect(parseFeatures(" Images ")).toEqual(new Set(["images", "files"]));
  });

  it("refuses a name inherited from objects as a feature", () => {
    expect(() => parseFeatures("constructor")).toThrow("Unknown feature: constructor");
  });
});

describe("completeEnv", () => {
  // As after `pnpm features add files`: `pnpm features delete files` takes them away again.
  it("adds the variables missing, inside their feature markers", () => {
    const example = [
      "A=1",
      "# feature:files",
      "S3_BUCKET=files",
      "# end feature:files",
      "# feature:auth",
      "B=2",
      "# end feature:auth",
      "",
    ].join("\n");
    expect(completeEnv("A=0\nB=5\n", example)).toEqual({
      missing: ["S3_BUCKET"],
      text: "A=0\nB=5\n# feature:files\nS3_BUCKET=files\n# end feature:files\n",
    });
  });
});

describe("envDirs", () => {
  // A generated app gets its .env; a removed one no longer stops the script.
  it("finds the folders that hold a .env.example, and only those", () => {
    const root = mkdtempSync(join(tmpdir(), "bootstrap-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    for (const dir of ["docker", "apps/web", "apps/shop", "packages/db"]) {
      mkdirSync(join(root, dir), { recursive: true });
    }
    for (const dir of ["docker", "apps/shop", "packages/db"]) {
      writeFileSync(join(root, dir, ".env.example"), "");
    }
    expect(envDirs(root)).toEqual(["docker", "apps/shop", "packages/db"]);
  });
});

describe("sharedSecret", () => {
  // The executor made first keeps its secret when the API gets its .env, and the other way round.
  it("takes the value an app has already, or makes one", () => {
    const root = mkdtempSync(join(tmpdir(), "bootstrap-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const dirs = ["apps/api", "apps/executor"];
    const fresh = sharedSecret(root, dirs, "EXECUTOR_SECRET");
    expect(fresh).toMatch(/^[0-9a-f]{64}$/);
    for (const dir of dirs) {
      mkdirSync(join(root, dir), { recursive: true });
    }
    writeFileSync(join(root, "apps/api/.env"), "PORT=3000\nEXECUTOR_SECRET=\n");
    writeFileSync(join(root, "apps/executor/.env"), `EXECUTOR_SECRET=${"ab".repeat(32)}\n`);
    expect(sharedSecret(root, dirs, "EXECUTOR_SECRET")).toBe("ab".repeat(32));
  });
});
