import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  completeEnv,
  envDirs,
  hasPostgresVolume,
  otherCheckouts,
  parseFeatures,
  passwordsSource,
  projectName,
  sharedSecret,
} from "#scripts/bootstrap";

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

function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), "bootstrap-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeEnv(root: string, dir: string, text: string) {
  mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, dir, ".env"), text);
}

describe("sharedSecret", () => {
  // The executor made first keeps its secret when the API gets its .env, and the other way round.
  it("takes the value an app has already, or makes one", () => {
    const root = tempRoot();
    const dirs = ["apps/api", "apps/executor"];
    const fresh = sharedSecret([root], dirs, "EXECUTOR_SECRET");
    expect(fresh).toMatch(/^[0-9a-f]{64}$/);
    writeEnv(root, "apps/api", "PORT=3000\nEXECUTOR_SECRET=\n");
    writeEnv(root, "apps/executor", `EXECUTOR_SECRET=${"ab".repeat(32)}\n`);
    expect(sharedSecret([root], dirs, "EXECUTOR_SECRET")).toBe("ab".repeat(32));
  });

  // A new worktree shares the database of the others: another key would open none of the admin
  // keys sealed in it.
  it("takes the value of another checkout when this one has none, its own first", () => {
    const here = tempRoot();
    const other = tempRoot();
    writeEnv(here, "apps/api", "PORT=3000\n");
    writeEnv(other, "apps/api", `ENVIRONMENT_KEYS_SECRET=${"cd".repeat(32)}\n`);
    const roots = [here, other];
    expect(sharedSecret(roots, ["apps/api"], "ENVIRONMENT_KEYS_SECRET")).toBe("cd".repeat(32));
    writeEnv(here, "apps/api", `ENVIRONMENT_KEYS_SECRET=${"ef".repeat(32)}\n`);
    expect(sharedSecret(roots, ["apps/api"], "ENVIRONMENT_KEYS_SECRET")).toBe("ef".repeat(32));
  });
});

describe("otherCheckouts", () => {
  function gitIn(root: string, ...args: string[]) {
    execFileSync("git", args, { cwd: root, stdio: "ignore" });
  }

  function writePackage(root: string, name: string) {
    writeFileSync(join(root, "package.json"), `${JSON.stringify({ name })}\n`);
  }

  // They share the Docker project, so its volumes; a worktree renamed has volumes of its own.
  it("lists the other worktrees of the repository that hold the same project", () => {
    const root = tempRoot();
    const parent = tempRoot();
    gitIn(root, "init", "--quiet");
    gitIn(root, "config", "user.name", "Test");
    gitIn(root, "config", "user.email", "test@example.com");
    gitIn(root, "config", "commit.gpgSign", "false");
    gitIn(root, "config", "core.hooksPath", ".git/hooks");
    writePackage(root, "shop");
    gitIn(root, "add", "package.json");
    gitIn(root, "commit", "--quiet", "-m", "shop");
    const same = join(parent, "same");
    const renamed = join(parent, "renamed");
    gitIn(root, "worktree", "add", "--quiet", "--detach", same);
    gitIn(root, "worktree", "add", "--quiet", "--detach", renamed);
    writePackage(renamed, "other-shop");
    expect(otherCheckouts(root).map((path) => realpathSync(path))).toEqual([realpathSync(same)]);
    expect(otherCheckouts(same).map((path) => realpathSync(path))).toEqual([realpathSync(root)]);
    expect(otherCheckouts(root, "other-shop").map((path) => realpathSync(path))).toEqual([
      realpathSync(renamed),
    ]);
  });

  it("finds none outside a repository", () => {
    const root = tempRoot();
    writePackage(root, "shop");
    expect(otherCheckouts(root)).toEqual([]);
  });
});

describe("passwordsSource", () => {
  const never = () => {
    throw new Error("Docker is not asked when a docker/.env holds the passwords");
  };

  it("takes the docker/.env of this checkout, else that of another worktree", () => {
    const here = tempRoot();
    const other = tempRoot();
    writeEnv(other, "docker", "POSTGRES_PASSWORD=theirs\n");
    expect(passwordsSource([here, other], "shop", never)).toBe(other);
    writeEnv(here, "docker", "POSTGRES_PASSWORD=ours\n");
    expect(passwordsSource([here, other], "shop", never)).toBe(here);
  });

  it("makes new passwords for a project that has no volume yet", () => {
    expect(passwordsSource([tempRoot()], "shop", () => false)).toBeUndefined();
  });

  // The volume was initialized with passwords nobody holds any more: new ones lock the apps out.
  it("refuses when the Postgres volume exists and no docker/.env holds its passwords", () => {
    expect(() => passwordsSource([tempRoot()], "shop", () => true)).toThrow(
      "The volume shop_postgres-data exists",
    );
  });

  it("refuses when Docker does not say whether the volume exists", () => {
    expect(() => passwordsSource([tempRoot()], "shop", () => undefined)).toThrow(
      "Docker does not answer",
    );
  });
});

describe("hasPostgresVolume", () => {
  /** A docker first on the PATH that answers nothing for 10 s, as one that is starting. */
  function hangingDocker() {
    const bin = tempRoot();
    const wait = `"${process.execPath}" -e "setTimeout(() => {}, 10000)"`;
    if (process.platform === "win32") {
      writeFileSync(join(bin, "docker.cmd"), `@${wait}\n`);
    } else {
      writeFileSync(join(bin, "docker"), `#!/bin/sh\nexec ${wait}\n`, { mode: 0o755 });
    }
    // Windows spells it Path.
    const key = Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
    vi.stubEnv(key, `${bin}${delimiter}${process.env[key] ?? ""}`);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
  }

  // Without a timeout, pnpm bootstrap waited forever, before it printed anything.
  it("stops waiting for a Docker that does not answer", () => {
    hangingDocker();
    const start = Date.now();
    expect(hasPostgresVolume("shop", 500)).toBeUndefined();
    expect(Date.now() - start).toBeLessThan(5000);
  });
});
