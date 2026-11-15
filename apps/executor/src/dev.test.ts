import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import { Redis } from "ioredis";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { AppModule } from "#src/app.module";
import { configureApp } from "#src/app.setup";
import { DevBackends, valkeyRules } from "#src/dev-backends";
import { DevProcess } from "#src/dev-process";
import { allocatePorts, type DevConfig, DevStore } from "#src/dev-store";
import { appEnv, ENV } from "#src/env";
import { projectUser } from "#src/isolation";
import { InvalidRequest } from "#src/names";

const SECRET = "cd".repeat(32);
const author = { name: "Ada", email: "ada@example.com" };
const DATABASE_URL = process.env.DEV_DATABASE_URL;
const VALKEY_URL = process.env.DEV_VALKEY_URL;
/** Postgres and Valkey of docker/compose.yaml, which pnpm bootstrap names in .env. */
const services = Boolean(DATABASE_URL && VALKEY_URL);

let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "executor-dev-"));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("allocatePorts", () => {
  const range = { first: 4100, last: 4103 };

  it("keeps the port of an application, and gives a new one the lowest free", () => {
    const current = [{ id: "api", adminKey: "k", port: 4101 }];
    const ports = allocatePorts(["api", "shipping"], current, new Set([4100]), range);
    expect(Object.fromEntries(ports)).toEqual({ api: 4101, shipping: 4102 });
  });

  it("frees the port of an application that is gone", () => {
    const current = [{ id: "old", adminKey: "k", port: 4100 }];
    expect(Object.fromEntries(allocatePorts(["api"], current, new Set(), range))).toEqual({
      api: 4100,
    });
  });

  it("refuses when the range is full", () => {
    expect(() => allocatePorts(["a", "b"], [], new Set([4100, 4101, 4102]), range)).toThrow(
      InvalidRequest,
    );
  });
});

describe("DevStore", () => {
  const config: DevConfig = {
    branch: "dev",
    apps: [{ id: "api", adminKey: "k".repeat(32), port: 4100 }],
    databasePassword: "1".repeat(48),
    valkeyPassword: "2".repeat(48),
    slot: null,
    commit: null,
  };

  it("keeps a configuration per project, which root alone reads", async () => {
    const store = new DevStore(join(root, "store"));
    const id = randomUUID();
    expect(await store.read(id)).toBeUndefined();
    await store.write(id, config);
    expect(await store.read(id)).toEqual(config);
    expect(await store.list()).toEqual([{ projectId: id, config }]);
    if (process.platform !== "win32") {
      expect((await stat(join(root, "store", ".dev", `${id}.json`))).mode & 0o777).toBe(0o600);
      expect((await stat(join(root, "store", ".dev"))).mode & 0o777).toBe(0o700);
    }
    await store.remove(id);
    expect(await store.list()).toEqual([]);
  });

  it("refuses what is not a project id", async () => {
    const store = new DevStore(join(root, "store"));
    await expect(store.read("../secrets")).rejects.toThrow(InvalidRequest);
  });
});

describe("valkeyRules", () => {
  it("keeps a project to the keys and channels of its prefix, without dangerous commands", () => {
    expect(valkeyRules("p_0123", "secret")).toEqual([
      "reset",
      "on",
      ">secret",
      "~p_0123:*",
      "&p_0123:*",
      "+@all",
      "-@dangerous",
      "+info",
      "+client|setname",
      "+client|getname",
      "+client|id",
    ]);
  });
});

describe("DevProcess", () => {
  const timing = { first: 20, max: 80, stable: 10_000 };
  const node = (script: string) => ({
    command: process.execPath,
    args: ["-e", script],
    cwd: root,
    env: { PATH: process.env.PATH ?? "" },
  });

  it("starts again an application that stops, and keeps the end of what it wrote", async () => {
    const app = new DevProcess(node('console.log("up"); process.exit(2)'), timing);
    app.start();
    await vi.waitFor(() => expect(app.current.restarts).toBeGreaterThanOrEqual(2), {
      timeout: 5_000,
    });
    await app.stop(1_000);
    expect(app.current.status).toBe("stopped");
    expect(app.current.output).toContain("up");
    expect(app.current.output).toContain("[Stopped: exit code 2. Starting again in 0.02 s]");
  });

  it("stops for good: no start after its stop", async () => {
    const app = new DevProcess(node("setInterval(() => {}, 1000)"), timing);
    app.start();
    expect(app.current.status).toBe("running");
    await app.stop(2_000);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(app.current).toMatchObject({ status: "stopped", restarts: 0 });
  });
});

/**
 * A role as the image gives the executor (apps/supervisor): it makes roles and databases, and is
 * no superuser. Made with the superuser of development, once per run of the tests.
 */
async function executorRole() {
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  const role = `nocode_executor_${randomUUID().slice(0, 8)}`;
  const password = "e".repeat(48);
  try {
    await admin.query(`CREATE ROLE ${role} LOGIN CREATEDB CREATEROLE PASSWORD '${password}'`);
    await admin.query(`GRANT CONNECT ON DATABASE postgres TO ${role}`);
  } finally {
    await admin.end();
  }
  const url = new URL(DATABASE_URL ?? "");
  url.username = role;
  url.password = password;
  return { role, url: url.toString() };
}

async function dropRole(role: string) {
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  try {
    await admin.query(`REVOKE CONNECT ON DATABASE postgres FROM ${role}`);
    await admin.query(`DROP ROLE IF EXISTS ${role}`);
  } finally {
    await admin.end();
  }
}

describe.skipIf(!services)("the bases of Dev", () => {
  let backends: DevBackends;
  let executor: { role: string; url: string };
  const name = projectUser(randomUUID());
  const other = projectUser(randomUUID());
  const passwords = { database: "a".repeat(48), valkey: "b".repeat(48) };

  async function connect(url: string) {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    return client;
  }

  function valkey(url: string) {
    const client = new Redis(url, {
      lazyConnect: true,
      maxRetriesPerRequest: 0,
      enableReadyCheck: false,
    });
    // The refusals are what the tests look at: not an unhandled error.
    client.on("error", () => {});
    return client;
  }

  beforeAll(async () => {
    executor = await executorRole();
    backends = new DevBackends(executor.url, VALKEY_URL);
    await backends.ensure(name, passwords);
    await backends.ensure(other, { database: "c".repeat(48), valkey: "d".repeat(48) });
  });

  afterAll(async () => {
    await backends.drop(name);
    await backends.drop(other);
    await dropRole(executor.role);
  });

  it("makes them again with the executor's own role, which is no superuser", async () => {
    // As at each deploy and each start of the executor: the role and the database exist.
    await backends.ensure(name, passwords);
    const client = await connect(backends.databaseUrlFor(name, passwords.database));
    try {
      const { rows } = await client.query(
        "SELECT rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = current_user",
      );
      expect(rows[0]).toEqual({ rolsuper: false, rolcreaterole: false, rolcreatedb: false });
    } finally {
      await client.end();
    }
  });

  it("gives a project its own database, which its role owns", async () => {
    const client = await connect(backends.databaseUrlFor(name, passwords.database));
    try {
      await client.query("CREATE TABLE notes (body text)");
      await client.query("INSERT INTO notes VALUES ('hello')");
      expect((await client.query("SELECT current_database() AS db")).rows[0].db).toBe(name);
      // It makes no role, and no database.
      await expect(client.query("CREATE ROLE intruder")).rejects.toThrow(/permission denied/);
      await expect(client.query("CREATE DATABASE intruder")).rejects.toThrow(/permission denied/);
    } finally {
      await client.end();
    }
  });

  it("keeps the role of a project out of another project's database", async () => {
    const url = new URL(backends.databaseUrlFor(name, passwords.database));
    url.pathname = `/${other}`;
    await expect(connect(url.toString())).rejects.toThrow(/permission denied/);
  });

  it("keeps the Valkey user of a project to the keys of its prefix", async () => {
    const client = valkey(backends.valkeyUrlFor(name, passwords.valkey));
    try {
      await client.connect();
      await client.set(`${name}:greeting`, "hello");
      expect(await client.get(`${name}:greeting`)).toBe("hello");
      await expect(client.set(`${other}:greeting`, "hello")).rejects.toThrow(/NOPERM/);
      await expect(client.flushall()).rejects.toThrow(/NOPERM/);
      await expect(client.keys("*")).rejects.toThrow(/NOPERM/);
      // What BullMQ asks when it connects.
      expect(await client.info("server")).toContain("redis_version");
      await client.client("SETNAME", "worker");
    } finally {
      client.disconnect();
    }
  });

  it("sets the passwords again: an old one opens nothing", async () => {
    await backends.ensure(name, { database: "e".repeat(48), valkey: "f".repeat(48) });
    try {
      await expect(connect(backends.databaseUrlFor(name, passwords.database))).rejects.toThrow(
        /password authentication failed/,
      );
      const client = valkey(backends.valkeyUrlFor(name, passwords.valkey));
      await expect(client.connect()).rejects.toThrow();
      client.disconnect();
    } finally {
      await backends.ensure(name, passwords);
    }
  });

  it("removes the database, the role, the user and the keys of a project", async () => {
    const gone = projectUser(randomUUID());
    await backends.ensure(gone, passwords);
    const client = valkey(backends.valkeyUrlFor(gone, passwords.valkey));
    await client.connect();
    await client.set(`${gone}:left`, "x");
    client.disconnect();
    await backends.drop(gone);
    await expect(connect(backends.databaseUrlFor(gone, passwords.database))).rejects.toThrow();
    const admin = valkey(VALKEY_URL ?? "");
    try {
      await admin.connect();
      expect(await admin.exists(`${gone}:left`)).toBe(0);
      expect(await admin.call("ACL", "LIST")).not.toContainEqual(expect.stringContaining(gone));
    } finally {
      admin.disconnect();
    }
  });
});

describe.skipIf(!services)("the Dev of a project", { timeout: 60_000 }, () => {
  let app: INestApplication;
  const call = (method: "get" | "put" | "delete", path: string) =>
    request(app.getHttpServer())[method](path).set("Authorization", `Bearer ${SECRET}`);
  const adminKey = "k".repeat(64);

  /**
   * A project with one application and no dependency: its build copies its source to dist,
   * unless state.txt says otherwise. It answers with what Dev gave it.
   */
  const files = (version: string, state = "ok") => ({
    "package.json": JSON.stringify({
      name: "essai",
      private: true,
      scripts: { turbo: "node build.cjs" },
    }),
    "build.cjs":
      'const fs = require("node:fs");\n' +
      'if (fs.readFileSync("state.txt", "utf8").trim() !== "ok") {\n' +
      '  console.error("La construction échoue"); process.exit(1);\n' +
      "}\n" +
      'fs.mkdirSync("apps/api/dist", { recursive: true });\n' +
      'fs.copyFileSync("apps/api/src/main.js", "apps/api/dist/main.js");\n',
    "state.txt": `${state}\n`,
    "apps/api/src/main.js":
      'const { createServer } = require("node:http");\n' +
      "createServer((request, response) => {\n" +
      '  if (request.url === "/crash") process.exit(3);\n' +
      "  response.end(JSON.stringify({\n" +
      `    version: ${JSON.stringify(version)},\n` +
      "    prefix: process.env.VALKEY_PREFIX,\n" +
      "    key: process.env.ADMIN_API_KEY,\n" +
      "    database: new URL(process.env.DATABASE_URL).username,\n" +
      "    environment: process.env.NODE_ENV,\n" +
      "  }));\n" +
      "}).listen(Number(process.env.PORT));\n",
  });

  async function commit(id: string, branch: string, parent: string | null, changes: object) {
    const response = await request(app.getHttpServer())
      .post(`/v1/projects/${id}/commits`)
      .set("Authorization", `Bearer ${SECRET}`)
      .send({
        branch,
        parent,
        message: "Change",
        author,
        changes: Object.entries(changes).map(([path, content]) => ({ path, content })),
      })
      .expect(201);
    return response.body.commit as string;
  }

  async function project() {
    const id = randomUUID();
    await call("put", `/v1/projects/${id}/workspace`).send({ defaultBranch: "dev" }).expect(201);
    const head = await commit(id, "dev", null, files("v1"));
    return { id, head };
  }

  async function ended(id: string, jobId: string) {
    for (let attempt = 0; attempt < 1200; attempt += 1) {
      const { body } = await call("get", `/v1/projects/${id}/jobs/${jobId}`).expect(200);
      if (body.status === "passed" || body.status === "failed") return body;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("The job did not end");
  }

  async function answer(port: number, path = "/") {
    return (await fetch(`http://127.0.0.1:${port}${path}`)).json() as Promise<{
      version: string;
      prefix: string;
      key: string;
      database: string;
      environment: string;
    }>;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENV)
      .useValue(
        appEnv({
          LOG_LEVEL: "silent",
          ISOLATE: "off",
          EXECUTOR_SECRET: SECRET,
          WORKSPACES_DIR: join(root, "dev"),
          PNPM: process.env.npm_execpath ?? "pnpm",
          DEV_DATABASE_URL: DATABASE_URL ?? "",
          DEV_VALKEY_URL: VALKEY_URL ?? "",
          DEV_PORTS: "4600-4699",
          DEV_START_TIMEOUT_MS: "20000",
        }),
      )
      .compile();
    app = configureApp(
      moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true }),
    );
    app.enableShutdownHooks();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it("builds the branch, makes its bases, and starts each application with what it needs", async () => {
    const { id, head } = await project();
    try {
      const { body } = await call("put", `/v1/projects/${id}/dev`)
        .send({ branch: "dev", apps: [{ id: "api", adminKey }] })
        .expect(202);
      expect(body.apps).toEqual([{ id: "api", port: expect.any(Number) }]);
      const port = body.apps[0].port as number;
      expect(port).toBeGreaterThanOrEqual(4600);
      const job = await ended(id, body.job.id);
      expect(job.steps.map((step: { name: string; status: string }) => step.status)).toEqual([
        "passed",
        "passed",
        "passed",
        "passed",
        "passed",
      ]);
      expect(job.kind).toBe("dev");
      expect(job.commit).toBe(head);
      expect(await answer(port)).toEqual({
        version: "v1",
        prefix: projectUser(id),
        key: adminKey,
        database: projectUser(id),
        environment: "production",
      });
      const { body: dev } = await call("get", `/v1/projects/${id}/dev`).expect(200);
      expect(dev).toMatchObject({ branch: "dev", commit: head, deployedAt: expect.any(String) });
      expect(dev.apps).toEqual([
        expect.objectContaining({ id: "api", port, status: "running", restarts: 0 }),
      ]);
      // Neither the key nor the passwords leave the executor.
      expect(JSON.stringify(dev)).not.toContain(adminKey);
      // Only the checks of a branch, when asked.
      const { body: checks } = await call("get", `/v1/projects/${id}/jobs?kind=checks`).expect(200);
      expect(checks.jobs).toEqual([]);
    } finally {
      await call("delete", `/v1/projects/${id}/dev`).expect(204);
    }
  });

  it("deploys the next commit in the other folder, and keeps the old one when a build fails", async () => {
    const { id, head } = await project();
    try {
      const deploy = async () => {
        const { body } = await call("put", `/v1/projects/${id}/dev`)
          .send({ branch: "dev", apps: [{ id: "api", adminKey }] })
          .expect(202);
        return { port: body.apps[0].port as number, job: await ended(id, body.job.id) };
      };
      const first = await deploy();
      expect(first.job.status).toBe("passed");

      const second = await commit(id, "dev", head, files("v2"));
      const next = await deploy();
      expect(next.job.status).toBe("passed");
      expect(next.port).toBe(first.port);
      expect((await answer(next.port)).version).toBe("v2");

      await commit(id, "dev", second, files("v3", "broken"));
      const failed = await deploy();
      expect(failed.job.status).toBe("failed");
      expect(failed.job.steps[2]).toMatchObject({ name: "build", status: "failed" });
      expect(failed.job.steps[2].output).toContain("La construction échoue");
      // Still the last one that built.
      expect((await answer(next.port)).version).toBe("v2");
      const { body: dev } = await call("get", `/v1/projects/${id}/dev`).expect(200);
      expect(dev.commit).toBe(second);
    } finally {
      await call("delete", `/v1/projects/${id}/dev`).expect(204);
    }
  });

  it("starts again an application that stops, and stops it with its Dev", async () => {
    const { id } = await project();
    const { body } = await call("put", `/v1/projects/${id}/dev`)
      .send({ branch: "dev", apps: [{ id: "api", adminKey }] })
      .expect(202);
    const port = body.apps[0].port as number;
    await ended(id, body.job.id);
    await fetch(`http://127.0.0.1:${port}/crash`).catch(() => undefined);
    await vi.waitFor(
      async () => {
        const { body: dev } = await call("get", `/v1/projects/${id}/dev`).expect(200);
        expect(dev.apps[0]).toMatchObject({ status: "running", restarts: 1 });
        expect((await answer(port)).version).toBe("v1");
      },
      { timeout: 10_000, interval: 200 },
    );
    await call("delete", `/v1/projects/${id}/dev`).expect(204);
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();
    await call("get", `/v1/projects/${id}/dev`).expect(404);
    // Its database went with it.
    const backends = new DevBackends(DATABASE_URL, VALKEY_URL);
    const client = new pg.Client({
      connectionString: backends.databaseUrlFor(projectUser(id), "x".repeat(48)),
    });
    await expect(client.connect()).rejects.toThrow();
  });

  it("refuses an application that is not a folder name, or twice the same", async () => {
    const { id } = await project();
    await call("put", `/v1/projects/${id}/dev`)
      .send({ branch: "dev", apps: [{ id: "../api", adminKey }] })
      .expect(400);
    await call("put", `/v1/projects/${id}/dev`)
      .send({
        branch: "dev",
        apps: [
          { id: "api", adminKey },
          { id: "api", adminKey },
        ],
      })
      .expect(400);
    await call("put", `/v1/projects/${id}/dev`)
      .send({ branch: "dev", apps: [{ id: "api", adminKey: "short" }] })
      .expect(400);
  });

  it("makes its branch from the default one when the repository lacks it", async () => {
    const id = randomUUID();
    await call("put", `/v1/projects/${id}/workspace`).send({ defaultBranch: "main" }).expect(201);
    await commit(id, "main", null, files("v1"));
    try {
      const { body } = await call("put", `/v1/projects/${id}/dev`)
        .send({ branch: "dev", apps: [{ id: "api", adminKey }] })
        .expect(202);
      const job = await ended(id, body.job.id);
      expect(job.status).toBe("passed");
      const { body: workspace } = await call("get", `/v1/projects/${id}/workspace`).expect(200);
      const heads = Object.fromEntries(
        workspace.branches.map((branch: { name: string; head: string }) => [
          branch.name,
          branch.head,
        ]),
      );
      expect(heads.dev).toBe(heads.main);
      expect(job.commit).toBe(heads.main);
    } finally {
      await call("delete", `/v1/projects/${id}/dev`).expect(204);
    }
  });

  it("keeps the keys and passwords in a file root alone reads", async () => {
    const { id } = await project();
    try {
      await call("put", `/v1/projects/${id}/dev`)
        .send({ branch: "dev", apps: [{ id: "api", adminKey }] })
        .expect(202);
      const saved = await readFile(join(root, "dev", ".dev", `${id}.json`), "utf8");
      expect(saved).toContain(adminKey);
    } finally {
      await call("delete", `/v1/projects/${id}/dev`).expect(204);
    }
  });
});

describe("the migrations of a project", { timeout: 60_000 }, () => {
  let app: INestApplication;
  const call = (method: "get" | "post" | "put", path: string) =>
    request(app.getHttpServer())[method](path).set("Authorization", `Bearer ${SECRET}`);

  /**
   * A workspace whose @repo/db writes a migration as drizzle-kit does: a folder per migration,
   * named after `--name`, the same content for the same schema.
   */
  const files = (schema: string) => ({
    "package.json": JSON.stringify({ name: "essai", private: true }),
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
    "packages/db/package.json": JSON.stringify({
      name: "@repo/db",
      private: true,
      scripts: { "db:generate": "node generate.cjs" },
    }),
    "packages/db/schema.txt": `${schema}\n`,
    "packages/db/generate.cjs":
      'const fs = require("node:fs");\n' +
      'if (!process.env.DATABASE_URL) { console.error("DATABASE_URL"); process.exit(1); }\n' +
      'const schema = fs.readFileSync("schema.txt", "utf8").trim();\n' +
      'const name = process.argv.includes("--name") ? process.argv[process.argv.indexOf("--name") + 1] : "auto";\n' +
      'const done = fs.existsSync("migrations") ? fs.readdirSync("migrations") : [];\n' +
      'if (done.some((folder) => fs.readFileSync(`migrations/${folder}/migration.sql`, "utf8").includes(schema))) {\n' +
      '  console.log("No schema changes"); process.exit(0);\n' +
      "}\n" +
      "const folder = `migrations/000${done.length + 1}_${name}`;\n" +
      "fs.mkdirSync(folder, { recursive: true });\n" +
      "fs.writeFileSync(`${folder}/migration.sql`, `CREATE TABLE ${schema};\\n`);\n" +
      'fs.writeFileSync(`${folder}/snapshot.json`, JSON.stringify({ schema }) + "\\n");\n',
  });

  async function project() {
    const id = randomUUID();
    await call("put", `/v1/projects/${id}/workspace`).send({ defaultBranch: "main" }).expect(201);
    const { body } = await call("post", `/v1/projects/${id}/commits`)
      .send({
        branch: "main",
        parent: null,
        message: "chore: monorepo de départ",
        author,
        changes: Object.entries(files("notes")).map(([path, content]) => ({ path, content })),
      })
      .expect(201);
    return { id, head: body.commit as string };
  }

  async function ended(id: string, jobId: string) {
    for (let attempt = 0; attempt < 1200; attempt += 1) {
      const { body } = await call("get", `/v1/projects/${id}/jobs/${jobId}`).expect(200);
      if (body.status === "passed" || body.status === "failed") return body;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("The job did not end");
  }

  const migrations = (id: string, name?: string) =>
    call("post", `/v1/projects/${id}/jobs`)
      .send({
        kind: "migrations",
        branch: "main",
        ...(name ? { name } : {}),
        message: "chore: première migration",
        author: { name: "Outil", email: "outil@nocode.local" },
      })
      .expect(202);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENV)
      .useValue(
        appEnv({
          LOG_LEVEL: "silent",
          ISOLATE: "off",
          EXECUTOR_SECRET: SECRET,
          WORKSPACES_DIR: join(root, "migrations"),
          PNPM: process.env.npm_execpath ?? "pnpm",
        }),
      )
      .compile();
    app = configureApp(
      moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it("writes the first migration with the project's own tool, and commits it on the branch", async () => {
    const { id, head } = await project();
    const { body } = await migrations(id, "init");
    expect(body).toMatchObject({ kind: "migrations", branch: "main" });
    const job = await ended(id, body.id);
    expect(
      job.steps.map((step: { name: string; status: string }) => [step.name, step.status]),
    ).toEqual([
      ["checkout", "passed"],
      ["install", "passed"],
      ["generate", "passed"],
      ["commit", "passed"],
    ]);
    expect(job.steps[3].output).toContain("packages/db/migrations/0001_init/migration.sql");
    const { body: workspace } = await call("get", `/v1/projects/${id}/workspace`).expect(200);
    const main = workspace.branches.find((branch: { name: string }) => branch.name === "main");
    expect(main.head).not.toBe(head);
    const { body: file } = await call("get", `/v1/projects/${id}/file`)
      .query({ branch: "main", path: "packages/db/migrations/0001_init/migration.sql" })
      .expect(200);
    expect(file.content).toBe("CREATE TABLE notes;\n");
    // The checks of the branch do not show it.
    const { body: checks } = await call("get", `/v1/projects/${id}/jobs?kind=checks`).expect(200);
    expect(checks.jobs).toEqual([]);
  });

  it("commits nothing when the migrations are already there", async () => {
    const { id } = await project();
    await ended(id, (await migrations(id, "init")).body.id);
    const { body: before } = await call("get", `/v1/projects/${id}/workspace`).expect(200);
    const again = await ended(id, (await migrations(id)).body.id);
    expect(again.status).toBe("passed");
    expect(again.steps[3].output).toBe("No new migration\n");
    const { body: after } = await call("get", `/v1/projects/${id}/workspace`).expect(200);
    expect(after.branches).toEqual(before.branches);
  });

  it("refuses a name drizzle-kit would not take, and a branch that is not there", async () => {
    const { id } = await project();
    await call("post", `/v1/projects/${id}/jobs`)
      .send({
        kind: "migrations",
        branch: "main",
        name: "../init",
        message: "m",
        author: { name: "Outil", email: "outil@nocode.local" },
      })
      .expect(400);
    await call("post", `/v1/projects/${id}/jobs`)
      .send({
        kind: "migrations",
        branch: "missing",
        message: "m",
        author: { name: "Outil", email: "outil@nocode.local" },
      })
      .expect(404);
  });
});

describe("Dev without its bases", () => {
  it("answers 503, and says why", async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENV)
      .useValue(
        appEnv({
          LOG_LEVEL: "silent",
          ISOLATE: "off",
          EXECUTOR_SECRET: SECRET,
          WORKSPACES_DIR: join(root, "none"),
        }),
      )
      .compile();
    const none = configureApp(
      moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true }),
    );
    await none.init();
    try {
      const id = randomUUID();
      await request(none.getHttpServer())
        .put(`/v1/projects/${id}/workspace`)
        .set("Authorization", `Bearer ${SECRET}`)
        .send({ defaultBranch: "dev" })
        .expect(201);
      const { body } = await request(none.getHttpServer())
        .put(`/v1/projects/${id}/dev`)
        .set("Authorization", `Bearer ${SECRET}`)
        .send({ branch: "dev", apps: [] })
        .expect(503);
      expect(body.code).toBe("dev_unavailable");
    } finally {
      await none.close();
    }
  });
});
