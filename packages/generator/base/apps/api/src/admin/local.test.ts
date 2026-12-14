import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { branchOf, commitOf } from "#src/admin/local";
import { ADMIN_TEST_KEY, asAdmin, startApp } from "#src/testing";

describe("the branch Local runs", () => {
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "local-branch-"));
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("is the branch checked out where the app runs, from any folder under the repository", async () => {
    const repository = join(root, "repository");
    await mkdir(join(repository, ".git"), { recursive: true });
    await mkdir(join(repository, "apps", "api"), { recursive: true });
    await writeFile(join(repository, ".git", "HEAD"), "ref: refs/heads/feature/notify\n");
    expect(await branchOf(join(repository, "apps", "api"))).toBe("feature/notify");
  });

  it("follows a worktree to its git folder, and says none for a commit checked out", async () => {
    const gitDir = join(root, "main", ".git", "worktrees", "other");
    await mkdir(gitDir, { recursive: true });
    await writeFile(join(gitDir, "HEAD"), "ref: refs/heads/dev\n");
    const worktree = join(root, "other");
    await mkdir(worktree, { recursive: true });
    await writeFile(join(worktree, ".git"), `gitdir: ${gitDir}\n`);
    expect(await branchOf(worktree)).toBe("dev");

    await writeFile(join(gitDir, "HEAD"), `${"a".repeat(40)}\n`);
    expect(await branchOf(worktree)).toBeNull();
  });
});

describe("the commit Local runs", () => {
  let root: string;
  const sha = (digit: string) => digit.repeat(40);

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "local-commit-"));
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("is the commit of the branch checked out, loose or packed, or the commit checked out", async () => {
    const repository = join(root, "repository");
    const git = join(repository, ".git");
    await mkdir(join(git, "refs", "heads", "feature"), { recursive: true });
    await mkdir(join(repository, "apps", "api"), { recursive: true });
    await writeFile(join(git, "HEAD"), "ref: refs/heads/feature/notify\n");
    await writeFile(join(git, "refs", "heads", "feature", "notify"), `${sha("a")}\n`);
    expect(await commitOf(join(repository, "apps", "api"))).toBe(sha("a"));

    // Packed by git gc: the loose file is gone, the line is in packed-refs.
    await rm(join(git, "refs", "heads", "feature", "notify"));
    await writeFile(
      join(git, "packed-refs"),
      `# pack-refs with: peeled fully-peeled sorted\n${sha("b")} refs/heads/feature/notify\n${sha("c")} refs/heads/main\n`,
    );
    expect(await commitOf(repository)).toBe(sha("b"));

    await writeFile(join(git, "HEAD"), `${sha("d")}\n`);
    expect(await commitOf(repository)).toBe(sha("d"));
  });

  it("reads the branch of a worktree in the common git folder, and says none outside a repository", async () => {
    const common = join(root, "main", ".git");
    const gitDir = join(common, "worktrees", "other");
    await mkdir(gitDir, { recursive: true });
    await mkdir(join(common, "refs", "heads"), { recursive: true });
    await writeFile(join(gitDir, "HEAD"), "ref: refs/heads/dev\n");
    await writeFile(join(gitDir, "commondir"), "../..\n");
    await writeFile(join(common, "refs", "heads", "dev"), `${sha("e")}\n`);
    const worktree = join(root, "other");
    await mkdir(worktree, { recursive: true });
    await writeFile(join(worktree, ".git"), `gitdir: ${gitDir}\n`);
    expect(await commitOf(worktree)).toBe(sha("e"));

    // A branch with no commit yet: none.
    await writeFile(join(gitDir, "HEAD"), "ref: refs/heads/fresh\n");
    expect(await commitOf(worktree)).toBeNull();
    expect(await commitOf(tmpdir())).toBeNull();
  });
});

describe("the admin API read from a browser, in development", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await startApp({ env: { ADMIN_API_KEY: ADMIN_TEST_KEY } });
  });

  afterAll(async () => {
    await app.close();
  });

  it("answers a page of any site, which still needs the key", async () => {
    const { headers } = await asAdmin(app, "get", "/admin/v1/meta")
      .set("Origin", "https://outil.example.fr")
      .expect(200);
    expect(headers["access-control-allow-origin"]).toBe("*");
    expect(headers["access-control-allow-credentials"]).toBeUndefined();
    await request(app.getHttpServer())
      .get("/admin/v1/meta")
      .set("Origin", "https://outil.example.fr")
      .expect(401);
  });

  it("tells Chrome that a page may reach this machine, before it asks", async () => {
    const { headers } = await request(app.getHttpServer())
      .options("/admin/v1/runs")
      .set("Origin", "https://outil.example.fr")
      .set("Access-Control-Request-Method", "GET")
      .set("Access-Control-Request-Headers", "authorization")
      .set("Access-Control-Request-Private-Network", "true")
      .expect(204);
    expect(headers).toMatchObject({
      "access-control-allow-origin": "*",
      // The writes of the test mode and of the data.
      "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE",
      "access-control-allow-headers": "authorization, content-type",
      "access-control-allow-private-network": "true",
    });
  });

  it("answers nothing more to a page of another site on the routes of the app", async () => {
    const { headers } = await request(app.getHttpServer())
      .get("/health")
      .set("Origin", "https://outil.example.fr");
    expect(headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("the admin API in production", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await startApp({ env: { ADMIN_API_KEY: ADMIN_TEST_KEY, NODE_ENV: "production" } });
  });

  afterAll(async () => {
    await app.close();
  });

  it("answers no page of another site, and says no branch", async () => {
    const { headers, body } = await asAdmin(app, "get", "/admin/v1/meta")
      .set("Origin", "https://outil.example.fr")
      .expect(200);
    expect(headers["access-control-allow-origin"]).toBeUndefined();
    expect(body.branch).toBeNull();
  });
});
