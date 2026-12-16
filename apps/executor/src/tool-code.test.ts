import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { AppModule } from "#src/app.module";
import { configureApp } from "#src/app.setup";
import { runCommand } from "#src/command";
import { appEnv, ENV } from "#src/env";

// The code of the tool in a project, brought up to date (ADR 0030, K2): what the tool wrote last,
// what it writes now, and what the project made of it since, merged on a branch of its own.

const SECRET = "ab".repeat(32);
const ada = { name: "Ada", email: "ada@example.com" };
const tool = { name: "No-code tool", email: "nocode@localhost" };
const STARTER = "chore: starter monorepo";
const UPDATE = "chore: code of the tool";
const SHA = /^[0-9a-f]{40}$/;

let root: string;
let app: INestApplication;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "executor-tool-code-"));
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ENV)
    .useValue(
      appEnv({
        LOG_LEVEL: "silent",
        ISOLATE: "off",
        EXECUTOR_SECRET: SECRET,
        WORKSPACES_DIR: join(root, "workspaces"),
        ALLOW_FILE_REMOTES: "true",
      }),
    )
    .compile();
  app = configureApp(moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true }));
  await app.init();
});

afterAll(async () => {
  await app?.close();
  await rm(root, { recursive: true, force: true });
});

const api = (method: "get" | "post" | "put", path: string) =>
  request(app.getHttpServer())[method](path).set("Authorization", `Bearer ${SECRET}`);

async function inRepository(id: string, args: string[]) {
  const { stdout } = await runCommand(
    "git",
    [`--git-dir=${join(root, "workspaces", id, "repo.git")}`, ...args],
    { cwd: root, timeoutMs: 60_000 },
  );
  return stdout.toString().trim();
}

const text = (id: string, at: string, path: string) => inRepository(id, ["show", `${at}:${path}`]);

async function commit(
  id: string,
  files: Record<string, string | null>,
  { message = "Change", author = ada, branch = "main" } = {},
) {
  const { body: workspace } = await api("get", `/v1/projects/${id}/workspace`).expect(200);
  const parent =
    (workspace.branches as { name: string; head: string }[]).find((one) => one.name === branch)
      ?.head ?? null;
  const { body } = await api("post", `/v1/projects/${id}/commits`)
    .send({
      branch,
      parent,
      message,
      author,
      changes: Object.entries(files).map(([path, content]) => ({ path, content })),
    })
    .expect(201);
  return body.commit as string;
}

const lines = (...all: string[]) => `${all.join("\n")}\n`;

/** What the tool writes at each of its versions: shared code, and the model of an application. */
const shared = (version: number) => ({
  "README.md": lines("# Boutique", "", "Un projet."),
  "packages/workflow/src/engine.ts": lines("export const engine =", `  ${version};`),
  ...(version === 1 ? { "packages/workflow/src/old.ts": "export const old = 1;\n" } : {}),
  ...(version > 1 ? { "packages/workflow/src/new.ts": `export const added = ${version};\n` } : {}),
});
const model = (name: string, version: number) => ({
  [`apps/${name}/package.json`]: lines(
    "{",
    `  "name": "${name}",`,
    '  "private": true,',
    '  "type": "module",',
    '  "engine": {',
    `    "version": ${version}`,
    "  }",
    "}",
  ),
  [`apps/${name}/src/admin/admin.ts`]: lines("export const revision =", `  ${version};`),
  [`apps/${name}/src/app.module.ts`]: lines(
    "import a;",
    "import b;",
    "",
    "modules: [",
    "  A,",
    "  B,",
    "]",
    "",
    `// ${version}`,
  ),
});

async function project(files: Record<string, string> = { ...shared(1), ...model("api", 1) }) {
  const id = randomUUID();
  await api("put", `/v1/projects/${id}/workspace`).send({ defaultBranch: "main" }).expect(201);
  const starter = await commit(id, files, { message: STARTER, author: tool });
  return { id, starter };
}

const marks = { email: tool.email, subjects: [UPDATE, STARTER] };
const find = (id: string, branch = "main") =>
  api("post", `/v1/projects/${id}/tool-code/search`).send({ branch, ...marks });

const filesOf = (files: Record<string, string>) =>
  Object.entries(files).map(([path, content]) => ({ path, content }));

type Prepared = {
  head: string;
  base: string;
  update: string;
  files: { total: number; items: { path: string; status: string }[] };
  conflicts: { path: string; base: string; source: string; target: string; settles: boolean }[];
};

/** What bringing `main` to `version` of the tool does, for the applications it has. */
async function prepare(id: string, version: number, apps: string[], first = "api") {
  const { body: found } = await find(id).expect(200);
  const { body } = await api("post", `/v1/projects/${id}/tool-code`)
    .send({
      branch: "main",
      commit: found.commit,
      apps,
      files: filesOf(Object.assign(shared(version), ...apps.map((name) => model(name, version)))),
      model: { app: first, files: filesOf(model(first, version)) },
      message: UPDATE,
      baseMessage: "chore: code of the tool d'avant",
      author: tool,
    })
    .expect(200);
  return body as Prepared;
}

const apply = (
  id: string,
  { head, base, update }: Prepared,
  files: Record<string, unknown>[] = [],
  name = "outil/mise-a-jour",
) =>
  api("post", `/v1/projects/${id}/tool-code/branches`).send({
    branch: "main",
    name,
    label: "outil",
    head,
    base,
    update,
    files,
    message: "chore: update the code of the tool",
    author: ada,
  });

async function mergeInto(id: string, source: string, target: string) {
  const { body: compared } = await api("get", `/v1/projects/${id}/comparison`)
    .query({ source, target })
    .expect(200);
  await api("post", `/v1/projects/${id}/branch-merges`)
    .send({
      source,
      target,
      expected: { source: compared.source.head, target: compared.target.head },
      message: "Merge",
      author: ada,
    })
    .expect(201);
  return compared as { state: string };
}

const MODULE = "apps/api/src/app.module.ts";
const withOrders = (version: number) =>
  model("api", version)
    [MODULE]!.replace("import a;", "import orders;\nimport a;")
    .replace("  B,\n", "  B,\n  Orders,\n");

describe("the code of the tool, brought up to date (K2)", { timeout: 60_000 }, () => {
  it("finds the last commit where the tool wrote its code, and the applications it had there", async () => {
    const { id, starter } = await project();
    const head = await commit(id, { "apps/api/src/orders.ts": "orders\n" });
    expect((await find(id).expect(200)).body).toEqual({ head, commit: starter, apps: ["api"] });

    // A message anyone may write, in a repository the tool did not make.
    const other = randomUUID();
    await api("put", `/v1/projects/${other}/workspace`).send({ defaultBranch: "main" }).expect(201);
    await commit(other, { "a.ts": "a\n" }, { message: STARTER });
    expect((await find(other).expect(200)).body).toMatchObject({ commit: null, apps: [] });
  });

  it("says on its branch that the migration of main is missing, when it is (O1)", async () => {
    const { id } = await project();
    const head = await commit(id, {
      "package.json": JSON.stringify({ name: "essai", private: true }),
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "packages/db/package.json": JSON.stringify({
        name: "@repo/db",
        private: true,
        scripts: { "db:generate": "exit 1" },
      }),
    });
    const jobs = async (branch: string) =>
      (
        await api("get", `/v1/projects/${id}/jobs`)
          .query({ branch, kind: "migrations" })
          .expect(200)
      ).body.jobs;
    await api("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "migrations", branch: "main", message: "chore: migration", author: ada })
      .expect(202);
    await vi.waitFor(async () => expect((await jobs("main"))[0].status).toBe("failed"), {
      timeout: 30_000,
      interval: 200,
    });

    await apply(id, await prepare(id, 2, ["api"])).expect(201);

    expect(await jobs("outil/mise-a-jour")).toMatchObject([{ status: "failed", commit: head }]);
  });

  it("takes what the tool writes now, and keeps what the project changed", async () => {
    const { id } = await project();
    const head = await commit(id, {
      "apps/api/src/orders.ts": "orders\n",
      [MODULE]: withOrders(1),
      // The tool writes it as before: the project's own stays.
      "README.md": "# La boutique\n",
    });
    const prepared = await prepare(id, 2, ["api"]);
    expect(prepared).toEqual({
      head,
      base: expect.stringMatching(SHA),
      update: expect.stringMatching(SHA),
      files: {
        total: 6,
        items: [
          { path: "apps/api/package.json", status: "modified" },
          { path: "apps/api/src/admin/admin.ts", status: "modified" },
          { path: MODULE, status: "modified" },
          { path: "packages/workflow/src/engine.ts", status: "modified" },
          { path: "packages/workflow/src/new.ts", status: "added" },
          { path: "packages/workflow/src/old.ts", status: "deleted" },
        ],
      },
      conflicts: [],
    });

    // Nothing moved yet. Then a branch of its own, which main takes as any other.
    expect((await find(id).expect(200)).body.head).toBe(head);
    const { body: made } = await apply(id, prepared).expect(201);
    expect(made).toEqual({
      name: "outil/mise-a-jour",
      commit: expect.stringMatching(SHA),
      paths: prepared.files.items.map((file) => file.path),
      pushed: false,
    });
    expect((await mergeInto(id, "outil/mise-a-jour", "main")).state).toBe("fast_forward");
    expect(await text(id, "main", MODULE)).toBe(withOrders(2).trim());
    expect(await text(id, "main", "README.md")).toBe("# La boutique");
    expect(await text(id, "main", "apps/api/src/orders.ts")).toBe("orders");
    expect(await inRepository(id, ["log", "-1", "--format=%an|%s", "main"])).toBe(
      "Ada|chore: update the code of the tool",
    );

    // The next one starts from there: what the project wrote itself is no conflict.
    expect((await find(id).expect(200)).body.commit).toBe(prepared.update);
    const next = await prepare(id, 3, ["api"]);
    expect(next.conflicts).toEqual([]);
    expect(next.files.items.map((file) => file.path)).toEqual([
      "apps/api/package.json",
      "apps/api/src/admin/admin.ts",
      MODULE,
      "packages/workflow/src/engine.ts",
      "packages/workflow/src/new.ts",
    ]);
  });

  it("says there is nothing to take when the tool writes what it wrote", async () => {
    const { id } = await project();
    await commit(id, { [MODULE]: withOrders(1) });
    const prepared = await prepare(id, 1, ["api"]);
    expect(prepared).toMatchObject({ files: { total: 0, items: [] }, conflicts: [] });
    const { body } = await apply(id, prepared).expect(409);
    expect(body).toMatchObject({ code: "up_to_date" });
  });

  it("settles what both changed as it is chosen, and makes no branch while a file is left", async () => {
    const { id } = await project();
    const engine = "packages/workflow/src/engine.ts";
    const admin = "apps/api/src/admin/admin.ts";
    await commit(id, {
      [engine]: lines("export const engine =", "  mine;"),
      [admin]: null,
      "packages/workflow/src/old.ts": "export const old = mine;\n",
    });
    const prepared = await prepare(id, 2, ["api"]);
    expect(prepared.conflicts).toEqual([
      expect.objectContaining({ path: admin, source: "absent", target: "text", settles: true }),
      expect.objectContaining({ path: engine, source: "text", target: "text", settles: true }),
      expect.objectContaining({
        path: "packages/workflow/src/old.ts",
        source: "text",
        target: "absent",
        settles: true,
      }),
    ]);
    // Said once: not among the files it changes by itself.
    expect(prepared.files.items.map((file) => file.path)).toEqual([
      "apps/api/package.json",
      MODULE,
      "packages/workflow/src/new.ts",
    ]);

    const { body: texts } = await api("get", `/v1/projects/${id}/tool-code/conflict`)
      .query({
        head: prepared.head,
        base: prepared.base,
        update: prepared.update,
        path: engine,
        source: "main",
        target: "outil",
      })
      .expect(200);
    expect(texts).toEqual({
      path: engine,
      base: lines("export const engine =", "  1;"),
      source: lines("export const engine =", "  mine;"),
      target: lines("export const engine =", "  2;"),
      merged: lines(
        "export const engine =",
        "<<<<<<< main",
        "  mine;",
        "=======",
        "  2;",
        ">>>>>>> outil",
      ),
    });

    const { body: refused } = await apply(id, prepared, [{ path: engine, keep: "target" }]).expect(
      409,
    );
    expect(refused).toMatchObject({
      code: "merge_conflict",
      paths: [admin, "packages/workflow/src/old.ts"],
    });
    await find(id, "outil/mise-a-jour").expect(404);

    await apply(id, prepared, [
      { path: engine, content: "both\n" },
      { path: admin, keep: "target" },
      { path: "packages/workflow/src/old.ts", keep: "target" },
    ]).expect(201);
    const branch = "outil/mise-a-jour";
    expect(await text(id, branch, engine)).toBe("both");
    expect(await text(id, branch, admin)).toBe(model("api", 2)[admin]!.trim());
    await expect(text(id, branch, "packages/workflow/src/old.ts")).rejects.toThrow(/old\.ts/);
  });

  it("brings an application added since to what the tool writes, what it was given kept", async () => {
    const { id } = await project();
    const shop = model("shop", 1);
    const shopModule = "apps/shop/src/app.module.ts";
    // Given a module in the very commit that adds it, and a file of its own.
    await commit(id, {
      ...shop,
      [shopModule]: shop[shopModule]!.replace("  B,\n", "  B,\n  Orders,\n"),
      "apps/shop/src/orders.ts": "orders\n",
    });
    const prepared = await prepare(id, 2, ["api", "shop"]);
    expect(prepared.conflicts).toEqual([]);
    await apply(id, prepared).expect(201);
    const branch = "outil/mise-a-jour";
    expect(await text(id, branch, "apps/shop/package.json")).toBe(
      model("shop", 2)["apps/shop/package.json"]!.trim(),
    );
    expect(await text(id, branch, shopModule)).toBe(
      model("shop", 2)[shopModule]!.replace("  B,\n", "  B,\n  Orders,\n").trim(),
    );
    expect(await text(id, branch, "apps/shop/src/orders.ts")).toBe("orders");
    // The next one finds the application in what the tool wrote.
    await mergeInto(id, branch, "main");
    expect((await find(id).expect(200)).body.apps).toEqual(["api", "shop"]);
    expect((await prepare(id, 3, ["api", "shop"])).conflicts).toEqual([]);
  });

  it("does not bring back an application deleted since, nor a file the tool leaves as it was", async () => {
    const { id } = await project();
    await commit(id, model("shop", 1));
    await commit(id, {
      ...Object.fromEntries(Object.keys(model("api", 1)).map((path) => [path, null])),
      "README.md": null,
    });
    // The application of the starter is gone: the other is still worked out from it.
    const prepared = await prepare(id, 2, ["shop"], "api");
    expect(prepared.conflicts).toEqual([]);
    expect(prepared.files.items.map((file) => file.path)).toEqual([
      "apps/shop/package.json",
      "apps/shop/src/admin/admin.ts",
      "apps/shop/src/app.module.ts",
      "packages/workflow/src/engine.ts",
      "packages/workflow/src/new.ts",
      "packages/workflow/src/old.ts",
    ]);
  });

  it("makes no branch from a head that moved, nor over a branch that is there", async () => {
    const { id } = await project();
    const prepared = await prepare(id, 2, ["api"]);
    await apply(id, prepared).expect(201);
    const { body: taken } = await apply(id, prepared).expect(409);
    expect(taken).toMatchObject({ code: "branch_exists" });
    await commit(id, { "a.ts": "a\n" });
    const { body: moved } = await apply(id, prepared, [], "other").expect(409);
    expect(moved).toMatchObject({ code: "branch_moved" });
  });
});
