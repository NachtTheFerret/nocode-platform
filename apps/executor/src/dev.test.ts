import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import { Redis } from "ioredis";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

import { AppModule } from "#src/app.module";
import { configureApp } from "#src/app.setup";
import { DevBackends, valkeyRules } from "#src/dev-backends";
import { DevProcess, memoryOf } from "#src/dev-process";
import { allocatePorts, type DevConfig, DevStore } from "#src/dev-store";
import { appEnv, ENV } from "#src/env";
import { projectUser } from "#src/isolation";
import { InvalidRequest } from "#src/names";
import { WorkspacesService } from "#src/workspaces.service";

const SECRET = "cd".repeat(32);
const author = { name: "Ada", email: "ada@example.com" };
const DATABASE_URL = process.env.DEV_DATABASE_URL;
const VALKEY_URL = process.env.DEV_VALKEY_URL;
/**
 * Postgres and Valkey of docker/compose.yaml, which pnpm bootstrap names in .env. Without them
 * the tests of Dev fail, saying why: skipped, they would leave green a check that ran none of them.
 */
function needServices() {
  if (!DATABASE_URL || !VALKEY_URL) {
    throw new Error(
      "The tests of Dev need DEV_DATABASE_URL and DEV_VALKEY_URL: run pnpm bootstrap, which names them in apps/executor/.env",
    );
  }
}

let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "executor-dev-"));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A port of this machine that nothing listens on. */
async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** What fetch throws for a port that nothing listens on: the connection is refused. */
const REFUSED = expect.objectContaining({
  message: "fetch failed",
  cause: expect.objectContaining({ code: "ECONNREFUSED" }),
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

  it("lists the others when a file cannot be read, and says which", async () => {
    const store = new DevStore(join(root, "corrupt"));
    const [good, bad] = [randomUUID(), randomUUID()];
    await store.write(good, config);
    await store.write(bad, config);
    await writeFile(join(root, "corrupt", ".dev", `${bad}.json`), "{ not json");
    const unreadable: string[] = [];
    expect(await store.list((projectId) => unreadable.push(projectId))).toEqual([
      { projectId: good, config },
    ]);
    expect(unreadable).toEqual([bad]);
  });

  // Windows refuses two renames onto one file at once; the store's lock keeps its writes apart.
  it.skipIf(process.platform === "win32")(
    "takes writes of the same project at once, the last one whole",
    async () => {
      const store = new DevStore(join(root, "writes"));
      const id = randomUUID();
      const versions = Array.from({ length: 10 }, (_, n) => ({ ...config, branch: `dev-${n}` }));
      await Promise.all(versions.map((version) => store.write(id, version)));
      expect(versions).toContainEqual(await store.read(id));
      // Nothing left aside.
      expect(await readdir(join(root, "writes", ".dev"))).toEqual([`${id}.json`]);
    },
  );

  it("runs its changes one after the other", async () => {
    const store = new DevStore(join(root, "updates"));
    const order: string[] = [];
    const change = (name: string, ms: number) =>
      store.update(async () => {
        order.push(`start ${name}`);
        await new Promise((resolve) => setTimeout(resolve, ms));
        order.push(`end ${name}`);
      });
    await Promise.all([change("a", 30), change("b", 1)]);
    expect(order).toEqual(["start a", "end a", "start b", "end b"]);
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
  const timing = { first: 20, max: 80, stable: 10_000, watch: 10 };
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

  // First pass of the staging test of 2026-12-13: an API of Dev that stopped left no trace in the
  // logs of the tool, only in the console's « Journaux ».
  it("says each stop it did not ask for, with how it stopped and its wait, not at its own stop", async () => {
    const stops: [string, number][] = [];
    const app = new DevProcess(
      {
        ...node('console.log("up"); process.exit(2)'),
        onStop: (how, delay) => stops.push([how, delay]),
      },
      timing,
    );
    app.start();
    await vi.waitFor(() => expect(stops.length).toBeGreaterThanOrEqual(2), { timeout: 5_000 });
    await app.stop(1_000);
    expect(stops.slice(0, 2)).toEqual([
      ["exit code 2", 20],
      ["exit code 2", 40],
    ]);
    expect(stops).toHaveLength(app.current.restarts);

    const told: unknown[] = [];
    const lasting = new DevProcess(
      { ...node("setInterval(() => {}, 1000)"), onStop: (...stop) => told.push(stop) },
      timing,
    );
    lasting.start();
    await lasting.stop(2_000);
    expect(told).toEqual([]);
  });

  // Test of 2026-12-15, L9: buffers are no JavaScript objects, so the 512 MB of those did not
  // stop an application of Dev from filling the server.
  it("stops an application that takes more memory than it may, says why, and starts it again", async () => {
    const taken = [200, 200, 301];
    const stops: string[] = [];
    const app = new DevProcess(
      {
        ...node("setInterval(() => {}, 1000)"),
        maxMemory: 300 * 1024 ** 2,
        onStop: (how) => stops.push(how),
      },
      timing,
      async () => (taken.shift() ?? 100) * 1024 ** 2,
    );
    app.start();
    await vi.waitFor(() => expect(app.current.restarts).toBe(1), { timeout: 5_000 });
    expect(stops).toEqual(["it took more than 300 MB of memory"]);
    expect(app.current.stoppedFor).toBe("memory");
    expect(app.current.output).toContain(
      "[Stopped: it took more than 300 MB of memory. Starting again in 0.02 s]",
    );
    await vi.waitFor(() => expect(app.current.status).toBe("running"), { timeout: 5_000 });
    // Under the limit since: it stays up, and still says what its last stop was for.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(app.current).toMatchObject({ status: "running", restarts: 1, stoppedFor: "memory" });
    await app.stop(2_000);
  });

  it.runIf(process.platform === "linux")(
    "counts the memory outside of JavaScript, and forgets the reason at the next stop of another kind",
    async () => {
      expect(await memoryOf(process.pid)).toBeGreaterThan(10 * 1024 ** 2);
      expect(await memoryOf(2 ** 30)).toBeUndefined();

      const marker = join(root, "filled");
      const app = new DevProcess(
        {
          ...node(`
            const { existsSync, writeFileSync } = require("node:fs");
            if (existsSync(${JSON.stringify(marker)})) process.exit(3);
            writeFileSync(${JSON.stringify(marker)}, "");
            globalThis.kept = Buffer.alloc(400 * 1024 ** 2, 1);
            setInterval(() => {}, 1000);
          `),
          maxMemory: 300 * 1024 ** 2,
        },
        { ...timing, first: 300, max: 300 },
      );
      app.start();
      await vi.waitFor(() => expect(app.current.stoppedFor).toBe("memory"), { timeout: 10_000 });
      await vi.waitFor(() => expect(app.current.restarts).toBe(2), { timeout: 10_000 });
      expect(app.current.stoppedFor).toBeUndefined();
      await app.stop(2_000);
    },
  );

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

describe("the bases of Dev", () => {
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
    needServices();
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
      // ioredis rejects the connection as closed, as it would a Valkey that is down: why is in
      // an error event.
      const refusals: Error[] = [];
      client.on("error", (error: Error) => refusals.push(error));
      await expect(client.connect()).rejects.toThrow("Connection is closed.");
      expect(refusals).toContainEqual(
        expect.objectContaining({ message: expect.stringMatching(/^WRONGPASS /) }),
      );
      client.disconnect();
    } finally {
      await backends.ensure(name, passwords);
    }
  });

  it("tries a Valkey that is down once, and leaves it there", async () => {
    const port = await freePort();
    const down = new DevBackends(executor.url, `redis://127.0.0.1:${port}`);
    const gone = projectUser(randomUUID());
    try {
      // ioredis gives up at once: the connection closes, never ready.
      await expect(down.ensure(gone, passwords)).rejects.toThrow("Connection is closed.");
      // A client that kept trying would now reach a server there.
      let attempts = 0;
      const server = createServer((socket) => {
        attempts += 1;
        socket.destroy();
      });
      await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
      try {
        await new Promise((resolve) => setTimeout(resolve, 600));
        expect(attempts).toBe(0);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    } finally {
      await backends.drop(gone);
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
    // Its own password no longer opens anything: the role is gone.
    await expect(connect(backends.databaseUrlFor(gone, passwords.database))).rejects.toThrow(
      /password authentication failed/,
    );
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

describe("the Dev of a project", { timeout: 60_000 }, () => {
  let app: INestApplication;
  const call = (method: "get" | "post" | "put" | "delete", path: string) =>
    request(app.getHttpServer())[method](path).set("Authorization", `Bearer ${SECRET}`);
  const adminKey = "k".repeat(64);

  /**
   * A project with one application and no dependency: its build copies its source to dist,
   * unless state.txt says otherwise (`broken` fails, `slow` takes 4 s, `stuck` never ends,
   * `crashes` builds an application that stops as it starts). It answers with what Dev gave it.
   * With `migrate`, its build has a dist/migrate.js, that source.
   */
  const files = (version: string, state = "ok", migrate?: string) => ({
    "package.json": JSON.stringify({
      name: "essai",
      private: true,
      scripts: { turbo: "node build.cjs" },
    }),
    "build.cjs":
      'const fs = require("node:fs");\n' +
      'const state = fs.readFileSync("state.txt", "utf8").trim();\n' +
      'if (state === "broken") {\n' +
      '  console.error("La construction échoue"); process.exit(1);\n' +
      "}\n" +
      "const build = () => {\n" +
      '  fs.mkdirSync("apps/api/dist", { recursive: true });\n' +
      '  if (state === "crashes") fs.writeFileSync("apps/api/dist/main.js",\n' +
      "    'console.error(\"Le démarrage échoue\"); process.exit(1);\\n');\n" +
      '  else fs.copyFileSync("apps/api/src/main.js", "apps/api/dist/main.js");\n' +
      '  if (fs.existsSync("apps/api/src/migrate.js"))\n' +
      '    fs.copyFileSync("apps/api/src/migrate.js", "apps/api/dist/migrate.js");\n' +
      "};\n" +
      'console.log("La construction commence");\n' +
      'if (state === "slow") setTimeout(build, 4_000);\n' +
      'else if (state === "stuck") setTimeout(() => {}, 120_000);\n' +
      "else build();\n",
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
      "    writes: process.env.ADMIN_DATA_WRITES,\n" +
      "    test: process.env.ADMIN_TEST_MODE,\n" +
      "    commit: process.env.APP_COMMIT,\n" +
      "  }));\n" +
      "}).listen(Number(process.env.PORT));\n",
    ...(migrate === undefined ? {} : { "apps/api/src/migrate.js": migrate }),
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

  async function project(state = "ok") {
    const id = randomUUID();
    await call("put", `/v1/projects/${id}/workspace`).send({ defaultBranch: "dev" }).expect(201);
    const head = await commit(id, "dev", null, files("v1", state));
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

  const deploy = (
    id: string,
    apps: { id: string; adminKey: string }[] = [{ id: "api", adminKey }],
  ) => call("put", `/v1/projects/${id}/dev`).send({ branch: "dev", apps }).expect(202);

  /** Waits for a step of a job to run. */
  async function running(id: string, jobId: string, step: number) {
    await vi.waitFor(
      async () => {
        const { body } = await call("get", `/v1/projects/${id}/jobs/${jobId}`).expect(200);
        expect(body.steps[step].status).toBe("running");
      },
      { timeout: 60_000, interval: 100 },
    );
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

  async function start() {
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
  }

  beforeAll(async () => {
    needServices();
    await start();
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
        writes: "on",
        test: "on",
        // The commit it runs, that its admin API says.
        commit: head,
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

  it("migrates before the version running stops, which keeps running when a migration fails (test of 2026-12-14, J33)", async () => {
    const { id, head } = await project();
    try {
      const deployed = async () => {
        const { body } = await deploy(id);
        return { port: body.apps[0].port as number, job: await ended(id, body.job.id) };
      };
      const first = await deployed();
      expect(first.job.steps[4]).toEqual(
        expect.objectContaining({
          name: "migrate",
          status: "passed",
          output: "No dist/migrate.js: the applications migrate as they start\n",
        }),
      );

      // Its migrate.js asks the version running what it is: still there while it migrates.
      const second = await commit(
        id,
        "dev",
        head,
        files(
          "v2",
          "ok",
          `fetch("http://127.0.0.1:${first.port}/").then((response) => response.json())\n` +
            "  .then((running) => console.log(\n" +
            "    `Applied 1 migration as ${new URL(process.env.DATABASE_URL).username}, ${running.version} running`,\n" +
            "  ));\n",
        ),
      );
      const next = await deployed();
      expect(next.job.status).toBe("passed");
      expect(next.job.steps[4].output).toBe(
        `api: dist/migrate.js\nApplied 1 migration as ${projectUser(id)}, v1 running\n`,
      );
      expect((await answer(next.port)).version).toBe("v2");

      await commit(
        id,
        "dev",
        second,
        files(
          "v3",
          "ok",
          "console.error('Migration 20261214000000_reference failed: " +
            'column "reference" of relation "chantiers" contains null values\');\n' +
            "process.exitCode = 1;\n",
        ),
      );
      const failed = await deployed();
      expect(failed.job.status).toBe("failed");
      expect(failed.job.steps.slice(4)).toEqual([
        expect.objectContaining({
          name: "migrate",
          status: "failed",
          exitCode: 1,
          output: expect.stringContaining(
            'column "reference" of relation "chantiers" contains null values',
          ),
        }),
        expect.objectContaining({ name: "start", status: "skipped" }),
      ]);
      // Never stopped: the version before still answers, and Dev still says it runs.
      expect((await answer(next.port)).version).toBe("v2");
      const { body: dev } = await call("get", `/v1/projects/${id}/dev`).expect(200);
      expect(dev.commit).toBe(second);
      expect(dev.apps).toEqual([
        expect.objectContaining({ id: "api", status: "running", restarts: 0 }),
      ]);
    } finally {
      await call("delete", `/v1/projects/${id}/dev`).expect(204);
    }
  });

  describe("with a migration that does not apply (test of 2026-12-15, L6)", () => {
    const ORIGIN = "00000000-0000-0000-0000-000000000000";
    const folder = (name: string) => `packages/db/migrations/${name}`;
    /** A migration as drizzle-kit leaves it, which follows these. */
    const migration = (name: string, prevIds: string[]) => ({
      [`${folder(name)}/migration.sql`]: `-- ${name}\n`,
      [`${folder(name)}/snapshot.json`]: JSON.stringify(
        {
          type: prevIds[0] === ORIGIN ? "base" : "diff",
          version: "9",
          dialect: "postgres",
          id: name,
          prevIds,
          footprints: [],
          ...(prevIds[0] === ORIGIN ? { ddl: [] } : { deltas: [] }),
        },
        null,
        2,
      ),
    });
    /** A project whose @repo/db has nothing more to write. */
    const withDb = (version: string, migrate: string) => ({
      ...files(version, "ok", migrate),
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "packages/db/package.json": JSON.stringify({
        name: "@repo/db",
        private: true,
        scripts: { "db:generate": "node --version" },
      }),
    });
    const fails = (name: string) =>
      `console.error('Migration ${name} failed: invalid input value for enum "boisson"');\n` +
      "process.exitCode = 1;\n";

    /** What drizzle keeps in the database of a Dev, written as its role. */
    async function applied(id: string, names: string[]) {
      const url = new URL(DATABASE_URL ?? "");
      url.pathname = `/${projectUser(id)}`;
      const client = new pg.Client({ connectionString: url.toString() });
      await client.connect();
      try {
        await client.query(`SET ROLE ${client.escapeIdentifier(projectUser(id))}`);
        await client.query("CREATE SCHEMA IF NOT EXISTS drizzle");
        await client.query(
          "CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (id serial, name text)",
        );
        for (const name of names) {
          await client.query("INSERT INTO drizzle.__drizzle_migrations (name) VALUES ($1)", [name]);
        }
      } finally {
        await client.end();
      }
    }
    const deployed = async (id: string) => {
      const { body } = await deploy(id);
      return ended(id, body.job.id);
    };
    const blocking = async (id: string, branch = "dev") =>
      (await call("get", `/v1/projects/${id}/migrations/blocking`).query({ branch }).expect(200))
        .body as { failed: string | null; migrations: string[] };
    const remove = (id: string, migrations: string[], status: number) =>
      call("post", `/v1/projects/${id}/jobs`)
        .send({
          kind: "migrations",
          branch: "dev",
          message: "chore: database migration",
          author,
          remove: { message: "chore: remove the migrations that block Dev", migrations },
        })
        .expect(status);

    /**
     * Dev applied the first and one merged since, of a later date; the second fails, and a third
     * came after it, which follows both.
     */
    async function blocked() {
      const id = randomUUID();
      await call("put", `/v1/projects/${id}/workspace`).send({ defaultBranch: "dev" }).expect(201);
      const first = await commit(id, "dev", null, {
        ...withDb("v1", "console.log('No migration to apply');\n"),
        ...migration("0001_init", [ORIGIN]),
        ...migration("0003_merged", ["0001_init"]),
      });
      expect((await deployed(id)).status).toBe("passed");
      await applied(id, ["0001_init", "0003_merged"]);
      expect(await blocking(id)).toEqual({ failed: null, migrations: [] });
      const head = await commit(id, "dev", first, {
        ...withDb("v2", fails("0002_rayon")),
        ...migration("0002_rayon", ["0001_init"]),
        ...migration("0004_rayon_back", ["0003_merged", "0002_rayon"]),
      });
      expect((await deployed(id)).steps[4]).toMatchObject({ name: "migrate", status: "failed" });
      return { id, head };
    }

    it("names it with those after it that Dev has not applied, and removes them for the next to go", async () => {
      const { id, head } = await blocked();
      try {
        const names = ["0002_rayon", "0004_rayon_back"];
        expect(await blocking(id)).toEqual({ failed: "0002_rayon", migrations: names });
        // Another branch has nothing to do with Dev.
        expect((await blocking(id, "main")).migrations).toEqual([]);

        // What the person saw is what goes: not one of them, nor one Dev applied.
        for (const other of [["0002_rayon"], [...names, "0003_merged"], ["../secret"]]) {
          expect((await remove(id, other, 409)).body).toMatchObject({ code: "migrations_changed" });
        }

        const { body } = await remove(id, names.toReversed(), 202);
        const job = await ended(id, body.id);
        expect(job.status).toBe("passed");
        expect(job.commit).not.toBe(head);
        const { body: left } = await call("get", `/v1/projects/${id}/files`)
          .query({ branch: "dev" })
          .expect(200);
        const paths = (left.paths as string[]).filter((path) => path.startsWith(folder("")));
        expect(paths.toSorted()).toEqual([
          `${folder("0001_init")}/migration.sql`,
          `${folder("0001_init")}/snapshot.json`,
          `${folder("0003_merged")}/migration.sql`,
          `${folder("0003_merged")}/snapshot.json`,
        ]);
        // Removed: nothing blocks Dev, and nothing is removed twice.
        expect(await blocking(id)).toEqual({ failed: null, migrations: [] });
        await remove(id, names, 409);
      } finally {
        await call("delete", `/v1/projects/${id}/dev`).expect(204);
      }
    });

    it("leaves it once Dev has applied it, the data repaired since", async () => {
      const { id, head } = await blocked();
      try {
        await applied(id, ["0002_rayon", "0004_rayon_back"]);
        expect(await blocking(id)).toEqual({ failed: null, migrations: [] });
        await remove(id, ["0002_rayon", "0004_rayon_back"], 409);
        const { body: workspace } = await call("get", `/v1/projects/${id}/workspace`).expect(200);
        expect(workspace.branches).toEqual([expect.objectContaining({ name: "dev", head })]);
      } finally {
        await call("delete", `/v1/projects/${id}/dev`).expect(204);
      }
    });

    it("has nothing to say of a project with no Dev", async () => {
      const id = randomUUID();
      await call("put", `/v1/projects/${id}/workspace`).send({ defaultBranch: "dev" }).expect(201);
      const { body } = await call("get", `/v1/projects/${id}/migrations/blocking`)
        .query({ branch: "dev" })
        .expect(404);
      expect(body).toMatchObject({ code: "no_dev" });
    });
  });

  describe("after a commit whose migration could not be written (test of 2026-12-15, L2 and L4)", () => {
    /** The same application, whose @repo/db writes the migration of its schema, or cannot. */
    const withDb = (version: string, schema: string) => ({
      ...files(version),
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "packages/db/package.json": JSON.stringify({
        name: "@repo/db",
        private: true,
        scripts: { "db:generate": "node generate.cjs" },
      }),
      "packages/db/schema.txt": `${schema}\n`,
      "packages/db/generate.cjs":
        'const fs = require("node:fs");\n' +
        'const schema = fs.readFileSync("schema.txt", "utf8").trim();\n' +
        'if (schema === "renamed") { console.error("Conflicting migrations"); process.exit(1); }\n' +
        "fs.mkdirSync(`migrations/${schema}`, { recursive: true });\n" +
        "fs.writeFileSync(`migrations/${schema}/migration.sql`, `-- ${schema}\\n`);\n",
    });
    const migrate = async (id: string) => {
      const { body } = await request(app.getHttpServer())
        .post(`/v1/projects/${id}/jobs`)
        .set("Authorization", `Bearer ${SECRET}`)
        .send({ kind: "migrations", branch: "dev", message: "chore: migration", author })
        .expect(202);
      return ended(id, body.id);
    };
    const redeploy = async (id: string, anyway?: boolean) => {
      const { body } = await call("put", `/v1/projects/${id}/dev`)
        .send({ branch: "dev", apps: [{ id: "api", adminKey }], ...(anyway ? { anyway } : {}) })
        .expect(202);
      return { port: body.apps[0].port as number, job: await ended(id, body.job.id) };
    };
    const dev = async (id: string) =>
      (await call("get", `/v1/projects/${id}/dev`).expect(200)).body as { commit: string };

    /** Dev runs v1; v2 changed a table, and its migration could not be written. */
    async function stuck() {
      const id = randomUUID();
      await call("put", `/v1/projects/${id}/workspace`).send({ defaultBranch: "dev" }).expect(201);
      const first = await commit(id, "dev", null, {
        ...withDb("v1", "first"),
        "packages/db/migrations/first/migration.sql": "-- first\n",
      });
      const running = await redeploy(id);
      expect(running.job.status).toBe("passed");
      const second = await commit(id, "dev", first, withDb("v2", "renamed"));
      expect((await migrate(id)).status).toBe("failed");
      return { id, first, second, port: running.port };
    }

    it("keeps the version running, and says what holds the new one", async () => {
      const { id, first, second, port } = await stuck();
      try {
        const { job } = await redeploy(id);

        expect(job).toMatchObject({ status: "failed", held: "migration", commit: second });
        expect(job.steps.map((step: { status: string }) => step.status)).toEqual(
          Array.from({ length: 6 }, () => "skipped"),
        );
        expect((await answer(port)).version).toBe("v1");
        expect((await dev(id)).commit).toBe(first);

        // A commit of something else since: its code still reads what the database lacks.
        await commit(id, "dev", second, { "README.md": "# Essai\n" });
        expect((await redeploy(id)).job.held).toBe("migration");
      } finally {
        await call("delete", `/v1/projects/${id}/dev`).expect(204);
      }
    });

    // A comment in a migration let the code go, and its routes answered 500 (test of 2026-12-15,
    // M4).
    it("keeps holding it when a migration that was there changes, or goes (M4)", async () => {
      const { id, second, port } = await stuck();
      try {
        const sql = "packages/db/migrations/first/migration.sql";
        const edited = await commit(id, "dev", second, { [sql]: "-- first\n-- a comment\n" });
        expect((await redeploy(id)).job).toMatchObject({ held: "migration", commit: edited });
        await commit(id, "dev", edited, { [sql]: null });
        expect((await redeploy(id)).job.held).toBe("migration");
        expect((await answer(port)).version).toBe("v1");
      } finally {
        await call("delete", `/v1/projects/${id}/dev`).expect(204);
      }
    });

    // Answered on a branch made from this one, then merged here: the migration came with no job of
    // this branch, whose editor still asked (test of 2026-12-16, Q1). A push does the same.
    it("says the migration came since, by a merge or a push, on the job that could not write it (Q1)", async () => {
      const { id, second } = await stuck();
      try {
        const latest = async () =>
          (
            await call("get", `/v1/projects/${id}/jobs`)
              .query({ branch: "dev", kind: "migrations" })
              .expect(200)
          ).body.jobs[0];
        expect(await latest()).toMatchObject({ status: "failed" });
        // One that was there, changed, brings nothing of what is missing.
        const edited = await commit(id, "dev", second, {
          "packages/db/migrations/first/migration.sql": "-- first\n-- a comment\n",
        });
        expect(await latest()).not.toHaveProperty("settled");

        await commit(id, "dev", edited, {
          "packages/db/migrations/second/migration.sql": "-- second\n",
        });
        expect(await latest()).toMatchObject({ status: "failed", settled: true });
        // As for Dev, which goes on.
        expect((await redeploy(id)).job.status).toBe("passed");
      } finally {
        await call("delete", `/v1/projects/${id}/dev`).expect(204);
      }
    });

    // Each update of the platform is one: the jobs went, and Dev took the next commit (M4).
    it("holds it after a restart of the executor too, and shows what was not written (M4)", async () => {
      const { id, second, port } = await stuck();
      try {
        const migrations = async () =>
          (
            await call("get", `/v1/projects/${id}/jobs`)
              .query({ branch: "dev", kind: "migrations" })
              .expect(200)
          ).body.jobs;
        const deploys = async () =>
          (await call("get", `/v1/projects/${id}/jobs`).query({ kind: "dev" }).expect(200)).body
            .jobs;
        const [failed] = await migrations();
        const { job: held } = await redeploy(id);

        await app.close();
        await start();

        expect(await migrations()).toEqual([failed]);
        // The deploy that says it, too: the same, but for when, which is that of the migration
        // (test of 2026-12-16, N5).
        const at = failed.endedAt;
        const said = { ...held, id: expect.any(String), createdAt: at, startedAt: at, endedAt: at };
        expect(await deploys()).toEqual([said]);
        await vi.waitFor(async () => expect((await answer(port)).version).toBe("v1"), {
          timeout: 10_000,
        });
        const head = await commit(id, "dev", second, { "README.md": "# Essai\n" });
        expect((await redeploy(id)).job).toMatchObject({ held: "migration", commit: head });

        // Written at last: the next restart has nothing left to say.
        await commit(id, "dev", head, withDb("v3", "third"));
        expect((await migrate(id)).status).toBe("passed");
        expect((await redeploy(id)).job.status).toBe("passed");
        await app.close();
        await start();
        expect(await migrations()).toEqual([]);
        expect(await deploys()).toEqual([]);
      } finally {
        await call("delete", `/v1/projects/${id}/dev`).expect(204);
      }
    });

    it("deploys once the migration is written, by the tool or by a commit of someone", async () => {
      const { id, second, port } = await stuck();
      try {
        const third = await commit(id, "dev", second, withDb("v3", "third"));
        expect((await migrate(id)).status).toBe("passed");
        expect((await redeploy(id)).job).toMatchObject({ status: "passed" });
        expect((await answer(port)).version).toBe("v3");

        const { body: workspace } = await call("get", `/v1/projects/${id}/workspace`).expect(200);
        const head = workspace.branches.find(
          (known: { name: string }) => known.name === "dev",
        ).head;
        expect(head).not.toBe(third);
        const again = await commit(id, "dev", head, withDb("v4", "renamed"));
        expect((await migrate(id)).status).toBe("failed");
        expect((await redeploy(id)).job.held).toBe("migration");
        // Written by hand, on a clone: no job of the tool says so.
        await commit(id, "dev", again, {
          "packages/db/migrations/by-hand/migration.sql": "-- by hand\n",
        });
        expect((await redeploy(id)).job).toMatchObject({ status: "passed" });
        expect((await answer(port)).version).toBe("v4");
      } finally {
        await call("delete", `/v1/projects/${id}/dev`).expect(204);
      }
    });

    // The merge into staging passed without a word: its replay runs the migrations there are, not
    // the one that is missing (test of 2026-12-16, N1).
    it("says it of a merge of the branch, even after a restart, until it is written (N1)", async () => {
      const id = randomUUID();
      await call("put", `/v1/projects/${id}/workspace`).send({ defaultBranch: "dev" }).expect(201);
      const first = await commit(id, "dev", null, {
        ...withDb("v1", "first"),
        "packages/db/migrations/first/migration.sql": "-- first\n",
      });
      await call("post", `/v1/projects/${id}/branches`)
        .send({ name: "staging", from: "dev" })
        .expect(201);
      const unwritten = async (target = "staging") =>
        (
          await call("get", `/v1/projects/${id}/comparison`)
            .query({ source: "dev", target })
            .expect(200)
        ).body.unwritten;
      expect(await unwritten()).toBeUndefined();

      const second = await commit(id, "dev", first, withDb("v2", "renamed"));
      const { body: job } = await call("post", `/v1/projects/${id}/jobs`)
        .send({ kind: "migrations", branch: "dev", message: "chore: migration", author })
        .expect(202);
      expect(await unwritten()).toBe("writing");
      expect((await ended(id, job.id)).status).toBe("failed");
      expect(await unwritten()).toBe("failed");
      // A branch still to make lacks it as well.
      expect(await unwritten("main")).toBe("failed");
      const third = await commit(id, "dev", second, { "README.md": "# Essai\n" });
      expect(await unwritten()).toBe("failed");

      // This project has no Dev: what its branches lack is kept all the same.
      await app.close();
      await start();
      expect(await unwritten()).toBe("failed");
      // As the executors before it kept it: the job alone.
      const kept = join(root, "dev", ".dev", `${id}.json.migrations`);
      await app.close();
      await writeFile(kept, JSON.stringify(JSON.parse(await readFile(kept, "utf8"))[0]));
      await start();
      expect(await unwritten()).toBe("failed");

      // What has that code already gains nothing from a merge held back.
      await call("post", `/v1/projects/${id}/branches`)
        .send({ name: "copy", from: "dev" })
        .expect(201);
      const fourth = await commit(id, "dev", third, { "README.md": "# Essai 2\n" });
      expect(await unwritten("copy")).toBeUndefined();

      await commit(id, "dev", fourth, withDb("v3", "third"));
      expect((await migrate(id)).status).toBe("passed");
      expect(await unwritten()).toBeUndefined();
      // The copy lacks it still.
      const left = JSON.parse(await readFile(kept, "utf8")) as { branch: string }[];
      expect(left.map(({ branch }) => branch)).toEqual(["copy"]);
    });

    // A branch made from one that is held has the same code: it went into staging without a word
    // (test of 2026-12-16, O1).
    it("says it of a branch made from that one, with its question, until it is written there (O1)", async () => {
      const id = randomUUID();
      await call("put", `/v1/projects/${id}/workspace`).send({ defaultBranch: "dev" }).expect(201);
      const first = await commit(id, "dev", null, {
        ...withDb("v1", "first"),
        "packages/db/migrations/first/migration.sql": "-- first\n",
      });
      const branch = (name: string, from = "dev") =>
        call("post", `/v1/projects/${id}/branches`).send({ name, from }).expect(201);
      const unwritten = async (source: string) =>
        (
          await call("get", `/v1/projects/${id}/comparison`)
            .query({ source, target: "staging" })
            .expect(200)
        ).body.unwritten;
      const migrations = async (name: string) =>
        (
          await call("get", `/v1/projects/${id}/jobs`)
            .query({ branch: name, kind: "migrations" })
            .expect(200)
        ).body.jobs;
      await branch("staging");
      const second = await commit(id, "dev", first, withDb("v2", "renamed"));
      const { body: job } = await call("post", `/v1/projects/${id}/jobs`)
        .send({ kind: "migrations", branch: "dev", message: "chore: migration", author })
        .expect(202);
      // Made while the tool still tries to write it.
      await branch("early");
      expect((await ended(id, job.id)).status).toBe("failed");
      await branch("copy");
      await branch("again", "copy");

      const [failed] = await migrations("dev");
      for (const name of ["early", "copy", "again"]) {
        await vi.waitFor(async () => expect(await unwritten(name)).toBe("failed"));
        expect(await migrations(name)).toEqual([
          { ...failed, id: expect.any(String), branch: name },
        ]);
      }
      await app.close();
      await start();
      expect(await unwritten("copy")).toBe("failed");

      // Written by hand on dev: the copy lacks it until it takes it.
      const third = await commit(id, "dev", second, {
        "packages/db/migrations/second/migration.sql": "-- second\n",
      });
      expect(await unwritten("dev")).toBeUndefined();
      expect(await unwritten("copy")).toBe("failed");
      await call("post", `/v1/projects/${id}/branch-merges`)
        .send({
          source: "dev",
          target: "copy",
          expected: { source: third, target: second },
          message: "Merge",
          author,
        })
        .expect(201);
      expect(await unwritten("copy")).toBeUndefined();
      // One made from a branch that has it all is told nothing.
      await branch("whole");
      expect(await migrations("whole")).toEqual([]);

      // Made again from another that lacks it: the job of the one before does not stand for it.
      await call("post", `/v1/projects/${id}/branch-deletions`)
        .send({ name: "copy", expected: third, unmerged: true })
        .expect(200);
      await branch("copy", "early");
      expect(await unwritten("copy")).toBe("failed");
      expect(await migrations("copy")).toHaveLength(2);
    });

    it("deploys it when asked all the same, and what comes after it, which no longer protects anything", async () => {
      const { id, second, port } = await stuck();
      try {
        const asked = await redeploy(id, true);
        expect(asked.job).toMatchObject({ status: "passed", commit: second });
        expect(asked.job.held).toBeUndefined();
        expect((await answer(port)).version).toBe("v2");

        // It runs the code whose migration is missing: a restart has nothing to hold (N5).
        await app.close();
        await start();
        const { body: jobs } = await call("get", `/v1/projects/${id}/jobs`)
          .query({ kind: "dev" })
          .expect(200);
        expect(jobs.jobs).toEqual([]);

        await commit(id, "dev", second, { "README.md": "# Essai\n" });
        expect((await redeploy(id)).job.status).toBe("passed");
      } finally {
        await call("delete", `/v1/projects/${id}/dev`).expect(204);
      }
    });

    it("holds nothing back from a Dev that runs nothing yet", async () => {
      const id = randomUUID();
      await call("put", `/v1/projects/${id}/workspace`).send({ defaultBranch: "dev" }).expect(201);
      await commit(id, "dev", null, withDb("v1", "renamed"));
      expect((await migrate(id)).status).toBe("failed");
      try {
        const { port, job } = await redeploy(id);
        expect(job.status).toBe("passed");
        expect((await answer(port)).version).toBe("v1");
      } finally {
        await call("delete", `/v1/projects/${id}/dev`).expect(204);
      }
    });
  });

  it("starts the version before again when the new one does not answer (test of 2026-12-14, J33)", async () => {
    const { id, head } = await project();
    try {
      const first = await deploy(id);
      const port = first.body.apps[0].port as number;
      expect((await ended(id, first.body.job.id)).status).toBe("passed");

      await commit(id, "dev", head, files("v2", "crashes"));
      const again = await deploy(id);
      const job = await ended(id, again.body.job.id);

      expect(job.status).toBe("failed");
      expect(job.steps[5]).toMatchObject({ name: "start", status: "failed" });
      expect(job.steps[5].output).toContain("stopped 3 times before it answered /health");
      expect(job.steps[5].output).toMatch(
        new RegExp(`The version before, ${head.slice(0, 7)}, runs again\\.\\n$`),
      );
      await vi.waitFor(async () => expect((await answer(port)).version).toBe("v1"), {
        timeout: 10_000,
        interval: 200,
      });
      const { body: dev } = await call("get", `/v1/projects/${id}/dev`).expect(200);
      expect(dev.commit).toBe(head);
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
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow(REFUSED);
    await call("get", `/v1/projects/${id}/dev`).expect(404);
    // Its database and its role go with it, after the job that may still use them (none here),
    // as the catalogs say: a connection with a password the test cannot know would be refused
    // whether they went or not.
    const admin = new pg.Client({ connectionString: DATABASE_URL });
    await admin.connect();
    try {
      await vi.waitFor(
        async () => {
          const { rows } = await admin.query(
            `SELECT (SELECT count(*) FROM pg_database WHERE datname = $1)::int AS databases,
                    (SELECT count(*) FROM pg_roles WHERE rolname = $1)::int AS roles`,
            [projectUser(id)],
          );
          expect(rows).toEqual([{ databases: 0, roles: 0 }]);
        },
        { timeout: 10_000, interval: 200 },
      );
    } finally {
      await admin.end();
    }
  });

  // First pass of the staging test of 2026-12-13: an API that stopped at each start kept its
  // deploy « en cours : démarrage des applications » for the whole wait (2 min on the VPS), as it
  // restarted again and again.
  it("fails the deploy of an application that keeps stopping before it answers, without waiting for the end", async () => {
    const { id } = await project("crashes");
    const warn = vi.spyOn(app.get(WorkspacesService)["logger"], "warn");
    try {
      const started = Date.now();
      const { body } = await deploy(id);
      const job = await ended(id, body.job.id);

      expect(job.status).toBe("failed");
      expect(job.steps[5]).toMatchObject({ name: "start", status: "failed" });
      expect(job.steps[5].output).toContain("stopped 3 times before it answered /health");
      expect(job.steps[5].output).toContain("Le démarrage échoue");
      // Its stops say it before the wait of 20 s ends: 1 s, 2 s, then 4 s apart.
      expect(Date.now() - started).toBeLessThan(18_000);
      // Each stop is a warning in the logs of the tool: which project and application, how it
      // stopped, its wait; never what it wrote, which is the project's.
      const stops = warn.mock.calls
        .map(([message]) => String(message))
        .filter((message) => message.includes(id));
      expect(stops.slice(0, 2)).toEqual([
        `The Dev application api of ${id} stopped: exit code 1. Starting again in 1 s`,
        `The Dev application api of ${id} stopped: exit code 1. Starting again in 2 s`,
      ]);
      expect(stops.join("\n")).not.toContain("Le démarrage échoue");
    } finally {
      warn.mockRestore();
      await call("delete", `/v1/projects/${id}/dev`).expect(204);
    }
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

  it("keeps the keys of the last deploy asked for, though the one before ends after it", async () => {
    const { id } = await project();
    const latest = "m".repeat(64);
    try {
      const first = await deploy(id);
      const second = await deploy(id, [{ id: "api", adminKey: latest }]);
      await ended(id, first.body.job.id);
      expect((await ended(id, second.body.job.id)).status).toBe("passed");
      expect((await answer(second.body.apps[0].port)).key).toBe(latest);
      const saved = await readFile(join(root, "dev", ".dev", `${id}.json`), "utf8");
      expect(saved).toContain(latest);
      expect(saved).not.toContain(adminKey);
    } finally {
      await call("delete", `/v1/projects/${id}/dev`).expect(204);
    }
  });

  it("gives two projects deployed at once ports of their own", async () => {
    const [a, b] = await Promise.all([project(), project()]);
    try {
      const [first, second] = await Promise.all([deploy(a.id), deploy(b.id)]);
      expect(first.body.apps[0].port).not.toBe(second.body.apps[0].port);
      expect((await ended(a.id, first.body.job.id)).status).toBe("passed");
      expect((await ended(b.id, second.body.job.id)).status).toBe("passed");
    } finally {
      await call("delete", `/v1/projects/${a.id}/dev`).expect(204);
      await call("delete", `/v1/projects/${b.id}/dev`).expect(204);
    }
  });

  it("deploys without an application: nothing built, its commit recorded, the old ones stopped", async () => {
    const { id, head } = await project();
    try {
      const first = await deploy(id);
      const port = first.body.apps[0].port as number;
      expect((await ended(id, first.body.job.id)).status).toBe("passed");
      const none = await deploy(id, []);
      expect(none.body.apps).toEqual([]);
      const job = await ended(id, none.body.job.id);
      expect(job.steps.map((step: { status: string }) => step.status)).toEqual([
        "passed",
        "passed",
        "passed",
        "passed",
        "passed",
        "passed",
      ]);
      expect(job.steps[1].output).toBe("No application to build\n");
      expect(job.steps[2].output).toBe("No application to build\n");
      expect(job.steps[4].output).toBe("No application to migrate\n");
      const { body: dev } = await call("get", `/v1/projects/${id}/dev`).expect(200);
      expect(dev).toMatchObject({ commit: head, apps: [] });
      await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow(REFUSED);
    } finally {
      await call("delete", `/v1/projects/${id}/dev`).expect(204);
    }
  });

  /** A Dev on record, and its bases, whose next drop fails once: its Postgres down a moment. */
  async function devOnRecord(id: string) {
    const service = app.get(WorkspacesService) as unknown as {
      devStore: { write(id: string, config: DevConfig): Promise<void> };
      devBackends: { drop(name: string): Promise<void> };
    };
    await service.devStore.write(id, {
      branch: "dev",
      apps: [],
      databasePassword: "1".repeat(48),
      valkeyPassword: "2".repeat(48),
      slot: null,
      commit: null,
    });
    const drop = vi.spyOn(service.devBackends, "drop");
    drop.mockRejectedValueOnce(new Error("Postgres is down"));
    onTestFinished(() => drop.mockRestore());
    return drop;
  }

  it("drops the bases of a Dev when its project's deletion is tried again after a drop that failed", async () => {
    const { id } = await project();
    const drop = await devOnRecord(id);

    await call("delete", `/v1/projects/${id}/workspace`).expect(500);
    await call("delete", `/v1/projects/${id}/workspace`).expect(204);
    expect(drop.mock.calls).toEqual([[projectUser(id)], [projectUser(id)]]);
  });

  it("drops the bases of a Dev removed whose drop failed once its project is deleted", async () => {
    const { id } = await project();
    const drop = await devOnRecord(id);

    await call("delete", `/v1/projects/${id}/dev`).expect(204);
    await vi.waitFor(() => expect(drop).toHaveBeenCalledOnce());
    // The Dev is gone for the console, its bases still marked to drop.
    await call("get", `/v1/projects/${id}/dev`).expect(404);
    await call("delete", `/v1/projects/${id}/workspace`).expect(204);
    expect(drop.mock.calls).toEqual([[projectUser(id)], [projectUser(id)]]);
  });

  it("removes a Dev at once while a job runs, and deploys it again after", async () => {
    const { id } = await project("slow");
    try {
      const first = await deploy(id);
      await running(id, first.body.job.id, 2);
      const started = Date.now();
      await call("delete", `/v1/projects/${id}/dev`).expect(204);
      expect(Date.now() - started).toBeLessThan(2_000);
      const { body: still } = await call("get", `/v1/projects/${id}/jobs/${first.body.job.id}`);
      expect(still.status).toBe("running");
      await call("get", `/v1/projects/${id}/dev`).expect(404);
      await call("delete", `/v1/projects/${id}/dev`).expect(404);

      const again = await deploy(id);
      // The job of the Dev removed starts nothing.
      expect((await ended(id, first.body.job.id)).steps[5]).toMatchObject({
        name: "start",
        status: "failed",
      });
      expect((await ended(id, again.body.job.id)).status).toBe("passed");
      expect((await answer(again.body.apps[0].port)).version).toBe("v1");
      const { body: dev } = await call("get", `/v1/projects/${id}/dev`).expect(200);
      expect(dev.apps).toEqual([expect.objectContaining({ status: "running" })]);
    } finally {
      await call("delete", `/v1/projects/${id}/dev`).expect(204);
    }
  });

  it("deletes a project at once while its Dev builds: no step after it, no Dev left", async () => {
    const { id, head } = await project();
    const first = await deploy(id);
    const port = first.body.apps[0].port as number;
    expect((await ended(id, first.body.job.id)).status).toBe("passed");
    await commit(id, "dev", head, files("v2", "stuck"));
    const next = await deploy(id);
    // The job itself: the board of a deleted project is gone.
    const job = app.get(WorkspacesService).job(id, next.body.job.id);
    await running(id, next.body.job.id, 2);
    const started = Date.now();
    await call("delete", `/v1/projects/${id}/workspace`).expect(204);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(job.status).toBe("failed");
    expect(job.steps.map((step) => step.status)).toEqual([
      "passed",
      "passed",
      "failed",
      "skipped",
      "skipped",
      "skipped",
    ]);
    expect(job.steps[2]?.output).toContain("Stopped: The command was asked to stop");
    expect(existsSync(join(root, "dev", ".dev", `${id}.json`))).toBe(false);
    expect(existsSync(join(root, "dev", id))).toBe(false);
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow(REFUSED);
  });
});

describe("the migrations of a project", { timeout: 60_000 }, () => {
  let app: INestApplication;
  const call = (method: "get" | "post" | "put" | "delete", path: string) =>
    request(app.getHttpServer())[method](path).set("Authorization", `Bearer ${SECRET}`);

  /**
   * A workspace whose @repo/db writes a migration as drizzle-kit does: a folder per migration,
   * named after `--name`, the same content for the same schema. `generate` replaces what it does.
   */
  const files = (schema: string, generate?: string) => ({
    "package.json": JSON.stringify({ name: "essai", private: true }),
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
    "packages/db/package.json": JSON.stringify({
      name: "@repo/db",
      private: true,
      scripts: { "db:generate": "node generate.cjs" },
    }),
    "packages/db/schema.txt": `${schema}\n`,
    "packages/db/generate.cjs":
      generate ??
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

  async function project(generate?: string) {
    const id = randomUUID();
    await call("put", `/v1/projects/${id}/workspace`).send({ defaultBranch: "main" }).expect(201);
    const { body } = await call("post", `/v1/projects/${id}/commits`)
      .send({
        branch: "main",
        parent: null,
        message: "chore: starter monorepo",
        author,
        changes: Object.entries(files("notes", generate)).map(([path, content]) => ({
          path,
          content,
        })),
      })
      .expect(201);
    return { id, head: body.commit as string };
  }

  /** The head of main, and the job's commit step once it ended. */
  async function generated(generate: string) {
    const { id, head } = await project(generate);
    const job = await ended(id, (await migrations(id, "init")).body.id);
    const { body: workspace } = await call("get", `/v1/projects/${id}/workspace`).expect(200);
    const main = workspace.branches.find((branch: { name: string }) => branch.name === "main");
    return { id, head, now: main.head as string, commit: job.steps[3] };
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

  describe("with a repair asked (test of 2026-12-15, L1)", () => {
    const snapshot = (id: string, prevIds: string[], type: "base" | "diff" = "diff") =>
      `${JSON.stringify(
        {
          type,
          version: "9",
          dialect: "postgres",
          id,
          prevIds,
          footprints: [],
          ...(type === "base" ? { ddl: [] } : { deltas: [] }),
        },
        null,
        2,
      )}\n`;
    const path = (name: string) => `packages/db/migrations/${name}/snapshot.json`;
    const author = { name: "Outil", email: "outil@nocode.local" };

    /** A project whose branch has these snapshots, by migration. */
    async function withHistory(snapshots: Record<string, string>) {
      const { id, head } = await project();
      const changes = Object.entries(snapshots).flatMap(([name, content]) => [
        { path: path(name), content },
        { path: `packages/db/migrations/${name}/migration.sql`, content: "SELECT 'notes';\n" },
      ]);
      const { body } = await call("post", `/v1/projects/${id}/commits`)
        .send({ branch: "main", parent: head, message: "feat: tables", author, changes })
        .expect(201);
      return { id, head: body.commit as string };
    }
    const repair = (id: string, expected: number) =>
      call("post", `/v1/projects/${id}/jobs`)
        .send({
          kind: "migrations",
          branch: "main",
          message: "chore: database migration",
          author,
          repair: { message: "chore: put the migrations in a row" },
        })
        .expect(expected);
    const headOf = async (id: string) => {
      const { body } = await call("get", `/v1/projects/${id}/workspace`).expect(200);
      return body.branches.find((branch: { name: string }) => branch.name === "main").head;
    };

    it("puts the migrations of two branches in a row, in a commit of its own, then runs", async () => {
      const { id, head } = await withHistory({
        "0001_init": snapshot("init", ["00000000-0000-0000-0000-000000000000"], "base"),
        "0002_one": snapshot("one", ["init"]),
        "0003_two": snapshot("two", ["init"]),
      });
      const { body } = await repair(id, 202);
      const repaired = await headOf(id);
      expect(repaired).not.toBe(head);
      const job = await ended(id, body.id);
      expect(job).toMatchObject({ status: "passed", commit: repaired });

      const read = async (name: string) =>
        (
          await call("get", `/v1/projects/${id}/file`)
            .query({ branch: "main", path: path(name) })
            .expect(200)
        ).body.content;
      expect(await read("0003_two")).toBe(snapshot("two", ["one"]));
      expect(await read("0002_one")).toBe(snapshot("one", ["init"]));
      const { stdout } = spawnSync(
        "git",
        ["-C", join(root, "migrations", id, "repo.git"), "log", "-1", "--format=%s%n%an", "main"],
        { encoding: "utf8" },
      );
      expect(stdout).toBe("chore: put the migrations in a row\nOutil\n");

      // Asked again: nothing to put in a row, no commit.
      await ended(id, (await repair(id, 202)).body.id);
      expect(await headOf(id)).toBe(repaired);
    });

    it("refuses a history it cannot read, with no job nor commit", async () => {
      const { id, head } = await withHistory({
        "0001_init": snapshot("init", ["00000000-0000-0000-0000-000000000000"], "base"),
        "0002_one": snapshot("one", ["lost"]),
      });
      const { body } = await repair(id, 409);
      expect(body).toMatchObject({ code: "migrations_unreadable", paths: [path("0002_one")] });
      expect(await headOf(id)).toBe(head);
      const { body: jobs } = await call("get", `/v1/projects/${id}/jobs?kind=migrations`);
      expect(jobs.jobs).toEqual([]);
    });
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

  it("says what a migration it commits may do to the rows there (test of 2026-12-14, J33)", async () => {
    // drizzle-kit's own statements, as its `generate` writes them: it warns of none of them.
    const statements = [
      'ALTER TABLE "chantiers" ADD COLUMN "reference" text NOT NULL;',
      'ALTER TABLE "chantiers" ADD COLUMN "note" text;',
      'ALTER TABLE "chantiers" ADD COLUMN "etat" text DEFAULT \'ouvert\' NOT NULL;',
      'ALTER TABLE "taches" DROP COLUMN "ancienne";',
      'DROP TABLE "brouillons";',
    ];
    const { id } = await project(
      'const fs = require("node:fs");\n' +
        'fs.mkdirSync("migrations/0001_reference", { recursive: true });\n' +
        `fs.writeFileSync("migrations/0001_reference/migration.sql", ${JSON.stringify(statements.join("\n--> statement-breakpoint\n"))});\n` +
        'fs.writeFileSync("migrations/0001_reference/snapshot.json", "{}\\n");\n',
    );
    const job = await ended(id, (await migrations(id)).body.id);
    expect(job.status).toBe("passed");
    const path = "packages/db/migrations/0001_reference/migration.sql";
    expect(job.warnings).toEqual([
      { kind: "not_null_without_default", path, table: "chantiers", column: "reference" },
      { kind: "drop_column", path, table: "taches", column: "ancienne" },
      { kind: "drop_table", path, table: "brouillons" },
    ]);
    expect(job.steps[3].output).toContain(
      'chantiers.reference: NOT NULL without a default, which fails when "chantiers" has rows',
    );
    // A migration with none of them: no warnings.
    const { id: calm } = await project();
    const quiet = await ended(calm, (await migrations(calm, "init")).body.id);
    expect(quiet.status).toBe("passed");
    expect(quiet.warnings).toBeUndefined();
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

  describe("a column drizzle-kit cannot tell renamed or new", () => {
    /**
     * drizzle-kit, its input a pipe, on a schema whose column shipments.carrier is new and
     * shipments.shipper gone (orders.carrier_id gone too, in another table): it stops with the
     * code 2 until it is told which, answers in JSON when asked, and writes nothing on a dry run.
     */
    const asking = [
      'const fs = require("node:fs");',
      "const args = process.argv.slice(2);",
      "const at = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);",
      'const hints = JSON.parse(at("--hints") || "[]");',
      'const carrier = ["public", "shipments", "carrier"];',
      "const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);",
      'const rename = hints.find((hint) => hint.type === "rename" && same(hint.to, carrier));',
      'const create = hints.find((hint) => hint.type === "create" && same(hint.entity, carrier));',
      'const json = at("--output") === "json";',
      'if (rename && rename.from[2] !== "shipper") {',
      '  console.log("rename hint\'s `from` " + JSON.stringify(rename.from) + " doesn\'t match any deleted column");',
      "  process.exit(1);",
      "}",
      "if (!rename && !create) {",
      '  if (json) console.log(JSON.stringify({ status: "missing_hints", unresolved: [{ type: "rename_or_create", kind: "column", entity: carrier }] }));',
      '  else console.log("missing_hints: 1 unresolved decisions\\n\\n1. Rename or create  —  column  public.shipments.carrier");',
      "  process.exit(2);",
      "}",
      'const drop = (table, name) => ({ type: "drop_column", column: { schema: "public", table, name } });',
      'if (args.includes("--explain")) {',
      '  console.log(JSON.stringify({ status: "ok", statements: rename ? [] : [drop("shipments", "shipper"), drop("orders", "carrier_id")] }));',
      "  process.exit(0);",
      "}",
      'fs.mkdirSync("migrations/0001_auto", { recursive: true });',
      'fs.writeFileSync("migrations/0001_auto/migration.sql", rename ? "RENAME COLUMN " + rename.from[2] + " TO carrier;\\n" : "ADD COLUMN carrier;\\n");',
      "",
    ].join("\n");

    const answered = (id: string, hints: unknown[]) =>
      call("post", `/v1/projects/${id}/jobs`).send({
        kind: "migrations",
        branch: "main",
        message: "chore: database migration",
        author: { name: "Outil", email: "outil@nocode.local" },
        hints,
      });

    const RENAMED = {
      type: "rename",
      kind: "column",
      from: ["public", "shipments", "shipper"],
      to: ["public", "shipments", "carrier"],
    };

    it("stops, writes nothing, and holds what it asked and what each may be a rename of", async () => {
      const { id, head, now, commit } = await generated(asking);
      expect(now).toBe(head);
      expect(commit).toMatchObject({ name: "commit", status: "skipped" });
      const { body } = await call("get", `/v1/projects/${id}/jobs?kind=migrations`).expect(200);
      const [job] = body.jobs;
      expect(job.status).toBe("failed");
      // drizzle-kit ends with 2; pnpm, which runs it in its package, with 1.
      expect(job.steps[2]).toMatchObject({ name: "generate", status: "failed", exitCode: 1 });
      expect(job.steps[2].output).toContain(
        "Rename or create  —  column  public.shipments.carrier",
      );
      expect(job.questions).toEqual([
        {
          kind: "column",
          entity: ["public", "shipments", "carrier"],
          from: [["public", "shipments", "shipper"]],
        },
      ]);
      expect(job.hints).toBeUndefined();
    });

    it("writes and commits the migration with the answer given, and keeps the answer", async () => {
      const { id, head } = await project(asking);
      const { body } = await answered(id, [RENAMED]).expect(202);
      expect(body.hints).toEqual([RENAMED]);
      const job = await ended(id, body.id);
      expect(job.status).toBe("passed");
      expect(job.questions).toBeUndefined();
      const { body: file } = await call("get", `/v1/projects/${id}/file`)
        .query({ branch: "main", path: "packages/db/migrations/0001_auto/migration.sql" })
        .expect(200);
      expect(file.content).toBe("RENAME COLUMN shipper TO carrier;\n");
      const { body: workspace } = await call("get", `/v1/projects/${id}/workspace`).expect(200);
      expect(
        workspace.branches.find((branch: { name: string }) => branch.name === "main").head,
      ).not.toBe(head);

      // « New »: the column is added, the one gone dropped.
      const other = await project(asking);
      const created = await ended(
        other.id,
        (
          await answered(other.id, [
            { type: "create", kind: "column", entity: ["public", "shipments", "carrier"] },
          ]).expect(202)
        ).body.id,
      );
      expect(created.status).toBe("passed");
    });

    it("asks when the rename remembered is of a column that is not gone (L4)", async () => {
      const { id, head } = await project(asking);
      const stale = { ...RENAMED, from: ["public", "shipments", "sender"] };
      const { body } = await answered(id, [stale]).expect(202);
      const job = await ended(id, body.id);
      expect(job.status).toBe("failed");
      expect(job.questions).toEqual([
        {
          kind: "column",
          entity: ["public", "shipments", "carrier"],
          from: [["public", "shipments", "shipper"]],
        },
      ]);
      // Not given back with the answer to come: it would be refused again.
      expect(job.hints).toBeUndefined();
      const { body: workspace } = await call("get", `/v1/projects/${id}/workspace`).expect(200);
      expect(
        workspace.branches.find((branch: { name: string }) => branch.name === "main").head,
      ).toBe(head);
    });

    it("refuses an answer it would not pass on as it is", async () => {
      const { id } = await project(asking);
      await answered(id, [{ ...RENAMED, from: ["public", "shipments", "x' || true"] }]).expect(400);
      await answered(id, [{ ...RENAMED, kind: "trigger" }]).expect(400);
      await answered(id, [{ type: "drop", kind: "column", entity: ["public", "x"] }]).expect(400);
      await answered(id, [{ ...RENAMED, to: ["a", "b", "c", "d"] }]).expect(400);
      const { body } = await call("get", `/v1/projects/${id}/jobs?kind=migrations`).expect(200);
      expect(body.jobs).toEqual([]);
    });
  });

  describe.skipIf(process.platform === "win32")("a link among the migrations", () => {
    it("fails, and never takes what a file it links to holds", async () => {
      const secret = join(root, "secret-file.txt");
      await writeFile(secret, "Le secret d'un autre\n");
      const { id, head, now, commit } = await generated(
        'const fs = require("node:fs");\n' +
          'fs.mkdirSync("migrations/0001_init", { recursive: true });\n' +
          `fs.symlinkSync(${JSON.stringify(secret)}, "migrations/0001_init/migration.sql");\n`,
      );
      expect(commit).toMatchObject({ status: "failed" });
      expect(commit.output).toContain("symbolic link");
      expect(now).toBe(head);
      await call("get", `/v1/projects/${id}/file`)
        .query({ branch: "main", path: "packages/db/migrations/0001_init/migration.sql" })
        .expect(404);
    });

    it("fails, and never takes what a folder it links to holds", async () => {
      const elsewhere = join(root, "secret-folder");
      await mkdir(join(elsewhere, "0001_init"), { recursive: true });
      await writeFile(join(elsewhere, "0001_init", "migration.sql"), "Le secret d'un autre\n");
      const { id, head, now, commit } = await generated(
        'const fs = require("node:fs");\n' +
          `fs.symlinkSync(${JSON.stringify(elsewhere)}, "migrations");\n`,
      );
      expect(commit).toMatchObject({ status: "failed" });
      expect(commit.output).toContain("symbolic link");
      expect(now).toBe(head);
      await call("get", `/v1/projects/${id}/file`)
        .query({ branch: "main", path: "packages/db/migrations/0001_init/migration.sql" })
        .expect(404);
    });
  });

  it("fails on too many files, or one too large, and commits nothing", async () => {
    const many = await generated(
      'const fs = require("node:fs");\n' +
        'fs.mkdirSync("migrations/0001_init", { recursive: true });\n' +
        'for (let n = 0; n <= 1000; n += 1) fs.writeFileSync(`migrations/0001_init/${n}.sql`, "x");\n',
    );
    expect(many.commit).toMatchObject({ status: "failed" });
    expect(many.commit.output).toContain("More than 1000 files");
    expect(many.now).toBe(many.head);

    const large = await generated(
      'const fs = require("node:fs");\n' +
        'fs.mkdirSync("migrations/0001_init", { recursive: true });\n' +
        'fs.writeFileSync("migrations/0001_init/migration.sql", "x".repeat(2 * 1024 * 1024 + 1));\n',
    );
    expect(large.commit).toMatchObject({ status: "failed" });
    expect(large.commit.output).toContain("over 2097152");
    expect(large.now).toBe(large.head);
  });

  it("deletes a project at once during a step: the steps after it are skipped", async () => {
    const { id } = await project(
      'const fs = require("node:fs");\n' +
        'fs.writeSync(1, "La génération commence\\n");\n' +
        'fs.writeFileSync("started", "");\n' +
        "setTimeout(() => {}, 120_000);\n",
    );
    const { body } = await migrations(id, "init");
    // The job itself: the board of a deleted project is gone.
    const job = app.get(WorkspacesService).job(id, body.id);
    const marker = join(root, "migrations", id, "work", "main", "packages", "db", "started");
    await vi.waitFor(() => expect(existsSync(marker)).toBe(true), {
      timeout: 60_000,
      interval: 100,
    });
    // What it wrote reaches the executor.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(job.steps[2]?.status).toBe("running");
    const started = Date.now();
    await call("delete", `/v1/projects/${id}/workspace`).expect(204);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(job.status).toBe("failed");
    expect(job.steps.map((step) => step.status)).toEqual(["passed", "passed", "failed", "skipped"]);
    expect(job.steps[2]?.output).toContain("La génération commence");
    expect(job.steps[2]?.output).toContain("Stopped: The command was asked to stop");
    expect(existsSync(join(root, "migrations", id))).toBe(false);
    await call("get", `/v1/projects/${id}/workspace`).expect(404);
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
