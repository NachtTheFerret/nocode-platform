import { createCipheriv, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { type AddressInfo, isIP, type LookupFunction } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";

import { type INestApplication, Logger } from "@nestjs/common";
import {
  applicationsTable,
  type Db,
  deploymentsTable,
  environmentsTable,
  mergeRequestsTable,
  projectsTable,
  repositoriesTable,
} from "@repo/db";
import { OPENAPI } from "@repo/environment-reader/routes.fixture";
import {
  ADMIN_FEATURES,
  type AdminApp,
  type AdminDurationStats,
  type AdminEngine,
  type AdminErrorStats,
  type AdminLogs,
  type AdminMeta,
  type AdminMetrics,
  type AdminRows,
  type AdminRun,
  type AdminRuns,
  type AdminRunStats,
  type AdminStep,
  type AdminStepStats,
  type AdminTables,
  type AdminWorkflows,
  MAX_DRAFT_LENGTH,
  MAX_REWRITES,
  type MigrationCheck,
  type ToolCode,
} from "@repo/schemas";
import { and, eq, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

import { DB } from "#src/database";
import { apiEnv } from "#src/env";
import { LOOKUP } from "#src/projects/addresses";
import { ADMIN_TIMEOUT_MS, AdminClient } from "#src/projects/admin-client";
import { EnvironmentHealthService } from "#src/projects/environment-health";
import { environmentBinding } from "#src/projects/environment-key";
import { ExecutorClient, ExecutorError } from "#src/projects/executor-client";
import { FakeExecutor } from "#src/projects/executor.fixture";
import { Formatter } from "#src/projects/formatter";
import { KeyVault, repositoryBinding } from "#src/projects/key-vault";
import { ProjectsService } from "#src/projects/projects.service";
import { type HostAnswer, HostClient } from "#src/projects/repository-hosts";
import { PLATFORM_AUTHOR, STARTER_MESSAGE } from "#src/projects/repository.service";
import { nowhere, startApp } from "#src/testing";

const SECRET = "ab".repeat(32);
const KEY = "a-key-of-the-admin-api-for-the-tests-only";
const RUN = "0198f0b2-7f1c-7a3e-9b2d-4c5e6f708192";
const MEGABYTE = 1024 * 1024;

const workflows: AdminWorkflows = {
  workflows: [
    {
      slug: "fulfill-order",
      name: "fulfill-order",
      enabled: true,
      currentVersion: 1,
      versions: [{ version: 1, status: "active", trigger: "event", createdAt: null }],
      runs: { completed: 3, failed: 1 },
    },
    {
      slug: "ship-order",
      name: "ship-order",
      enabled: true,
      currentVersion: 1,
      versions: [{ version: 1, status: "active", trigger: "event", createdAt: null }],
      runs: { completed: 2, waiting: 1 },
    },
  ],
};
/** The same workflows, as revision 1 counts them: the active runs, and the last 24 hours. */
const activeWorkflows: AdminWorkflows = {
  workflows: workflows.workflows.map((workflow, index) => ({
    ...workflow,
    runs: index === 0 ? { running: 1 } : { waiting: 1 },
    counts: "active",
    recent: { hours: 24, since: "2026-11-09T10:00:00.000Z", runs: 4 + index, failed: 1 - index },
    lastRunAt: "2026-11-10T10:00:00.000Z",
  })),
};
const meta: AdminMeta = {
  api: "admin",
  version: 1,
  revision: 1,
  features: ["meta", "workflows.counts", "runs.detail", "engine"],
  limits: { runs: 100, steps: 2000 },
  now: "2026-11-10T10:00:00.000Z",
};
const engine: AdminEngine = {
  now: "2026-11-10T10:00:00.000Z",
  outbox: { pending: 2, oldest: "2026-11-10T09:59:59.000Z" },
  overdue: { seconds: 5, runs: 0, oldest: null },
  leases: { running: 1, expired: 0 },
  workers: [{ worker: "worker-1", running: 1 }],
  openWaits: 1,
};
/** Revision 6: the tables of the code, and a page of rows; revision 7, the values of an enum. */
const tables: AdminTables = {
  writes: true,
  tables: [
    {
      name: "orders",
      columns: [
        { name: "id", type: "uuid", notNull: true, hasDefault: true, primaryKey: true },
        { name: "product_id", type: "uuid", notNull: false, hasDefault: false, primaryKey: false },
        {
          name: "status",
          type: "text",
          notNull: true,
          hasDefault: true,
          primaryKey: false,
          values: ["pending", "paid"],
        },
      ],
      primaryKey: ["id"],
      foreignKeys: [{ columns: ["product_id"], table: "products", foreignColumns: ["id"] }],
    },
  ],
};
const rows: AdminRows = { rows: [{ id: RUN, product_id: null }], total: 41 };

/** Revision 8: a window of two hours, by the hour. */
const window = {
  from: "2026-11-10T09:00:00.000Z",
  to: "2026-11-10T11:00:00.000Z",
  bucket: "1h" as const,
  buckets: ["2026-11-10T09:00:00.000Z", "2026-11-10T10:00:00.000Z"],
};
const runStats: AdminRunStats = {
  ...window,
  workflows: [
    {
      slug: "fulfill-order",
      completed: [3, 0],
      failed: [0, 1],
      cancelled: [0, 0],
      unfinished: [0, 2],
    },
  ],
};
const durationStats: AdminDurationStats = {
  ...window,
  runs: [3, 1],
  total: { p50: [1200, 900], p95: [4000, 900], p99: [4800, 900] },
  active: { p50: [1100, 800], p95: [3900, 800], p99: [4700, 800] },
  overall: {
    runs: 4,
    total: { p50: 1100, p95: 4000, p99: 4800 },
    active: { p50: 1000, p95: 3900, p99: 4700 },
  },
};
const stepStats: AdminStepStats = {
  from: window.from,
  to: window.to,
  steps: [
    {
      workflow: "fulfill-order",
      step: "label",
      count: 5,
      runs: 4,
      p50: 300,
      p95: 900,
      p99: 980,
      max: 1000,
    },
  ],
};
const errorStats: AdminErrorStats = {
  ...window,
  failed: 1,
  groups: 1,
  errors: [
    {
      workflow: "fulfill-order",
      step: "label",
      name: "Error",
      message: "The carrier answered 500",
      runs: 1,
      first: "2026-11-10T10:00:01.000Z",
      last: "2026-11-10T10:00:01.000Z",
      series: [0, 1],
    },
  ],
};

/** Revision 9: what an API measures of itself, and the end of its log. */
const metrics: AdminMetrics = {
  instance: { id: "instance-1" },
  now: "2026-11-10T10:00:30.000Z",
  startedAt: "2026-11-10T09:00:00.000Z",
  window: "1h",
  bucket: "1m",
  buckets: ["2026-11-10T09:59:00.000Z", "2026-11-10T10:00:00.000Z"],
  from: "2026-11-10T09:59:00.000Z",
  durationBounds: [5, 10, 25],
  process: {
    rss: [110.5, 112],
    heapUsed: [50, 52.5],
    cpu: [0.05, null],
    eventLoopP50: [0.2, null],
    eventLoopP99: [3.1, null],
    current: { rss: 112, heapUsed: 52.5, cpu: 0.04, eventLoopP50: 0.1, eventLoopP99: 2 },
  },
  routes: [
    {
      method: "POST",
      route: "/orders",
      requests: [4, 1],
      clientErrors: [1, 0],
      serverErrors: [0, 0],
      p95: [24.5, 9],
      durations: { p50: 8, p95: 24, p99: 25 },
    },
  ],
  unmatched: [0, 2],
};
const logs: AdminLogs = {
  instance: { id: "instance-1" },
  lines: [
    {
      seq: 12,
      time: "2026-11-10T10:00:01.000Z",
      level: "warn",
      message: "A wake-up failed",
      traceId: null,
      runId: RUN,
      text: '{"level":40,"msg":"A wake-up failed"}',
      truncated: false,
    },
  ],
  first: 1,
  last: 12,
  limits: { lines: 2000, bytes: 1048576, line: 8192 },
};

const summary = {
  id: RUN,
  workflow: "fulfill-order",
  version: 1,
  status: "failed" as const,
  createdAt: "2026-11-10T10:00:00.000Z",
  finishedAt: "2026-11-10T10:00:01.000Z",
  wakeAt: null,
};
const runs: AdminRuns = { runs: [summary], next: null };
const run: AdminRun = {
  ...summary,
  input: { order: 1 },
  output: null,
  error: { name: "Error", message: "answered 500" },
  leaseUntil: null,
  steps: [
    {
      key: "label",
      kind: "step",
      status: "failed",
      attempts: 3,
      wakeAt: null,
      startedAt: "2026-11-10T10:00:00.100Z",
      finishedAt: "2026-11-10T10:00:01.000Z",
    },
  ],
  truncated: false,
};
const step: AdminStep = {
  ...run.steps[0]!,
  input: { url: "https://carrier.example" },
  output: null,
  error: { name: "Error", message: "answered 500" },
  event: null,
  match: null,
  matchedOccurrenceId: null,
};

/** A step whose output weighs `megabytes`, as JSON: a value the platform must not hold whole. */
const heavyStep = (megabytes: number) =>
  Buffer.from(JSON.stringify({ ...step, output: "x".repeat(megabytes * MEGABYTE) }));

/**
 * How the admin API of the test answers: as it should, as a project of revision 0 (no `meta`),
 * as one that refuses what it is sent (400), or as each failure of a real one.
 */
let mode:
  | "ok"
  | "slow"
  | "old"
  | "refuses"
  | "refuses-at-length"
  | "refuses-all"
  | "refuses-loudly"
  | "closed"
  | "garbage"
  | "redirect"
  | "silent"
  | "stalls"
  | "heavy"
  | "bomb"
  | "corrupt-gzip"
  | "corrupt-br"
  | "cut"
  | "reset"
  | "shipping"
  | "no-docs"
  | "not-openapi"
  | "writes-closed"
  | "refuses-values"
  | "before-15" = "ok";
const received: { path: string; query: string; authorization: string | undefined }[] = [];
/** The writes the admin API was sent, with their body as it came. */
const written: {
  method: string;
  path: string;
  type: string | undefined;
  authorization: string | undefined;
  body: unknown;
}[] = [];

/**
 * A write of the rows of the orders, as a project of revision 6 makes it: a row added or changed
 * is the first row with the values given, a row deleted is counted. Closed (`writes-closed`) as
 * an API without ADMIN_DATA_WRITES, or refusing the values (`refuses-values`) as Postgres does.
 */
function serveWrite(
  incoming: IncomingMessage,
  path: string,
  answer: (status: number, body: unknown) => void,
) {
  const chunks: Buffer[] = [];
  incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
  incoming.on("end", () => {
    const body = JSON.parse(Buffer.concat(chunks).toString() || "null") as {
      key?: Record<string, unknown>;
      keys?: unknown[];
      values?: Record<string, unknown>;
      rows?: Record<string, unknown>[];
    };
    written.push({
      method: incoming.method ?? "",
      path: decodeURIComponent(new URL(incoming.url ?? "/", "http://admin").pathname),
      type: incoming.headers["content-type"],
      authorization: incoming.headers.authorization,
      body,
    });
    if (mode === "writes-closed") {
      return answer(403, { statusCode: 403, message: "Writing the data is closed here" });
    }
    if (mode === "refuses-values") {
      return answer(400, {
        statusCode: 400,
        message: 'invalid input syntax for type integer: "two"',
      });
    }
    // Revision 15: rows added by the hundred, each the first row with its values.
    if (path === "/admin/v1/tables/orders/rows/batch" && incoming.method === "POST") {
      return answer(201, {
        rows: (body.rows ?? []).map((values) => ({ ...rows.rows[0], ...values })),
      });
    }
    if (path !== "/admin/v1/tables/orders/rows") {
      return answer(404, { statusCode: 404, message: "No such table" });
    }
    const row = { ...rows.rows[0], ...body.values };
    if (incoming.method === "POST") {
      return answer(201, { row });
    }
    if (incoming.method === "PATCH") {
      return body.key?.id === RUN
        ? answer(200, { row })
        : answer(404, { statusCode: 404, message: "No such row" });
    }
    return answer(200, { deleted: body.keys?.length ?? 0 });
  });
}

function serveAdminApi(incoming: IncomingMessage, response: ServerResponse) {
  const url = new URL(incoming.url ?? "/", "http://admin");
  received.push({
    path: decodeURIComponent(url.pathname),
    query: url.search,
    authorization: incoming.headers.authorization,
  });
  const answer = (status: number, body: unknown) =>
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (mode === "silent") {
    return;
  }
  if (mode === "stalls") {
    // The headers, the start of a body, then nothing: the timeout must cover the body too.
    response.writeHead(200, { "content-type": "application/json" });
    response.write('{"workflows": [');
    return;
  }
  if (mode === "redirect") {
    return response.writeHead(302, { location: "/elsewhere?token=a-secret#part" }).end();
  }
  // The OpenAPI of the API: public, served whether its admin API is open or not.
  if (url.pathname.endsWith("/docs-json")) {
    if (mode === "no-docs") {
      return answer(404, { statusCode: 404, message: "Not Found" });
    }
    return answer(200, mode === "not-openapi" ? { title: "API" } : OPENAPI);
  }
  if (mode === "closed") {
    return answer(404, { statusCode: 404, message: "Not Found" });
  }
  if (incoming.headers.authorization !== `Bearer ${KEY}`) {
    // Loudly: a body bigger than what a client buffers on its own, so that an unread one holds
    // its connection.
    const message = mode === "refuses-loudly" ? "x".repeat(MEGABYTE) : "A key is expected";
    return answer(401, { statusCode: 401, message });
  }
  if (mode === "garbage") {
    return answer(200, { something: "else" });
  }
  if (mode === "refuses-all" || (mode === "refuses" && url.pathname === "/admin/v1/runs")) {
    return answer(400, { statusCode: 400, message: "status: Invalid option" });
  }
  if (mode === "refuses-at-length" && url.pathname === "/admin/v1/runs") {
    return answer(400, { statusCode: 400, message: "x".repeat(5000) });
  }
  if (mode === "heavy" && url.pathname.includes("/steps/")) {
    const body = heavyStep(20);
    return response
      .writeHead(200, { "content-type": "application/json", "content-length": body.length })
      .end(body);
  }
  if (mode === "bomb" && url.pathname.includes("/steps/")) {
    // A few hundred kilobytes that inflate to 32 MB, sent with no length.
    return response
      .writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" })
      .end(gzipSync(heavyStep(32)));
  }
  if ((mode === "corrupt-gzip" || mode === "corrupt-br") && url.pathname.includes("/steps/")) {
    // Said compressed, sent plain: an answer that came, and that does not decompress.
    const encoding = mode === "corrupt-gzip" ? "gzip" : "br";
    return response
      .writeHead(200, { "content-type": "application/json", "content-encoding": encoding })
      .end(JSON.stringify(step));
  }
  if ((mode === "cut" || mode === "reset") && url.pathname.includes("/steps/")) {
    // The start of an answer, then, once the platform reads its body, the connection closed (FIN)
    // or reset (RST).
    const reset = mode === "reset";
    response.writeHead(200, { "content-type": "application/json" });
    response.write('{"key": "label", ');
    setTimeout(
      () => (reset ? response.socket?.resetAndDestroy() : response.socket?.destroy()),
      100,
    );
    return;
  }
  if (mode === "shipping" && url.pathname === "/admin/v1/meta") {
    return answer(200, { ...meta, revision: 2, app: { id: "shipping" } });
  }
  // An API of revision 2 of the app named in the path: it says which app it is, and describes it.
  const revision2 = /^\/r2\/([a-z]+)(\/admin\/v1\/.*)$/.exec(url.pathname);
  const path = revision2 ? revision2[2]! : decodeURIComponent(url.pathname);
  if (revision2 && path === "/admin/v1/meta") {
    // Before revision 15: the data without a filter `in`, rows added by the hundred, nor what
    // deleting a row does to those that point at it.
    const newer = ["rows.in", "rows.batch", "tables.onDelete"];
    return answer(200, {
      ...meta,
      revision: 2,
      features: ADMIN_FEATURES.filter((name) => mode !== "before-15" || !newer.includes(name)),
      app: { id: revision2[1] },
    });
  }
  if (revision2 && path === "/admin/v1/app") {
    return answer(200, descriptionOf(revision2[1]!));
  }
  if (incoming.method !== "GET") {
    return serveWrite(incoming, path, answer);
  }
  const old = mode === "old";
  if (old && ["/admin/v1/meta", "/admin/v1/engine"].includes(url.pathname)) {
    return answer(404, { statusCode: 404, message: `Cannot GET ${url.pathname}` });
  }
  const active = !old && url.searchParams.get("counts") === "active";
  // Revision 8: a window that ends before it starts, refused as the project does.
  const [from, to] = [url.searchParams.get("from"), url.searchParams.get("to")];
  if (path.startsWith("/admin/v1/stats/") && from && to && Date.parse(to) <= Date.parse(from)) {
    return answer(400, { statusCode: 400, message: "The window ends before it starts" });
  }
  const routes: Record<string, unknown> = {
    "/admin/v1/meta": meta,
    "/admin/v1/engine": engine,
    "/admin/v1/workflows": active ? activeWorkflows : workflows,
    "/admin/v1/runs": runs,
    "/admin/v1/runs/facets": {
      status: { failed: 1 },
      workflow: { "fulfill-order": 1 },
      version: { "1": 1 },
    },
    [`/admin/v1/runs/${RUN}`]: run,
    [`/admin/v1/runs/${RUN}/steps/label`]: step,
    [`/admin/v1/runs/${RUN}/steps/notify.3.send:mail#1`]: { ...step, key: "notify.3.send:mail#1" },
    "/admin/v1/tables": tables,
    "/admin/v1/tables/orders/rows": rows,
    "/admin/v1/stats/runs": runStats,
    "/admin/v1/stats/durations": durationStats,
    "/admin/v1/stats/steps": stepStats,
    "/admin/v1/stats/errors": errorStats,
    "/admin/v1/metrics": metrics,
    "/admin/v1/logs": logs,
  };
  const body = routes[path];
  const send = () =>
    body === undefined
      ? answer(404, { statusCode: 404, message: "No such run" })
      : answer(200, body);
  // Slow: requests made together are still in flight together.
  return mode === "slow" ? setTimeout(send, 100) : send();
}
const adminApi = createServer(serveAdminApi);

/** What an app of revision 2 says it runs: `api` fulfils orders, `shipping` ships them. */
function descriptionOf(app: string): AdminApp {
  const workflow = (slug: string, inRequest = false) => ({
    slug,
    name: slug,
    version: 1,
    inRequest,
    versions: [
      {
        version: 1,
        trigger: inRequest
          ? { type: "http", method: "POST", path: "/orders" }
          : { type: "event", event: "order.created" },
        emits: [],
        waits: [],
      },
    ],
  });
  return {
    id: app,
    port: app === "api" ? 3000 : 3001,
    serves:
      app === "api" ? { root: true, modules: [] } : { root: false, modules: ["orders/shipping"] },
    workflows:
      app === "api"
        ? [workflow("create-order", true), workflow("fulfill-order")]
        : app === "shipping"
          ? [workflow("ship-order")]
          : [workflow("elsewhere-only")],
    events: [{ name: "order.created", label: "Commande créée" }],
  };
}

/** Another host, which must never receive a key that was not sealed for it. */
const elsewhere: string[] = [];
const elsewhereApi = createServer((incoming, response) => {
  elsewhere.push(incoming.headers.authorization ?? "");
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(meta));
});

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** The 5 s of a call, made 200 ms for the test: the call still asks AbortSignal for its 5 s. */
function shortenTheTimeout() {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  return vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementation((ms) => timeout(ms === ADMIN_TIMEOUT_MS ? 200 : ms));
}

/** The API the projects of the tests declare. */
const MAIN_API = { slug: "api", name: "API principale", type: "api" } as const;

/** The package.json of an API of the tool, and of a site, as the platform reads their folder. */
const AN_API = JSON.stringify({
  dependencies: { "@nestjs/core": "^12.0.0", "@repo/workflow": "workspace:*" },
});
const A_SITE = JSON.stringify({ devDependencies: { vite: "^8.0.0" } });

/**
 * A commit on the default branch of a project, as a developer pushes it: files written, or
 * deleted (null).
 */
async function push(
  executor: FakeExecutor,
  id: string,
  files: Record<string, string | null>,
  branch = executor.workspaces.get(id)!.defaultBranch,
) {
  const workspace = executor.workspaces.get(id)!;
  await executor.commit(id, {
    branch,
    parent: workspace.branches.get(branch) ?? null,
    message: "chore: push",
    author: { name: "Ada", email: "ada@example.com" },
    changes: Object.entries(files).map(([path, content]) => ({ path, content })),
  });
}

/** A key as the platform sealed it before keys were bound to their environment: format v1. */
function sealedInVersion1(key: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(SECRET, "hex"), nonce);
  const sealed = Buffer.concat([cipher.update(key, "utf8"), cipher.final()]);
  return [
    "v1",
    ...[nonce, cipher.getAuthTag(), sealed].map((part) => part.toString("base64")),
  ].join(".");
}

type Api = () => ReturnType<typeof request>;

/**
 * Saves one of the four environments of a project as its form does, Production unless said: what
 * `body` says, and each application not deployed unless it says otherwise. The answer, with
 * `status`.
 */
async function saveFixed(
  api: Api,
  projectId: string,
  body: object,
  { slug = "production", status = 200 }: { slug?: string; status?: number } = {},
) {
  const { body: listed } = await api().get("/projects").expect(200);
  const project = (
    listed.projects as {
      id: string;
      applications: { id: string }[];
      environments: { id: string; slug: string }[];
    }[]
  ).find((item) => item.id === projectId)!;
  const environment = project.environments.find((item) => item.slug === slug)!;
  const deployments = project.applications.map((application) => ({
    application: application.id,
    deployed: false,
  }));
  return api()
    .put(`/projects/${projectId}/environments/${environment.id}`)
    .send({ deployments, ...body })
    .expect(status);
}

/**
 * Production protects `main` from the start (ADR 0020): taken off for the tests that write on it
 * as a developer writes on `dev`, which are not about the protection.
 */
async function openMain(api: Api, projectId: string) {
  await saveFixed(api, projectId, { name: "Production", protected: false });
}

describe("the projects of the platform and their environments", () => {
  let app: INestApplication;
  let db: Db;
  let adminUrl: string;
  let elsewhereUrl: string;

  const api = () => request(app.getHttpServer());
  const connections = promisify(adminApi.getConnections.bind(adminApi));

  /** The API of each project of a test, by project. */
  const apis = new Map<string, string>();
  /** The four environments of each project of a test, by their identifier, by project. */
  const fixed = new Map<string, Record<string, string>>();
  /** How many environments of each project `environment` saved. */
  const saved = new Map<string, number>();

  async function project(name = "Boutique") {
    const { body } = await api()
      .post("/projects")
      .send({ name, applications: [MAIN_API] })
      .expect(201);
    apis.set(body.id, body.applications[0].id);
    fixed.set(
      body.id,
      Object.fromEntries(
        body.environments.map((item: { slug: string; id: string }) => [item.slug, item.id]),
      ),
    );
    return body.id as string;
  }

  /** The id of one of the four environments of a project, Staging unless said. */
  const fixedOf = (projectId: string, slug = "staging") =>
    fixed.get(projectId)?.[slug] ?? "0198f0b2-0000-7000-8000-000000000002";

  /** The body that saves an environment deploying the API of its project at `url`, with `key`. */
  const environmentBody = (
    projectId: string,
    {
      url = adminUrl,
      key = KEY,
      name = "Staging",
    }: { url?: string; key?: string; name?: string } = {},
  ) => ({
    name,
    key,
    deployments: [
      {
        application: apis.get(projectId) ?? "0198f0b2-0000-7000-8000-000000000001",
        deployed: true,
        url,
      },
    ],
  });

  /**
   * Staging, then Production at the next call for the same project, saved to deploy the API of
   * the project at `url`, with `key`: the two environments the platform reads by their key.
   */
  async function environment(
    projectId: string,
    options: { url?: string; key?: string; name?: string } = {},
  ) {
    const count = saved.get(projectId) ?? 0;
    const slot = (["staging", "production"] as const)[count];
    if (slot === undefined) {
      throw new Error("A project has two environments the platform reads by their key");
    }
    saved.set(projectId, count + 1);
    const id = fixedOf(projectId, slot);
    await api()
      .put(`/projects/${projectId}/environments/${id}`)
      .send(
        environmentBody(projectId, {
          name: slot === "staging" ? "Staging" : "Production",
          ...options,
        }),
      )
      .expect(200);
    return id;
  }

  /** The health of an environment, read now. */
  const healthOf = (projectId: string, environmentId: string) =>
    api().get(`/projects/${projectId}/environments/${environmentId}/health`);

  /** An environment as stored: the key its APIs share, sealed, and the addresses it goes to. */
  async function keyRowOf(environmentId: string) {
    const [row] = await db
      .select()
      .from(environmentsTable)
      .where(eq(environmentsTable.id, environmentId));
    return row!;
  }

  beforeAll(async () => {
    adminUrl = await listen(adminApi);
    elsewhereUrl = await listen(elsewhereApi);
    // Its fake admin APIs are on this machine, which `public` refuses.
    app = await startApp({
      env: { ENVIRONMENT_KEYS_SECRET: SECRET, ENVIRONMENT_ADDRESSES: "any" },
    });
    // Listening once: supertest would bind a server per request, one request after the other.
    await app.listen(0, "127.0.0.1");
    db = app.get<Db>(DB);
  });

  beforeEach(async () => {
    mode = "ok";
    received.length = 0;
    written.length = 0;
    elsewhere.length = 0;
    app.get(AdminClient).forget();
    await db.delete(projectsTable);
  });

  afterAll(async () => {
    await app.close();
    for (const server of [adminApi, elsewhereApi]) {
      server.closeAllConnections();
      server.close();
    }
  });

  it("creates a project with its four environments, and never gives back a key", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId, { url: `${adminUrl}/admin/v1/` });
    const unsaved = {
      icon: null,
      createdAt: expect.any(String),
      deployments: [],
    };

    const { body } = await api().get("/projects").expect(200);

    expect(body.projects).toEqual([
      {
        id: projectId,
        slug: "boutique",
        name: "Boutique",
        icon: null,
        color: null,
        description: "",
        tags: [],
        group: null,
        createdAt: expect.any(String),
        applications: [
          {
            id: expect.any(String),
            slug: "api",
            name: "API principale",
            type: "api",
            group: null,
            missingSince: null,
            upcoming: false,
          },
        ],
        // ADR 0020, in this order: Local and Dev on `dev`, Staging and Production protected.
        environments: [
          {
            ...unsaved,
            id: fixedOf(projectId, "local"),
            slug: "local",
            name: "Local",
            color: "green",
            branch: "dev",
            protected: false,
            deployedByTool: false,
            readByBrowser: true,
          },
          {
            ...unsaved,
            id: fixedOf(projectId, "dev"),
            slug: "dev",
            name: "Dev",
            color: "teal",
            branch: "dev",
            protected: false,
            deployedByTool: true,
            readByBrowser: false,
          },
          {
            id: environmentId,
            slug: "staging",
            name: "Staging",
            icon: null,
            color: "slate",
            branch: "staging",
            protected: true,
            deployedByTool: false,
            readByBrowser: false,
            createdAt: expect.any(String),
            deployments: [
              {
                applicationId: body.projects[0].applications[0].id,
                url: adminUrl,
                keySetAt: expect.any(String),
              },
            ],
          },
          {
            ...unsaved,
            id: fixedOf(projectId, "production"),
            slug: "production",
            name: "Production",
            color: null,
            branch: "main",
            protected: true,
            deployedByTool: false,
            readByBrowser: false,
          },
        ],
      },
    ]);
    expect(JSON.stringify(body)).not.toContain(KEY);
    const row = await keyRowOf(environmentId);
    // Sealed, and bound to its environment and its addresses: a copy of the database gives no
    // key (ADR 0022).
    expect(row.adminKey).not.toContain(KEY);
    expect(row.adminKey?.startsWith("v2.")).toBe(true);
    expect(row.keyUrls).toEqual([adminUrl]);
  });

  it("keeps an address as its origin and its path, normalized", async () => {
    const projectId = await project();
    const port = new URL(adminUrl).port;
    await environment(projectId, { url: `HTTP://127.0.0.1:${port}/api/../admin/v1/` });

    const { body } = await api().get("/projects").expect(200);

    expect(body.projects[0].environments[2].deployments[0].url).toBe(adminUrl);
  });

  it.each([
    ["a project without a name", "/projects", { name: "  " }],
    [
      "an environment whose key is too short",
      "environments",
      { name: "Staging", url: "http://localhost:3000", key: "short" },
    ],
    [
      "an environment whose key holds a line break",
      "environments",
      { name: "Staging", url: "http://localhost:3000", key: `${KEY}\n${KEY}` },
    ],
    [
      "an environment whose key is too long",
      "environments",
      { name: "Staging", url: "http://localhost:3000", key: "k".repeat(513) },
    ],
    [
      "an environment at an address that is no http",
      "environments",
      { name: "Staging", url: "ftp://host", key: KEY },
    ],
    [
      "an environment at an address with credentials",
      "environments",
      { name: "Staging", url: "http://user:password@localhost:3000", key: KEY },
    ],
    [
      // The suffix /admin/v1/<what is read> would go in the query, and the path be anything.
      "an environment at an address with a query",
      "environments",
      { name: "Staging", url: "http://localhost:3000/latest/meta-data?", key: KEY },
    ],
    [
      "an environment at an address with a fragment",
      "environments",
      { name: "Staging", url: "http://169.254.169.254/latest/meta-data/#", key: KEY },
    ],
    [
      "an environment at an address too long",
      "environments",
      { name: "Staging", url: `http://localhost:3000/${"a".repeat(2048)}`, key: KEY },
    ],
    [
      "an environment without a name",
      "environments",
      { name: "", url: "http://localhost:3000", key: KEY },
    ],
  ])("refuses %s", async (_name, path, payload) => {
    if (path === "/projects") {
      await api().post(path).send(payload).expect(400);
      return;
    }
    const projectId = await project();

    await api()
      .put(`/projects/${projectId}/environments/${fixedOf(projectId)}`)
      .send(environmentBody(projectId, payload as { name: string; url: string; key: string }))
      .expect(400);
  });

  it.each(["", "pas une adresse"])(
    "refuses an environment at %j, which is no address, with the message of the field",
    async (url) => {
      const projectId = await project();

      const { body } = await api()
        .put(`/projects/${projectId}/environments/${fixedOf(projectId)}`)
        .send(environmentBody(projectId, { url }))
        .expect(400);

      expect(body.message).toEqual(["deployments.0.url: An address in http:// or https://"]);
    },
  );

  it("refuses an environment in the body of before applications: an address and a key alone", async () => {
    const projectId = await project();

    await api()
      .put(`/projects/${projectId}/environments/${fixedOf(projectId)}`)
      .send({ name: "Staging", url: adminUrl, key: KEY })
      .expect(400);
    expect(received).toEqual([]);
  });

  it("refuses two environments of one name in a project", async () => {
    const projectId = await project();

    await api()
      .put(`/projects/${projectId}/environments/${fixedOf(projectId)}`)
      .send(environmentBody(projectId, { name: "Production" }))
      .expect(409);
  });

  // The four environments come and go with their project (G6).
  it("adds no environment to a project, and deletes none alone", async () => {
    const projectId = await project();

    await api()
      .post(`/projects/${projectId}/environments`)
      .send(environmentBody(projectId))
      .expect(404);
    await api()
      .delete(`/projects/${projectId}/environments/${fixedOf(projectId)}`)
      .expect(404);

    const { body } = await api().get("/projects").expect(200);
    expect(body.projects[0].environments.map((item: { slug: string }) => item.slug)).toEqual([
      "local",
      "dev",
      "staging",
      "production",
    ]);
  });

  it("reads the health of an environment under its own project only, read a moment before or not", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    await healthOf(projectId, environmentId).expect(200);

    // Within the 5 s its health is kept: still the environment of that project alone.
    const { body } = await healthOf(randomUUID(), environmentId).expect(404);
    expect(body.message).toBe("No such environment in this project");
  });

  it("says an environment is up, with all its runs by status, and calls it with its key", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);

    const { body } = await healthOf(projectId, environmentId).expect(200);

    expect(body.environment).toMatchObject({
      state: "up",
      runs: { running: 1, waiting: 1 },
      counts: "active",
      recent: { hours: 24, runs: 9, failed: 1 },
      workflows: 2,
      revision: 1,
    });
    expect(received).toContainEqual({
      path: "/admin/v1/meta",
      query: "",
      authorization: `Bearer ${KEY}`,
    });
    expect(received).toContainEqual({
      path: "/admin/v1/workflows",
      query: "?counts=active",
      authorization: `Bearer ${KEY}`,
    });
    expect(received.every((call) => call.authorization === `Bearer ${KEY}`)).toBe(true);
  });

  it("reads a project of revision 0, which has no meta, with all its counts", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    const base = `/projects/${projectId}/environments/${environmentId}`;
    mode = "old";

    const health = await api().get(`${base}/health`).expect(200);
    const read = await api().get(`${base}/meta`).expect(200);
    const engineOf = await api().get(`${base}/engine`).expect(424);

    expect(health.body.environment).toMatchObject({
      state: "up",
      runs: { completed: 5, failed: 1, waiting: 1 },
      counts: "all",
      recent: null,
      workflows: 2,
      revision: 0,
    });
    expect(read.body).toMatchObject({ revision: 0, features: [] });
    expect(engineOf.body).toMatchObject({ statusCode: 424, problem: "outdated" });
    // What it said of its revision is kept: the meta is asked once.
    expect(received.filter((call) => call.path === "/admin/v1/meta")).toHaveLength(1);
    // Told from a closed API by an empty page of runs, not by counting every run twice.
    expect(received.filter((call) => call.path === "/admin/v1/workflows")).toHaveLength(1);
  });

  it("asks an environment its revision again once a minute has passed", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    const state = () => {
      app.get(EnvironmentHealthService).forget();
      return healthOf(projectId, environmentId).expect(200);
    };
    const metas = () => received.filter((call) => call.path === "/admin/v1/meta");
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    try {
      await state();
      clock.mockReturnValue(start + 59_000);
      await state();
      expect(metas()).toHaveLength(1);

      clock.mockReturnValue(start + 61_000);
      await state();
      // A deploy may have changed it: what it serves is read again.
      expect(metas()).toHaveLength(2);
    } finally {
      clock.mockRestore();
    }
  });

  it("relays the meta and the engine of a project of revision 1", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    const base = `/projects/${projectId}/environments/${environmentId}`;

    const read = await api().get(`${base}/meta`).expect(200);
    const engineOf = await api().get(`${base}/engine`).expect(200);
    const workflowsOf = await api().get(`${base}/workflows`).expect(200);

    expect(read.body).toEqual(meta);
    expect(engineOf.body).toEqual(engine);
    expect(workflowsOf.body).toEqual(activeWorkflows);
  });

  it("asks an environment once what several pages ask it at the same time", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    const base = `/projects/${projectId}/environments/${environmentId}`;
    // Connections to Postgres open beforehand: opening one takes longer than the answers wait.
    await Promise.all([1, 2, 3].map(() => db.execute(sql`select pg_sleep(0.05)`)));
    mode = "slow";

    const [health, workflowsOf, engineOf] = await Promise.all([
      api().get(`${base}/health`).expect(200),
      api().get(`${base}/workflows`).expect(200),
      api().get(`${base}/engine`).expect(200),
    ]);

    expect(health.body.environment).toMatchObject({ state: "up", workflows: 2 });
    expect(workflowsOf.body).toEqual(activeWorkflows);
    expect(engineOf.body).toEqual(engine);
    expect(received.map((call) => `${call.path}${call.query}`).toSorted()).toEqual([
      "/admin/v1/engine",
      "/admin/v1/meta",
      "/admin/v1/workflows?counts=active",
    ]);
  });

  it("answers 400 when the project refuses what the platform sends", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    mode = "refuses";

    const { body } = await api()
      .get(`/projects/${projectId}/environments/${environmentId}/runs?status=failed`)
      .expect(400);

    expect(body.message).toMatch(/refuses this request: status: Invalid option/);
  });

  it("repeats no more than the start of a refusal", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    mode = "refuses-at-length";

    const { body } = await api()
      .get(`/projects/${projectId}/environments/${environmentId}/runs`)
      .expect(400);

    expect(body.message).toMatch(/refuses this request: x+…$/);
    expect(body.message.length).toBeLessThan(400);
  });

  it("keeps a 400 of the project a problem of the environment where the platform made the request", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    mode = "refuses-all";

    const { body } = await healthOf(projectId, environmentId).expect(200);

    expect(body.applications[0]).toMatchObject({
      state: "failed",
      message: "The admin API answered 400",
    });
  });

  it.each([
    ["refuses the key", { key: "another-key-of-the-admin-api-entirely" }, "ok", "refused", /./],
    ["has its admin API closed", {}, "closed", "closed", /./],
    ["answers out of the contract", {}, "garbage", "incompatible", /./],
    // A connection tried, and refused: not a port that fetch refuses on its own (a bad port).
    [
      "is not there",
      { url: `http://${nowhere}` },
      "ok",
      "unreachable",
      /cannot be reached: ECONNREFUSED$/,
    ],
  ] as const)(
    "says what is wrong with an environment that %s",
    async (_name, options, answers, state, message) => {
      const projectId = await project();
      const environmentId = await environment(projectId, options);
      mode = answers;

      const { body } = await healthOf(projectId, environmentId).expect(200);

      expect(body.applications[0]).toMatchObject({
        state,
        message: expect.stringMatching(message),
      });
    },
  );

  it("reads the health again once its environment is saved with another key", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId, {
      key: "another-key-of-the-admin-api-entirely",
    });
    const path = `/projects/${projectId}/environments/${environmentId}`;

    const before = await healthOf(projectId, environmentId).expect(200);
    await api().put(path).send(environmentBody(projectId)).expect(200);
    // Within the 5 s the first one is shared: read again, with the key given now.
    const after = await healthOf(projectId, environmentId).expect(200);

    expect(before.body.applications[0]).toMatchObject({ state: "refused" });
    expect(after.body.applications[0]).toMatchObject({ state: "up" });
  });

  it("does not follow a redirect, which could carry the key elsewhere, and says where it leads", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    mode = "redirect";

    const { body: health } = await healthOf(projectId, environmentId).expect(200);
    const body = health.applications[0];

    expect(body).toMatchObject({ state: "failed", message: expect.stringMatching(/redirect/) });
    // Its address and path, not what its query or fragment carry.
    expect(body.message).toContain(`${adminUrl}/elsewhere`);
    expect(JSON.stringify(health)).not.toContain("a-secret");
    expect(received.map((item) => item.path)).toEqual(["/admin/v1/meta"]);
  });

  it.each([
    ["does not answer within 5 s", "silent"],
    ["starts an answer and never ends it", "stalls"],
  ] as const)("gives up on an environment that %s", async (_name, answers) => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    mode = answers;
    const clock = shortenTheTimeout();
    const started = Date.now();
    try {
      const { body } = await healthOf(projectId, environmentId).expect(200);

      expect(body.applications[0]).toMatchObject({
        state: "unreachable",
        message: expect.stringMatching(/within 5 s/),
      });
      expect(clock).toHaveBeenCalledWith(5000);
      // Given up when the signal of the call ran out, not on another timer.
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      clock.mockRestore();
    }
  });

  it.each([
    ["sent whole", "heavy"],
    ["compressed, that inflates beyond it", "bomb"],
  ] as const)(
    "refuses an answer larger than 16 MB, %s",
    { timeout: 20_000 },
    async (_name, answers) => {
      const projectId = await project();
      const environmentId = await environment(projectId);
      mode = answers;

      const { body } = await api()
        .get(`/projects/${projectId}/environments/${environmentId}/runs/${RUN}/steps/label`)
        .expect(424);

      expect(body).toEqual({
        statusCode: 424,
        problem: "failed",
        message: expect.stringMatching(/larger than 16 MB/),
      });
    },
  );

  it.each([
    ["gzip", "corrupt-gzip"],
    ["br", "corrupt-br"],
  ] as const)(
    "says an answer that does not decompress (%s) failed, not that the environment is out of reach",
    async (_encoding, answers) => {
      const projectId = await project();
      const environmentId = await environment(projectId);
      mode = answers;

      const { body } = await api()
        .get(`/projects/${projectId}/environments/${environmentId}/runs/${RUN}/steps/label`)
        .expect(424);

      expect(body).toEqual({
        statusCode: 424,
        problem: "failed",
        message: expect.stringMatching(
          /^The answer of runs\/.+\/steps\/label cannot be read: (Z_DATA_ERROR|ERR__ERROR_FORMAT_PADDING_2)$/,
        ),
      });
    },
  );

  it.each([
    ["closed", "cut"],
    ["reset", "reset"],
  ] as const)(
    "says an environment whose connection is %s halfway through an answer is out of reach",
    async (_name, answers) => {
      const projectId = await project();
      const environmentId = await environment(projectId);
      mode = answers;

      const { body } = await api()
        .get(`/projects/${projectId}/environments/${environmentId}/runs/${RUN}/steps/label`)
        .expect(424);

      expect(body).toEqual({
        statusCode: 424,
        problem: "unreachable",
        message: `${adminUrl} cannot be reached: ${answers === "cut" ? "UND_ERR_SOCKET" : "ECONNRESET"}`,
      });
    },
  );

  it("lets go of the connection of an answer it does not read", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId, {
      key: "another-key-of-the-admin-api-entirely",
    });
    mode = "refuses-loudly";

    for (let poll = 0; poll < 20; poll += 1) {
      app.get(EnvironmentHealthService).forget();
      await healthOf(projectId, environmentId).expect(200);
    }

    // Each refusal read or cancelled: the connections are reused or closed, not held.
    await vi.waitFor(async () => expect(await connections()).toBeLessThan(5), { timeout: 2000 });
  });

  it("relays the runs with their filters, a run, and a step whose key has to be encoded", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    const base = `/projects/${projectId}/environments/${environmentId}`;

    const listed = await api()
      .get(`${base}/runs?workflow=fulfill-order&status=failed&limit=10`)
      .expect(200);
    const read = await api().get(`${base}/runs/${RUN}`).expect(200);
    const one = await api().get(`${base}/runs/${RUN}/steps/label`).expect(200);
    const odd = await api()
      .get(`${base}/runs/${RUN}/steps/${encodeURIComponent("notify.3.send:mail#1")}`)
      .expect(200);
    const workflowsOf = await api().get(`${base}/workflows`).expect(200);

    expect(listed.body).toEqual(runs);
    expect(received[0]).toMatchObject({
      path: "/admin/v1/runs",
      query: "?workflow=fulfill-order&status=failed&limit=10",
    });
    expect(read.body).toEqual(run);
    expect(one.body).toEqual(step);
    expect(odd.body.key).toBe("notify.3.send:mail#1");
    expect(workflowsOf.body).toEqual(activeWorkflows);
  });

  it("answers 424 with the problem when the environment cannot be read", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId, {
      key: "another-key-of-the-admin-api-entirely",
    });

    const { body } = await api()
      .get(`/projects/${projectId}/environments/${environmentId}/runs`)
      .expect(424);

    expect(body).toEqual({ statusCode: 424, problem: "refused", message: expect.any(String) });
  });

  it("says a closed admin API when a run is asked of it, not a missing run", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    mode = "closed";

    const { body } = await api()
      .get(`/projects/${projectId}/environments/${environmentId}/runs/${RUN}`)
      .expect(424);

    expect(body).toEqual({ statusCode: 424, problem: "closed", message: expect.any(String) });
  });

  it("answers 404 for a run the environment does not have, a project or an environment that does not exist", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    const other = "0198f0b2-7f1c-7a3e-9b2d-000000000000";

    await api()
      .get(`/projects/${projectId}/environments/${environmentId}/runs/${other}`)
      .expect(404);
    await healthOf(projectId, other).expect(404);
    await healthOf(other, environmentId).expect(404);
    await api()
      .put(`/projects/${other}/environments/${environmentId}`)
      .send(environmentBody(other))
      .expect(404);
  });

  it("never puts a key in what it answers, even one that cannot be sent", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    // Stored before keys were checked: a line break makes it no header value.
    const broken = `${KEY}\n${KEY}`;
    const sealed = app.get(KeyVault).seal(broken, environmentBinding(environmentId, [adminUrl]));
    await db
      .update(environmentsTable)
      .set({ adminKey: sealed })
      .where(eq(environmentsTable.id, environmentId));
    const base = `/projects/${projectId}/environments/${environmentId}`;

    const health = await api().get(`${base}/health`).expect(200);
    const listed = await api().get(`${base}/runs`).expect(424);

    expect(health.body.applications[0].state).not.toBe("up");
    expect(JSON.stringify(health.body)).not.toContain(KEY);
    expect(JSON.stringify(listed.body)).not.toContain(KEY);
  });

  it("opens a key for the environment and the addresses it was sealed for, and no other", async () => {
    const projectId = await project();
    const moved = await environment(projectId);
    const production = await environment(projectId);
    // In another project: a key copied from one project to another.
    const atelier = await project("Atelier");
    const other = await environment(atelier);
    // Someone who can write the table, without the secret: an address changed, a key copied.
    await db
      .update(deploymentsTable)
      .set({ url: elsewhereUrl })
      .where(eq(deploymentsTable.environmentId, moved));
    await db
      .update(environmentsTable)
      .set({ adminKey: (await keyRowOf(production)).adminKey })
      .where(eq(environmentsTable.id, other));

    await healthOf(projectId, moved).expect(500);
    await healthOf(atelier, other).expect(500);

    expect(elsewhere).toEqual([]);
    expect(received).toEqual([]);
  });

  it("never sends a key sealed before keys were bound: it is given again", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    await db
      .update(environmentsTable)
      .set({ adminKey: sealedInVersion1(KEY) })
      .where(eq(environmentsTable.id, environmentId));

    const { body } = await healthOf(projectId, environmentId).expect(500);

    expect(JSON.stringify(body)).not.toContain(KEY);
    expect(received).toEqual([]);
  });

  // A uuid in capitals is the same uuid: the route takes it, and Postgres finds the row.
  it("reads an environment whose id is written in capitals", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    const base = `/projects/${projectId}/environments/${environmentId.toUpperCase()}`;

    const health = await api().get(`${base}/health`).expect(200);
    const listed = await api().get(`${base}/runs`).expect(200);

    expect(health.body.environment.state).toBe("up");
    expect(listed.body).toEqual(runs);
  });

  it("reads the routes of an API from the OpenAPI it serves, without its key", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);

    const { body } = await api()
      .get(
        `/projects/${projectId}/environments/${environmentId}/applications/${apis.get(projectId)}/routes`,
      )
      .expect(200);

    expect(body.readAt).toEqual(expect.any(String));
    expect(
      body.routes.map((route: { method: string; path: string }) => `${route.method} ${route.path}`),
    ).toEqual(["GET /admin/v1/meta", "GET /orders", "POST /orders", "GET /orders/{id}"]);
    // Those of the admin API, listed and marked (ADR 0022).
    expect(body.routes.map((route: { system: boolean }) => route.system)).toEqual([
      true,
      false,
      false,
      false,
    ]);
    expect(body.routes[2]).toMatchObject({
      summary: "Créer une commande",
      body: { required: true, schema: { title: "CreateOrderBody" } },
    });
    expect(received).toEqual([{ path: "/docs-json", query: "", authorization: undefined }]);
  });

  it.each([
    ["serves no OpenAPI", "no-docs", "outdated"],
    ["serves something else", "not-openapi", "incompatible"],
  ] as const)("says what is wrong with an API that %s", async (_name, answers, problem) => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    mode = answers;

    const { body } = await api()
      .get(
        `/projects/${projectId}/environments/${environmentId}/applications/${apis.get(projectId)}/routes`,
      )
      .expect(424);

    expect(body).toMatchObject({ statusCode: 424, problem });
  });

  it("answers 404 for an application that is not an API deployed in the environment", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    const other = "0198f0b2-7f1c-7a3e-9b2d-000000000000";

    await api()
      .get(`/projects/${projectId}/environments/${environmentId}/applications/${other}/routes`)
      .expect(404);
    expect(received).toEqual([]);
  });

  it("saves views of the runs of a project, lists them in their order, renames and changes them, and removes them", async () => {
    const projectId = await project();
    const views = `/projects/${projectId}/views`;

    const { body: failing } = await api()
      .post(views)
      .send({ name: "Échecs du jour", query: { status: "failed", since: "24h" } })
      .expect(201);
    const { body: slow } = await api()
      .post(views)
      .send({ name: "Lents", query: { duration: ">10s", sort: "longest" } })
      .expect(201);
    await api().post(views).send({ name: "Lents", query: {} }).expect(409);
    const { body: renamed } = await api()
      .patch(`${views}/${slow.id}`)
      .send({ name: "Les plus lents" })
      .expect(200);
    const { body: changed } = await api()
      .patch(`${views}/${failing.id}`)
      .send({ query: { status: "failed,cancelled", since: "7j" } })
      .expect(200);
    await api().patch(`${views}/${slow.id}`).send({ name: "Échecs du jour" }).expect(409);
    const { body: listed } = await api().get(views).expect(200);

    expect(listed.views.map((view: { name: string }) => view.name)).toEqual([
      "Échecs du jour",
      "Les plus lents",
    ]);
    expect(renamed.query).toEqual({ duration: ">10s", sort: "longest" });
    expect(changed).toMatchObject({
      name: "Échecs du jour",
      query: { status: "failed,cancelled", since: "7j" },
    });

    await api().delete(`${views}/${slow.id}`).expect(204);
    await api().delete(`${views}/${slow.id}`).expect(404);
    expect((await api().get(views).expect(200)).body.views).toHaveLength(1);
    // With its project, its views go.
    await api().delete(`/projects/${projectId}`).expect(204);
    await api().get(views).expect(404);
  });

  it.each([
    ["no name", { name: " ", query: {} }],
    ["a condition the page does not know", { name: "Vue", query: { colour: "red" } }],
    ["an order it does not know", { name: "Vue", query: { sort: "alpha" } }],
    ["a version that is no number", { name: "Vue", query: { version: "2" } }],
  ])("refuses a view with %s", async (_name, body) => {
    const projectId = await project();

    await api().post(`/projects/${projectId}/views`).send(body).expect(400);
  });

  it("refuses a change of a view that says neither its name nor its conditions", async () => {
    const projectId = await project();
    const { body: view } = await api()
      .post(`/projects/${projectId}/views`)
      .send({ name: "Échecs", query: { status: "failed" } })
      .expect(201);

    const { body } = await api()
      .patch(`/projects/${projectId}/views/${view.id}`)
      .send({})
      .expect(400);

    expect(body.message).toEqual([expect.stringContaining("Give the view a name or conditions")]);
    const { body: listed } = await api().get(`/projects/${projectId}/views`).expect(200);
    expect(listed.views).toEqual([view]);
  });

  it("keeps fifty views at most by project, even saved at once", async () => {
    const projectId = await project();
    for (let index = 0; index < 49; index++) {
      await api()
        .post(`/projects/${projectId}/views`)
        .send({ name: `Vue ${index}`, query: {} })
        .expect(201);
    }

    const statuses = await Promise.all(
      ["Dernière A", "Dernière B"].map(
        async (name) =>
          (await api().post(`/projects/${projectId}/views`).send({ name, query: {} })).status,
      ),
    );

    expect(statuses.toSorted((a, b) => a - b)).toEqual([201, 400]);
  });

  it("answers 404 for the views of a project, or a view, that does not exist", async () => {
    const projectId = await project();
    const other = "0198f0b2-7f1c-7a3e-9b2d-000000000000";

    await api().get(`/projects/${other}/views`).expect(404);
    await api().post(`/projects/${other}/views`).send({ name: "Vue", query: {} }).expect(404);
    await api().patch(`/projects/${projectId}/views/${other}`).send({ name: "Vue" }).expect(404);
    await api().delete(`/projects/${projectId}/views/${other}`).expect(404);
  });

  it("hides workflows from the statistics of a project, once each, shows them again, and forgets them with it (ADR 0022)", async () => {
    const projectId = await project();
    const hidden = `/projects/${projectId}/hidden-stats`;

    expect((await api().get(hidden).expect(200)).body).toEqual({ workflows: [] });
    await api().put(`${hidden}/send-reminders`).expect(200);
    const { body: both } = await api().put(`${hidden}/fulfill-order`).expect(200);
    // Asked again, or by two tabs at once: hidden once.
    const again = await Promise.all(
      [1, 2].map(async () => (await api().put(`${hidden}/fulfill-order`)).status),
    );

    expect(both).toEqual({ workflows: ["fulfill-order", "send-reminders"] });
    expect(again).toEqual([200, 200]);
    expect((await api().get(hidden).expect(200)).body.workflows).toEqual([
      "fulfill-order",
      "send-reminders",
    ]);

    const { body: shown } = await api().delete(`${hidden}/fulfill-order`).expect(200);
    expect(shown).toEqual({ workflows: ["send-reminders"] });
    // Shown already: nothing to do.
    await api().delete(`${hidden}/fulfill-order`).expect(200);

    await api().delete(`/projects/${projectId}`).expect(204);
    await api().get(hidden).expect(404);
  });

  it("refuses to hide what is no slug of a workflow, or more than 200 workflows, even at once", async () => {
    const projectId = await project();
    const hidden = `/projects/${projectId}/hidden-stats`;
    await api().put(`${hidden}/Fulfill_Order`).expect(400);
    await api()
      .put(`${hidden}/${"a".repeat(101)}`)
      .expect(400);
    for (let index = 0; index < 199; index++) {
      await api().put(`${hidden}/workflow-${index}`).expect(200);
    }

    const statuses = await Promise.all(
      ["last-a", "last-b"].map(async (slug) => (await api().put(`${hidden}/${slug}`)).status),
    );

    expect(statuses.toSorted((a, b) => a - b)).toEqual([200, 400]);
    expect((await api().get(hidden).expect(200)).body.workflows).toHaveLength(200);
  });

  it("answers 404 for the hidden workflows of a project that does not exist", async () => {
    const other = "0198f0b2-7f1c-7a3e-9b2d-000000000000";

    await api().get(`/projects/${other}/hidden-stats`).expect(404);
    await api().put(`/projects/${other}/hidden-stats/fulfill-order`).expect(404);
    await api().delete(`/projects/${other}/hidden-stats/fulfill-order`).expect(404);
  });

  it("removes a project with its environments", async () => {
    const projectId = await project();
    const kept = await environment(projectId);

    await api().delete(`/projects/${projectId}`).expect(204);

    await healthOf(projectId, kept).expect(404);
    expect(await db.select().from(environmentsTable)).toEqual([]);
    // With the project, its applications, and where each environment deployed them.
    expect(await db.select().from(applicationsTable)).toEqual([]);
    expect(await db.select().from(deploymentsTable)).toEqual([]);
  });

  it("deploys the API of the project in each environment, which it declares once", async () => {
    const projectId = await project();
    const [staging, production] = await Promise.all([
      environment(projectId),
      environment(projectId),
    ]);

    const applications = await db
      .select()
      .from(applicationsTable)
      .where(eq(applicationsTable.projectId, projectId));
    const deployments = await db.select().from(deploymentsTable);

    // Two environments at once: one application, deployed in both, each key sealed for its
    // environment and its address (ADR 0022).
    expect(applications).toEqual([
      expect.objectContaining({ slug: "api", name: "API principale", type: "api" }),
    ]);
    const mainApi = applications[0]!.id;
    expect(new Set(deployments.map((row) => `${row.environmentId} ${row.applicationId}`))).toEqual(
      new Set([`${staging} ${mainApi}`, `${production} ${mainApi}`]),
    );
    expect(deployments).toHaveLength(2);
    for (const environmentId of [staging, production]) {
      const row = await keyRowOf(environmentId);
      expect(row.keyUrls).toEqual([adminUrl]);
      expect(app.get(KeyVault).open(row.adminKey!, environmentBinding(row.id, [adminUrl]))).toBe(
        KEY,
      );
      expect(row.keySetAt).toBeInstanceOf(Date);
    }
  });

  it("gives each project an identifier of its own from its name, and its environments the same four", async () => {
    const first = await project("Café");
    const second = await project("Cafe");
    const reserved = await project("New");
    // Renamed, an environment keeps its identifier: it is in the addresses.
    await environment(first, { name: "Pré-prod" });

    const slugOf = async (id: string) =>
      (
        await db
          .select({ slug: projectsTable.slug })
          .from(projectsTable)
          .where(eq(projectsTable.id, id))
      )[0]?.slug;
    const environmentsOf = async (id: string) =>
      (
        await db
          .select({ slug: environmentsTable.slug })
          .from(environmentsTable)
          .where(eq(environmentsTable.projectId, id))
      )
        .map((row) => row.slug)
        .toSorted();

    expect([await slugOf(first), await slugOf(second), await slugOf(reserved)]).toEqual([
      "cafe",
      "cafe-2",
      "new-2",
    ]);
    for (const id of [first, second]) {
      expect(await environmentsOf(id)).toEqual(["dev", "local", "production", "staging"]);
    }
  });

  it("gives two projects made at once identifiers of their own", async () => {
    const ids = await Promise.all(
      ["Boutique", "Boutique", "Boutique"].map((name) => project(name)),
    );

    const slugs = await Promise.all(
      ids.map(
        async (id) =>
          (
            await db
              .select({ slug: projectsTable.slug })
              .from(projectsTable)
              .where(eq(projectsTable.id, id))
          )[0]!.slug,
      ),
    );

    expect(slugs.toSorted()).toEqual(["boutique", "boutique-2", "boutique-3"]);
  });

  it("saves an environment of its own project only, and answers 404 for what is not there", async () => {
    const projectId = await project();
    const otherId = await project("Atelier");
    const environmentId = await environment(projectId);
    const missing = "0198f0b2-7f1c-7a3e-9b2d-000000000000";

    await api()
      .put(`/projects/${otherId}/environments/${environmentId}`)
      .send(environmentBody(otherId, { name: "Ailleurs" }))
      .expect(404);
    await api()
      .put(`/projects/${projectId}/environments/${missing}`)
      .send(environmentBody(projectId))
      .expect(404);
    await api().delete(`/projects/${missing}`).expect(404);

    expect(
      (await db.select().from(environmentsTable)).filter((row) => row.name === "Ailleurs"),
    ).toEqual([]);
    expect(await db.select().from(environmentsTable)).toHaveLength(8);
    expect((await db.select().from(projectsTable)).map((row) => row.id).toSorted()).toEqual(
      [projectId, otherId].toSorted(),
    );
  });

  describe("applications, environments that deploy them, and connection tests", () => {
    const apiApp = (slug: string, name = slug) => ({ slug, name, type: "api" as const });
    const webApp = (slug: string, name = slug) => ({ slug, name, type: "web" as const });

    /** What a form saves of an environment, each application named by its identifier. */
    interface Saved {
      name: string;
      icon?: string;
      color?: string;
      /** The key the APIs of the environment share (ADR 0022). */
      key?: string;
      deployments: ({ application: string } & Record<string, unknown>)[];
    }

    /**
     * A project made in one go with its applications, and its Staging saved with what `staging`
     * deploys of each application, when it says it.
     */
    async function projectWith(body: object, staging?: Saved) {
      const { body: created } = await api().post("/projects").send(body).expect(201);
      const project = created as {
        id: string;
        slug: string;
        applications: { id: string; slug: string; type: string; group: string | null }[];
        environments: { id: string; slug: string; url: string | null; deployments: object[] }[];
      };
      if (staging) {
        const id = stagingOf(project);
        const { body: saved } = await api()
          .put(`/projects/${project.id}/environments/${id}`)
          .send({
            ...staging,
            deployments: staging.deployments.map((item) => ({
              ...item,
              application: idOf(project, item.application),
            })),
          })
          .expect(200);
        project.environments = project.environments.map((item) => (item.id === id ? saved : item));
      }
      return project;
    }

    const idOf = (project: { applications: { id: string; slug: string }[] }, slug: string) =>
      project.applications.find((application) => application.slug === slug)!.id;

    /** The id of one of the four environments of a project made here, Staging unless said. */
    const stagingOf = (
      project: { environments: { id: string; slug: string }[] },
      slug = "staging",
    ) => project.environments.find((item) => item.slug === slug)!.id;

    async function deploymentOf(environmentId: string, applicationId: string) {
      const [row] = await db
        .select()
        .from(deploymentsTable)
        .where(
          and(
            eq(deploymentsTable.environmentId, environmentId),
            eq(deploymentsTable.applicationId, applicationId),
          ),
        );
      return row;
    }

    it("keeps the icon and the colour of a project and of an environment, changed or taken away", async () => {
      const created = await projectWith(
        { name: "Boutique", icon: "store", color: "teal", applications: [webApp("site", "Site")] },
        {
          name: "Staging",
          icon: "shield",
          color: "pink",
          deployments: [{ application: "site", deployed: true, url: "http://localhost:5173" }],
        },
      );
      const environment = stagingOf(created);
      const site = idOf(created, "site");
      expect(created).toMatchObject({ icon: "store", color: "teal" });
      expect(created.environments[2]).toMatchObject({ icon: "shield", color: "pink" });

      // Left out, they stay; null, they go.
      const { body: renamed } = await api()
        .patch(`/projects/${created.id}`)
        .send({ name: "Boutique 2" })
        .expect(200);
      const { body: cleared } = await api()
        .patch(`/projects/${created.id}`)
        .send({ name: "Boutique 2", icon: null, color: "violet" })
        .expect(200);
      const path = `/projects/${created.id}/environments/${environment}`;
      const deployments = [{ application: site, deployed: true, url: "http://localhost:5173" }];
      const { body: kept } = await api()
        .put(path)
        .send({ name: "Staging", deployments })
        .expect(200);
      const { body: changed } = await api()
        .put(path)
        .send({ name: "Staging", icon: "rocket", color: null, deployments })
        .expect(200);
      const { body: added } = await api()
        .put(`/projects/${created.id}/environments/${stagingOf(created, "production")}`)
        .send({ name: "Production", color: "amber", deployments })
        .expect(200);

      expect(renamed).toMatchObject({ icon: "store", color: "teal" });
      expect(cleared).toMatchObject({ icon: null, color: "violet" });
      expect(kept).toMatchObject({ icon: "shield", color: "pink" });
      expect(changed).toMatchObject({ icon: "rocket", color: null });
      expect(added).toMatchObject({ icon: null, color: "amber" });
    });

    it("refuses an icon or a colour the console does not have", async () => {
      const { body: project } = await api()
        .post("/projects")
        .send({ name: "Boutique" })
        .expect(201);

      await api().post("/projects").send({ name: "Autre", color: "#ff0000" }).expect(400);
      await api()
        .patch(`/projects/${(project as { id: string }).id}`)
        .send({ name: "Boutique", icon: "skull" })
        .expect(400);
    });

    it("keeps what the card of a project says, its description, its tags and its group, changed or taken away", async () => {
      const { body: created } = await api()
        .post("/projects")
        .send({ name: "Boutique" })
        .expect(201);
      expect(created).toMatchObject({ description: "", tags: [], group: null });
      const path = `/projects/${(created as { id: string }).id}`;

      const { body: written } = await api()
        .patch(path)
        .send({
          name: "Boutique",
          description: "  La boutique en ligne.  ",
          tags: [" client ", "e-commerce"],
          group: "Clients",
        })
        .expect(200);
      // Left out, they stay; emptied or null, they go.
      const { body: renamed } = await api().patch(path).send({ name: "Boutique 2" }).expect(200);
      const { body: cleared } = await api()
        .patch(path)
        .send({ name: "Boutique 2", description: "", tags: [], group: null })
        .expect(200);

      const card = {
        description: "La boutique en ligne.",
        tags: ["client", "e-commerce"],
        group: "Clients",
      };
      expect(written).toMatchObject(card);
      expect(renamed).toMatchObject(card);
      expect(cleared).toMatchObject({ description: "", tags: [], group: null });
    });

    it("refuses a description too long, an empty or long tag, two tags alike, a ninth, an empty group", async () => {
      const { body: project } = await api()
        .post("/projects")
        .send({ name: "Boutique" })
        .expect(201);
      const path = `/projects/${(project as { id: string }).id}`;

      for (const refused of [
        { description: "a".repeat(201) },
        { tags: ["  "] },
        { tags: ["a".repeat(25)] },
        { tags: ["Client", "client"] },
        { tags: Array.from({ length: 9 }, (_, index) => `tag ${index}`) },
        { group: "  " },
      ]) {
        await api()
          .patch(path)
          .send({ name: "Boutique", ...refused })
          .expect(400);
      }
      const { body: kept } = await api().get("/projects").expect(200);
      expect(
        (kept.projects as { id: string }[]).find(
          (item) => item.id === (project as { id: string }).id,
        ),
      ).toMatchObject({ description: "", tags: [], group: null });
    });

    it("makes a project and its applications in one go, which an environment then deploys", async () => {
      const created = await projectWith(
        {
          name: "Boutique",
          applications: [apiApp("api", "API principale"), webApp("site", "Site")],
        },
        {
          name: "Staging",
          key: KEY,
          deployments: [
            { application: "api", deployed: true, url: `${adminUrl}/admin/v1` },
            { application: "site", deployed: true, url: "http://localhost:5173" },
          ],
        },
      );

      expect(created).toMatchObject({
        slug: "boutique",
        applications: [
          { slug: "api", name: "API principale", type: "api" },
          { slug: "site", name: "Site", type: "web" },
        ],
        environments: [
          { slug: "local", deployments: [] },
          { slug: "dev", deployments: [] },
          {
            slug: "staging",
            deployments: [
              { applicationId: idOf(created, "api"), url: adminUrl, keySetAt: expect.any(String) },
              {
                applicationId: idOf(created, "site"),
                url: "http://localhost:5173",
                keySetAt: null,
              },
            ],
          },
          { slug: "production", deployments: [] },
        ],
      });
      expect(JSON.stringify(created)).not.toContain(KEY);
    });

    it("takes the identifier given, answers 409 when it is taken, and refuses one of a page", async () => {
      await projectWith({ name: "Boutique", slug: "shop" });

      await api().post("/projects").send({ name: "Autre", slug: "shop" }).expect(409);
      const reserved = await api()
        .post("/projects")
        .send({ name: "Autre", slug: "new" })
        .expect(400);
      await api().post("/projects").send({ name: "Autre", slug: "Shop" }).expect(400);

      expect(reserved.body.message).toEqual([
        "slug: This identifier is taken by a page of the console",
      ]);
    });

    it("refuses a project of two applications of one identifier or one name, or of thirteen", async () => {
      await api()
        .post("/projects")
        .send({ name: "Boutique", applications: [apiApp("api"), webApp("api", "Site")] })
        .expect(400);
      const twelve = Array.from({ length: 12 }, (_, index) => apiApp(`app${index}`));
      await projectWith({ name: "Plein", applications: twelve });
      const tooMany = Array.from({ length: 13 }, (_, index) => apiApp(`app${index}`));

      await api().post("/projects").send({ name: "Trop", applications: tooMany }).expect(400);
    });

    // Applications come from the folders apps/* of the repository: the platform adds none by hand
    // (the folders are read in « the repository of a project › the applications read in apps/* »).
    it("renames an application, and removes one without a folder, which every environment then forgets", async () => {
      const created = await projectWith(
        { name: "Boutique", applications: [apiApp("api"), apiApp("shipping", "Expéditions")] },
        {
          name: "Staging",
          key: KEY,
          deployments: [
            { application: "api", deployed: true, url: adminUrl },
            { application: "shipping", deployed: true, url: elsewhereUrl },
          ],
        },
      );
      const shipping = idOf(created, "shipping");

      const { body: renamed } = await api()
        .patch(`/projects/${created.id}/applications/${shipping}`)
        .send({ name: "Livraisons" })
        .expect(200);
      await api()
        .patch(`/projects/${created.id}/applications/${shipping}`)
        .send({ name: "api" })
        .expect(409);
      // No repository: no folder to read, nothing to keep it.
      await api().delete(`/projects/${created.id}/applications/${shipping}`).expect(204);
      await api().delete(`/projects/${created.id}/applications/${shipping}`).expect(404);

      expect(renamed).toMatchObject({
        slug: "shipping",
        name: "Livraisons",
        type: "api",
        missingSince: null,
      });
      expect(await deploymentOf(stagingOf(created), shipping)).toBeUndefined();
      expect(await deploymentOf(stagingOf(created), idOf(created, "api"))).toBeDefined();
    });

    it("files an application in a group, keeps it when only renamed, and takes it out with null", async () => {
      const created = await projectWith({
        name: "Boutique",
        applications: [
          { ...apiApp("api"), group: " Paiement " },
          apiApp("shipping", "Expéditions"),
        ],
      });
      const shipping = idOf(created, "shipping");

      const { body: filed } = await api()
        .patch(`/projects/${created.id}/applications/${shipping}`)
        .send({ name: "Expéditions", group: "Logistique" })
        .expect(200);
      const { body: renamed } = await api()
        .patch(`/projects/${created.id}/applications/${shipping}`)
        .send({ name: "Livraisons" })
        .expect(200);
      const { body: alone } = await api()
        .patch(`/projects/${created.id}/applications/${idOf(created, "api")}`)
        .send({ name: "API principale", group: null })
        .expect(200);
      await api()
        .patch(`/projects/${created.id}/applications/${shipping}`)
        .send({ name: "Livraisons", group: "  " })
        .expect(400);

      expect(created.applications[0]).toMatchObject({ slug: "api", group: "Paiement" });
      expect(filed).toMatchObject({ name: "Expéditions", group: "Logistique" });
      expect(renamed).toMatchObject({ name: "Livraisons", group: "Logistique" });
      expect(alone).toMatchObject({ slug: "api", group: null });
    });

    it("saves what an environment deploys of each application, and refuses a form out of date", async () => {
      const created = await projectWith({
        name: "Boutique",
        applications: [apiApp("api"), webApp("site")],
      });
      const [main, site] = [idOf(created, "api"), idOf(created, "site")];
      const staging = `/projects/${created.id}/environments/${stagingOf(created)}`;

      // Its identifier stays the one it was made with: it is in the addresses.
      const { body } = await api()
        .put(`/projects/${created.id}/environments/${stagingOf(created, "production")}`)
        .send({
          name: "Production",
          slug: "prod",
          key: KEY,
          deployments: [
            { application: main, deployed: true, url: adminUrl },
            { application: site, deployed: false },
          ],
        })
        .expect(200);
      // A form that knew one application only, or none of the right ones.
      await api()
        .put(staging)
        .send({ name: "Staging", deployments: [{ application: main, deployed: false }] })
        .expect(409);
      await api()
        .put(staging)
        .send({
          name: "Staging",
          deployments: [
            { application: main, deployed: true, url: adminUrl },
            { application: site, deployed: false },
          ],
        })
        .expect(400);

      expect(body).toMatchObject({
        slug: "production",
        name: "Production",
        deployments: [{ applicationId: main, url: adminUrl }],
      });
      expect(await db.select().from(deploymentsTable)).toHaveLength(1);
    });

    it("shares one key between the APIs of an environment, sealed for their addresses (ADR 0022)", async () => {
      const created = await projectWith(
        { name: "Boutique", applications: [apiApp("api"), apiApp("billing")] },
        {
          name: "Staging",
          key: KEY,
          deployments: [
            { application: "api", deployed: true, url: adminUrl },
            { application: "billing", deployed: true, url: elsewhereUrl },
          ],
        },
      );
      const environment = stagingOf(created);
      const [main, billing] = [idOf(created, "api"), idOf(created, "billing")];
      const path = `/projects/${created.id}/environments/${environment}`;
      const both = [adminUrl, elsewhereUrl].toSorted();
      const saved = await keyRowOf(environment);
      expect(saved.keyUrls).toEqual(both);
      expect(app.get(KeyVault).open(saved.adminKey!, environmentBinding(environment, both))).toBe(
        KEY,
      );
      // Each API says when the key that goes to it was given: the environment's.
      const listed = (await api().get("/projects").expect(200)).body.projects
        .find((item: { id: string }) => item.id === created.id)
        .environments.find((item: { id: string }) => item.id === environment);
      expect(listed.deployments.map((item: { keySetAt: string }) => item.keySetAt)).toEqual([
        saved.keySetAt!.toISOString(),
        saved.keySetAt!.toISOString(),
      ]);

      // An API that leaves: the key, kept, goes to the address left only, with no key asked.
      await api()
        .put(path)
        .send({
          name: "Staging",
          deployments: [
            { application: main, deployed: true, url: adminUrl },
            { application: billing, deployed: false },
          ],
        })
        .expect(200);
      const fewer = await keyRowOf(environment);
      expect(fewer.keyUrls).toEqual([adminUrl]);
      expect(fewer.keySetAt).toEqual(saved.keySetAt);
      expect(
        app.get(KeyVault).open(fewer.adminKey!, environmentBinding(environment, [adminUrl])),
      ).toBe(KEY);

      // Back at its address: a new address for the key, which needs it again.
      const back = (key?: string) =>
        api()
          .put(path)
          .send({
            name: "Staging",
            ...(key === undefined ? {} : { key }),
            deployments: [
              { application: main, deployed: true, url: adminUrl },
              { application: billing, deployed: true, url: elsewhereUrl },
            ],
          });
      expect(JSON.stringify((await back().expect(400)).body)).toContain(
        "A new address needs the key again",
      );
      await back(KEY).expect(200);
      expect((await keyRowOf(environment)).keyUrls).toEqual(both);
    });

    it("saves an environment: a key left out stays at its address, and never goes to another", async () => {
      const created = await projectWith(
        { name: "Boutique", applications: [apiApp("api"), webApp("site")] },
        {
          name: "Staging",
          key: KEY,
          deployments: [
            { application: "api", deployed: true, url: adminUrl },
            { application: "site", deployed: true, url: "http://localhost:5173" },
          ],
        },
      );
      const environment = stagingOf(created);
      const [main, site] = [idOf(created, "api"), idOf(created, "site")];
      const path = `/projects/${created.id}/environments/${environment}`;
      const before = await deploymentOf(environment, main);

      const kept = await api()
        .put(path)
        .send({
          name: "Staging renamed",
          deployments: [
            { application: main, deployed: true, url: adminUrl },
            { application: site, deployed: false },
          ],
        })
        .expect(200);
      await api()
        .put(path)
        .send({
          name: "Staging",
          deployments: [
            { application: main, deployed: true, url: elsewhereUrl },
            { application: site, deployed: false },
          ],
        })
        .expect(400);
      const unchanged = await deploymentOf(environment, main);
      await api()
        .put(path)
        .send({
          name: "Staging",
          key: KEY,
          deployments: [
            { application: main, deployed: true, url: elsewhereUrl },
            { application: site, deployed: false },
          ],
        })
        .expect(200);
      const moved = await deploymentOf(environment, main);

      expect(kept.body).toMatchObject({
        name: "Staging renamed",
        deployments: [{ applicationId: main }],
      });
      expect(await deploymentOf(environment, site)).toBeUndefined();
      expect(unchanged).toEqual(before);
      // The same row, so its id stays; the key of the environment sealed again, for the new
      // address only (ADR 0022).
      expect(moved?.id).toBe(before?.id);
      const sealed = (await keyRowOf(environment)).adminKey!;
      expect(app.get(KeyVault).open(sealed, environmentBinding(environment, [elsewhereUrl]))).toBe(
        KEY,
      );
      expect(() =>
        app.get(KeyVault).open(sealed, environmentBinding(environment, [adminUrl])),
      ).toThrow(`The key of deployment environment/${environment} does not open for ${adminUrl}:`);
      await api()
        .put(`/projects/${created.id}/environments/${randomUUID()}`)
        .send({
          name: "Staging",
          deployments: [
            { application: main, deployed: false },
            { application: site, deployed: false },
          ],
        })
        .expect(404);
    });

    it("tests the admin API of an address with the key given, and says which application answered", async () => {
      const first = await api()
        .post("/connection-tests")
        .send({ type: "api", url: `${adminUrl}/admin/v1/`, key: KEY })
        .expect(200);
      mode = "shipping";
      const second = await api()
        .post("/connection-tests")
        .send({ type: "api", url: adminUrl, key: KEY })
        .expect(200);
      mode = "closed";
      const closed = await api()
        .post("/connection-tests")
        .send({ type: "api", url: adminUrl, key: KEY })
        .expect(200);

      expect(first.body).toEqual({ state: "up", self: null, revision: 1, ms: expect.any(Number) });
      expect(second.body).toMatchObject({ state: "up", self: "shipping", revision: 2 });
      expect(closed.body).toMatchObject({ state: "closed" });
      // Read again each time: a minute of cache would hide the address just fixed.
      expect(
        received.filter((call) => call.path === "/admin/v1/meta").length,
      ).toBeGreaterThanOrEqual(3);
      expect(JSON.stringify([first.body, second.body, closed.body])).not.toContain(KEY);
    });

    it("tests with the key it keeps at its own address only, and sends nothing elsewhere", async () => {
      const created = await projectWith(
        { name: "Boutique", applications: [apiApp("api")] },
        {
          name: "Staging",
          key: KEY,
          deployments: [{ application: "api", deployed: true, url: adminUrl }],
        },
      );
      const stored = {
        projectId: created.id,
        environmentId: stagingOf(created),
        applicationId: idOf(created, "api"),
      };

      const same = await api()
        .post("/connection-tests")
        .send({ type: "api", url: adminUrl, stored })
        .expect(200);
      received.length = 0;
      await api()
        .post("/connection-tests")
        .send({ type: "api", url: elsewhereUrl, stored })
        .expect(400);
      await api().post("/connection-tests").send({ type: "api", url: adminUrl }).expect(400);

      expect(same.body).toMatchObject({ state: "up" });
      expect(elsewhere).toEqual([]);
      expect(received).toEqual([]);
    });

    it("tests a web app by its page, with no key", async () => {
      const up = await api()
        .post("/connection-tests")
        .send({ type: "web", url: elsewhereUrl })
        .expect(200);
      // A page that refuses the visitor: the app answers, with an error.
      const refused = await api()
        .post("/connection-tests")
        .send({ type: "web", url: `${adminUrl}/nothing` })
        .expect(200);

      expect(up.body).toEqual({ state: "up", http: { status: 200 }, ms: expect.any(Number) });
      expect(refused.body).toMatchObject({ state: "failed", http: { status: 401 } });
      // No key for a page: it is no admin API.
      expect(elsewhere).toEqual([""]);
      expect(received.at(-1)?.authorization).toBeUndefined();
    });
  });

  describe("the health of each application, the reader of the runs, the kept descriptions", () => {
    /** An address where nothing listens: a server closed as soon as it had its port. */
    async function closedUrl() {
      const server = createServer();
      const url = await listen(server);
      await promisify(server.close.bind(server))();
      return url;
    }

    /** A project whose Staging deploys these applications at these addresses. */
    async function deployedAt(applications: { slug: string; type?: "api" | "web"; url: string }[]) {
      const { body } = await api()
        .post("/projects")
        .send({
          name: "Boutique",
          applications: applications.map(({ slug, type = "api" }) => ({ slug, name: slug, type })),
        })
        .expect(201);
      const idOf = (slug: string) =>
        body.applications.find((application: { slug: string }) => application.slug === slug)
          .id as string;
      const environmentId = body.environments.find(
        (environment: { slug: string }) => environment.slug === "staging",
      ).id as string;
      // Open, as its rows are written here: the protection has its own test.
      await api()
        .put(`/projects/${body.id}/environments/${environmentId}`)
        .send({
          name: "Staging",
          protected: false,
          key: KEY,
          deployments: applications.map(({ slug, url }) => ({
            application: idOf(slug),
            deployed: true,
            url,
          })),
        })
        .expect(200);
      return { projectId: body.id as string, environmentId, idOf };
    }

    beforeEach(() => {
      app.get(EnvironmentHealthService).forget();
    });

    it("says how each application answers, and splits the runs between them by their workflows", async () => {
      const { projectId, environmentId, idOf } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/api` },
        { slug: "shipping", url: `${adminUrl}/r2/shipping` },
        { slug: "site", type: "web", url: elsewhereUrl },
      ]);

      const { body } = await api()
        .get(`/projects/${projectId}/environments/${environmentId}/health`)
        .expect(200);

      expect(body.applications).toEqual([
        {
          applicationId: idOf("api"),
          state: "up",
          self: "api",
          revision: 2,
          http: null,
          features: [...ADMIN_FEATURES],
          figures: {
            active: 1,
            recent: { hours: 24, runs: 4, failed: 1 },
            lastFailedAt: null,
            overdue: null,
          },
        },
        {
          applicationId: idOf("shipping"),
          state: "up",
          self: "shipping",
          revision: 2,
          http: null,
          features: [...ADMIN_FEATURES],
          figures: {
            active: 1,
            recent: { hours: 24, runs: 5, failed: 0 },
            lastFailedAt: null,
            overdue: null,
          },
        },
        {
          applicationId: idOf("site"),
          state: "up",
          self: null,
          revision: null,
          http: { status: 200 },
          figures: null,
        },
      ]);
      // One list for the environment, read once: the parts add up to it.
      expect(body.environment).toMatchObject({
        state: "up",
        reader: idOf("api"),
        revision: 2,
        runs: { running: 1, waiting: 1 },
        recent: { hours: 24, runs: 9, failed: 1 },
        workflows: 2,
        outbox: { pending: 2 },
        unattributed: { workflows: [], recent: { runs: 0, failed: 0 } },
      });
      expect(body.notices).toEqual([]);
      expect(received.filter((call) => call.path.endsWith("/workflows"))).toHaveLength(1);
    });

    it("reads the runs through the next API when one fails, and the state tells it", async () => {
      const { projectId, environmentId, idOf } = await deployedAt([
        { slug: "api", url: await closedUrl() },
        { slug: "shipping", url: adminUrl },
      ]);
      const base = `/projects/${projectId}/environments/${environmentId}`;

      const listed = await api().get(`${base}/runs`).expect(200);
      const health = await api().get(`${base}/health`).expect(200);

      expect(listed.body).toEqual(runs);
      expect(health.body.applications.map((item: { state: string }) => item.state)).toEqual([
        "unreachable",
        "up",
      ]);
      expect(health.body.environment).toMatchObject({ state: "up", reader: idOf("shipping") });
    });

    it("never reads the runs where another application answers", async () => {
      const { projectId, environmentId } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/shipping` },
      ]);
      const base = `/projects/${projectId}/environments/${environmentId}`;

      const health = await api().get(`${base}/health`).expect(200);
      const listed = await api().get(`${base}/runs`).expect(424);

      expect(health.body.applications[0]).toMatchObject({ state: "mismatch", self: "shipping" });
      expect(health.body.environment).toMatchObject({ state: "unread" });
      expect(listed.body).toMatchObject({ problem: "mismatch" });
      expect(received.some((call) => call.path.endsWith("/runs"))).toBe(false);
    });

    it("says when no API is deployed, and counts the workflows no description claims apart", async () => {
      const none = await deployedAt([{ slug: "site", type: "web", url: elsewhereUrl }]);
      // An API of revision 1 gives no description: its workflows are nobody's.
      const old = await deployedAt([{ slug: "api", url: adminUrl }]);

      const nothing = await api()
        .get(`/projects/${none.projectId}/environments/${none.environmentId}/health`)
        .expect(200);
      const unclaimed = await api()
        .get(`/projects/${old.projectId}/environments/${old.environmentId}/health`)
        .expect(200);

      expect(nothing.body.environment).toEqual({ state: "none" });
      expect(nothing.body.applications).toEqual([
        expect.objectContaining({ state: "up", http: { status: 200 } }),
      ]);
      expect(unclaimed.body.applications[0]).toMatchObject({
        state: "up",
        revision: 1,
        figures: null,
      });
      expect(unclaimed.body.environment.unattributed).toEqual({
        workflows: ["fulfill-order", "ship-order"],
        recent: { runs: 9, failed: 1 },
      });
    });

    it("tells an application that reads another database by a durable workflow the list does not know", async () => {
      const { projectId, environmentId, idOf } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/api` },
        { slug: "other", url: `${adminUrl}/r2/other` },
      ]);

      const { body } = await api()
        .get(`/projects/${projectId}/environments/${environmentId}/health`)
        .expect(200);

      expect(body.notices).toEqual([{ kind: "notInDatabase", applicationId: idOf("other") }]);
      expect(body.applications[1]).toMatchObject({ state: "up", figures: null });
    });

    it("relays the filters of revision 3 as they are, and their facets", async () => {
      const { projectId, environmentId } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/api` },
      ]);
      const base = `/projects/${projectId}/environments/${environmentId}`;
      const filter = {
        workflow: "a,b",
        status: "failed,completed",
        version: "2",
        from: "2026-11-01T00:00:00.000Z",
        minDuration: "1000",
        error: "carrier",
        step: "label",
        input: "zoé",
        sort: "duration",
        order: "asc",
      };

      await api()
        .get(`${base}/runs?${new URLSearchParams(filter).toString()}`)
        .expect(200);
      const { body: facets } = await api().get(`${base}/runs/facets?status=failed`).expect(200);

      const asked = received.find((call) => call.path === "/r2/api/admin/v1/runs");
      expect(Object.fromEntries(new URLSearchParams(asked!.query))).toEqual(filter);
      expect(facets).toEqual({
        status: { failed: 1 },
        workflow: { "fulfill-order": 1 },
        version: { "1": 1 },
      });
      expect(received).toContainEqual(
        expect.objectContaining({ path: "/r2/api/admin/v1/runs/facets", query: "?status=failed" }),
      );
    });

    it("says to regenerate a project older than revision 3 asked its filters, and still relays one status", async () => {
      const { projectId, environmentId } = await deployedAt([{ slug: "api", url: adminUrl }]);
      const base = `/projects/${projectId}/environments/${environmentId}`;

      await api().get(`${base}/runs?status=failed`).expect(200);
      const several = await api().get(`${base}/runs?status=failed,completed`).expect(424);
      const sorted = await api().get(`${base}/runs?sort=duration`).expect(424);
      const facets = await api().get(`${base}/runs/facets`).expect(424);

      expect(several.body).toMatchObject({ problem: "outdated" });
      expect(sorted.body).toMatchObject({ problem: "outdated" });
      expect(facets.body).toMatchObject({ problem: "outdated" });
      expect(
        received.filter((call) => call.path === "/admin/v1/runs").map((call) => call.query),
      ).toEqual(["?status=failed"]);
    });

    it("relays the tables of revision 6, the values of an enum too, and a page of rows with its query as it is", async () => {
      const { projectId, environmentId } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/api` },
      ]);
      const base = `/projects/${projectId}/environments/${environmentId}`;
      const query = {
        limit: "20",
        offset: "40",
        sort: "created_at",
        order: "desc",
        filter: JSON.stringify([
          { column: "status", op: "eq", value: "paid" },
          { column: "product_id", op: "notNull" },
        ]),
      };

      const { body: described } = await api().get(`${base}/tables`).expect(200);
      const { body: page } = await api()
        .get(`${base}/tables/orders/rows?${new URLSearchParams(query).toString()}`)
        .expect(200);
      // A table the code does not declare: nothing there, as a run that is not.
      const missing = await api().get(`${base}/tables/payments/rows`).expect(404);

      expect(described).toEqual(tables);
      expect(page).toEqual(rows);
      const asked = received.find((call) => call.path === "/r2/api/admin/v1/tables/orders/rows");
      expect(Object.fromEntries(new URLSearchParams(asked!.query))).toEqual(query);
      expect(missing.body).toMatchObject({ statusCode: 404 });
    });

    it("relays the statistics of revision 8, each with its window as it is", async () => {
      const { projectId, environmentId } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/api` },
      ]);
      const base = `/projects/${projectId}/environments/${environmentId}/stats`;
      const query = {
        from: "2026-11-10T09:00:00.000Z",
        to: "2026-11-10T11:00:00.000Z",
        workflow: "fulfill-order,ship",
      };
      const asked = (name: string) =>
        Object.fromEntries(
          new URLSearchParams(
            received.find((call) => call.path === `/r2/api/admin/v1/stats/${name}`)!.query,
          ),
        );

      const { body: runs } = await api()
        .get(`${base}/runs?${new URLSearchParams({ ...query, bucket: "1h" }).toString()}`)
        .expect(200);
      const { body: durations } = await api()
        .get(`${base}/durations?${new URLSearchParams(query).toString()}`)
        .expect(200);
      const { body: steps } = await api()
        .get(`${base}/steps?${new URLSearchParams({ ...query, limit: "5" }).toString()}`)
        .expect(200);
      const { body: errors } = await api()
        .get(
          `${base}/errors?${new URLSearchParams({ ...query, bucket: "5m", limit: "50" }).toString()}`,
        )
        .expect(200);

      expect([runs, durations, steps, errors]).toEqual([
        runStats,
        durationStats,
        stepStats,
        errorStats,
      ]);
      expect(asked("runs")).toEqual({ ...query, bucket: "1h" });
      // No bucket given: the project's own default, not one the platform picks.
      expect(asked("durations")).toEqual(query);
      expect(asked("steps")).toEqual({ ...query, limit: "5" });
      expect(asked("errors")).toEqual({ ...query, bucket: "5m", limit: "50" });
    });

    it("says to regenerate a project older than revision 8 asked its statistics", async () => {
      const { projectId, environmentId } = await deployedAt([{ slug: "api", url: adminUrl }]);
      const base = `/projects/${projectId}/environments/${environmentId}/stats`;
      const from = "from=2026-11-10T09:00:00.000Z";

      const answers = await Promise.all(
        ["runs", "durations", "steps", "errors"].map((name) =>
          api().get(`${base}/${name}?${from}`).expect(424),
        ),
      );

      expect(answers.map((answer) => answer.body.problem)).toEqual([
        "outdated",
        "outdated",
        "outdated",
        "outdated",
      ]);
      expect(received.filter((call) => call.path.includes("/stats/"))).toEqual([]);
    });

    it.each([
      ["no start", "runs", ""],
      ["a start that is no instant", "runs", "from=yesterday"],
      ["a bucket it does not know", "runs", "from=2026-11-10T09:00:00Z&bucket=2h"],
      ["no row asked", "errors", "from=2026-11-10T09:00:00Z&limit=0"],
      ["more than 50 rows", "steps", "from=2026-11-10T09:00:00Z&limit=51"],
    ])("refuses statistics with %s, before asking the project", async (_name, route, query) => {
      const { projectId, environmentId } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/api` },
      ]);

      await api()
        .get(`/projects/${projectId}/environments/${environmentId}/stats/${route}?${query}`)
        .expect(400);
      expect(received.filter((call) => call.path.includes("/stats/"))).toEqual([]);
    });

    it("answers 400 with the words of the project when it refuses a window", async () => {
      const { projectId, environmentId } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/api` },
      ]);

      const { body } = await api()
        .get(
          `/projects/${projectId}/environments/${environmentId}/stats/runs?from=2026-11-10T11:00:00Z&to=2026-11-10T09:00:00Z`,
        )
        .expect(400);

      expect(body.message).toMatch(/refuses this request: The window ends before it starts/);
    });

    it("relays the measures and the log of the API asked for, its query as it is", async () => {
      const { projectId, environmentId, idOf } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/api` },
        { slug: "shipping", url: `${adminUrl}/r2/shipping` },
      ]);
      const base = `/projects/${projectId}/environments/${environmentId}/applications/${idOf("shipping")}`;
      const trace = "0af7651916cd43dd8448eb211c80319c";
      const query = { after: "11", level: "warn", q: "wake-up", traceId: trace, limit: "50" };

      const { body: measured } = await api().get(`${base}/metrics?window=24h`).expect(200);
      const { body: logged } = await api()
        .get(`${base}/logs?${new URLSearchParams(query).toString()}`)
        .expect(200);
      await api().get(`${base}/metrics`).expect(200);

      expect([measured, logged]).toEqual([metrics, logs]);
      // Only the API asked for, each query as it came; none given, the project's own window.
      const asked = received.filter((call) => /\/admin\/v1\/(metrics|logs)$/.test(call.path));
      expect(
        asked.map((call) => [call.path, Object.fromEntries(new URLSearchParams(call.query))]),
      ).toEqual([
        ["/r2/shipping/admin/v1/metrics", { window: "24h" }],
        ["/r2/shipping/admin/v1/logs", query],
        ["/r2/shipping/admin/v1/metrics", {}],
      ]);
    });

    it("says to regenerate a project older than revision 9 asked its measures or its log", async () => {
      const { projectId, environmentId, idOf } = await deployedAt([{ slug: "api", url: adminUrl }]);
      const base = `/projects/${projectId}/environments/${environmentId}/applications/${idOf("api")}`;

      const answers = await Promise.all(
        ["metrics", "logs"].map((name) => api().get(`${base}/${name}`).expect(424)),
      );

      expect(answers.map((answer) => answer.body.problem)).toEqual(["outdated", "outdated"]);
      expect(received.filter((call) => /\/(metrics|logs)$/.test(call.path))).toEqual([]);
    });

    it.each([
      ["a window it does not know", "metrics", "window=7d"],
      ["a level it does not know", "logs", "level=verbose"],
      ["a trace that is no trace", "logs", "traceId=xyz"],
      ["a run that is no UUID", "logs", "runId=42"],
      ["a number below zero", "logs", "after=-1"],
      ["no line asked", "logs", "limit=0"],
      ["more than 500 lines", "logs", "limit=501"],
    ])("refuses a read of an API with %s, before asking it", async (_name, route, query) => {
      const { projectId, environmentId, idOf } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/api` },
      ]);

      await api()
        .get(
          `/projects/${projectId}/environments/${environmentId}/applications/${idOf("api")}/${route}?${query}`,
        )
        .expect(400);
      expect(received).toEqual([]);
    });

    it("answers 404 for an application that is no API deployed in the environment", async () => {
      const { projectId, environmentId, idOf } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/api` },
        { slug: "site", type: "web", url: elsewhereUrl },
      ]);
      const base = `/projects/${projectId}/environments/${environmentId}/applications`;

      await api()
        .get(`${base}/${idOf("site")}/metrics`)
        .expect(404);
      await api().get(`${base}/0198f0b2-0000-7000-8000-000000000099/logs`).expect(404);
      expect(received).toEqual([]);
    });

    it("says to regenerate a project older than revision 6 asked its tables", async () => {
      const { projectId, environmentId } = await deployedAt([{ slug: "api", url: adminUrl }]);
      const base = `/projects/${projectId}/environments/${environmentId}`;

      const described = await api().get(`${base}/tables`).expect(424);
      const page = await api().get(`${base}/tables/orders/rows`).expect(424);

      expect(described.body).toMatchObject({ problem: "outdated" });
      expect(page.body).toMatchObject({ problem: "outdated" });
      expect(received.filter((call) => call.path.includes("/tables"))).toEqual([]);
    });

    it.each([
      ["a table that is no name of the code", "orders-old", ""],
      ["more than 100 rows", "orders", "limit=101"],
      ["an offset below zero", "orders", "offset=-1"],
      ["an order it does not know", "orders", "order=up"],
      ["a filter that is not JSON", "orders", "filter=status"],
      [
        "a filter of an operator it does not know",
        "orders",
        `filter=${encodeURIComponent('[{"column":"status","op":"like","value":"p"}]')}`,
      ],
      [
        "more than 20 filters",
        "orders",
        `filter=${encodeURIComponent(JSON.stringify(Array.from({ length: 21 }, () => ({ column: "id", op: "notNull" }))))}`,
      ],
    ])("refuses a page of rows with %s", async (_name, table, query) => {
      const { projectId, environmentId } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/api` },
      ]);

      await api()
        .get(`/projects/${projectId}/environments/${environmentId}/tables/${table}/rows?${query}`)
        .expect(400);
      expect(received).toEqual([]);
    });

    it("relays a row added, changed or deleted, its body as it is, each sent once", async () => {
      const { projectId, environmentId } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/api` },
      ]);
      const orders = `/projects/${projectId}/environments/${environmentId}/tables/orders/rows`;
      const other = randomUUID();

      const added = await api()
        .post(orders)
        .send({ values: { quantity: 2, status: "paid" } })
        .expect(201);
      const changed = await api()
        .patch(orders)
        .send({ key: { id: RUN }, values: { status: null } })
        .expect(200);
      const deleted = await api()
        .delete(orders)
        .send({ keys: [{ id: RUN }, { id: other }] })
        .expect(200);
      // A row the project does not have, or a table its code does not declare: nothing there.
      const gone = await api()
        .patch(orders)
        .send({ key: { id: other }, values: { status: "paid" } })
        .expect(404);
      await api()
        .post(`/projects/${projectId}/environments/${environmentId}/tables/payments/rows`)
        .send({ values: {} })
        .expect(404);

      expect(added.body).toEqual({
        row: { id: RUN, product_id: null, quantity: 2, status: "paid" },
      });
      expect(changed.body).toEqual({ row: { id: RUN, product_id: null, status: null } });
      expect(deleted.body).toEqual({ deleted: 2 });
      expect(gone.body).toMatchObject({ statusCode: 404 });
      const sent = (method: string, body: unknown, table = "orders") => ({
        method,
        path: `/r2/api/admin/v1/tables/${table}/rows`,
        type: "application/json",
        authorization: `Bearer ${KEY}`,
        body,
      });
      expect(written).toEqual([
        sent("POST", { values: { quantity: 2, status: "paid" } }),
        sent("PATCH", { key: { id: RUN }, values: { status: null } }),
        sent("DELETE", { keys: [{ id: RUN }, { id: other }] }),
        sent("PATCH", { key: { id: other }, values: { status: "paid" } }),
        sent("POST", { values: {} }, "payments"),
      ]);
    });

    it("refuses to write the rows of a protected environment, without asking it", async () => {
      const { projectId, environmentId } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/api` },
      ]);
      await db
        .update(environmentsTable)
        .set({ protected: true })
        .where(eq(environmentsTable.id, environmentId));
      const orders = `/projects/${projectId}/environments/${environmentId}/tables/orders/rows`;

      const refused = [
        await api()
          .post(orders)
          .send({ values: { status: "paid" } }),
        await api()
          .patch(orders)
          .send({ key: { id: RUN }, values: { status: "paid" } }),
        await api()
          .delete(orders)
          .send({ keys: [{ id: RUN }] }),
        await api()
          .post(`${orders}/batch`)
          .send({ rows: [{ status: "paid" }] }),
      ];

      for (const response of refused) {
        expect(response.status).toBe(403);
        expect(response.body.message).toMatch(/protected/);
      }
      expect(written).toEqual([]);
      // Its rows are still read.
      await api().get(orders).expect(200);
    });

    it("relays a project that does not write its data, or refuses the values sent", async () => {
      const { projectId, environmentId } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/api` },
      ]);
      const orders = `/projects/${projectId}/environments/${environmentId}/tables/orders/rows`;

      mode = "writes-closed";
      const closed = await api()
        .post(orders)
        .send({ values: { status: "paid" } })
        .expect(403);
      mode = "refuses-values";
      const refused = await api()
        .patch(orders)
        .send({ key: { id: RUN }, values: { quantity: "two" } })
        .expect(400);

      expect(closed.body.message).toBe(
        "The admin API does not write the data in this environment: Writing the data is closed here",
      );
      expect(refused.body.message).toBe(
        'The admin API refuses this request: invalid input syntax for type integer: "two"',
      );
      expect(written).toHaveLength(2);
    });

    it("relays rows added by the hundred (revision 15), their body as it is, sent once", async () => {
      const { projectId, environmentId } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/api` },
      ]);
      const orders = `/projects/${projectId}/environments/${environmentId}/tables/orders/rows`;

      const added = await api()
        .post(`${orders}/batch`)
        .send({ rows: [{ status: "paid" }, { status: "pending", quantity: 2 }] })
        .expect(201);

      expect(added.body).toEqual({
        rows: [
          { id: RUN, product_id: null, status: "paid" },
          { id: RUN, product_id: null, status: "pending", quantity: 2 },
        ],
      });
      expect(written).toEqual([
        {
          method: "POST",
          path: "/r2/api/admin/v1/tables/orders/rows/batch",
          type: "application/json",
          authorization: `Bearer ${KEY}`,
          body: { rows: [{ status: "paid" }, { status: "pending", quantity: 2 }] },
        },
      ]);
    });

    it("relays a filter by a list of values (revision 15) as it is", async () => {
      const { projectId, environmentId } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/api` },
      ]);
      const filter = JSON.stringify([{ column: "id", op: "in", value: [RUN, randomUUID()] }]);

      const { body } = await api()
        .get(
          `/projects/${projectId}/environments/${environmentId}/tables/orders/rows?filter=${encodeURIComponent(filter)}`,
        )
        .expect(200);

      expect(body).toEqual(rows);
      const asked = received.find((call) => call.path === "/r2/api/admin/v1/tables/orders/rows");
      expect(new URLSearchParams(asked!.query).get("filter")).toBe(filter);
    });

    it("says to regenerate a project before revision 15 asked rows by the hundred or a filter by a list, and asks it neither", async () => {
      const { projectId, environmentId } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/api` },
      ]);
      const orders = `/projects/${projectId}/environments/${environmentId}/tables/orders/rows`;
      mode = "before-15";
      const filter = JSON.stringify([{ column: "id", op: "in", value: [RUN] }]);

      const batch = await api()
        .post(`${orders}/batch`)
        .send({ rows: [{ status: "paid" }] })
        .expect(424);
      const page = await api()
        .get(`${orders}?filter=${encodeURIComponent(filter)}`)
        .expect(424);
      // Its other filters are still asked.
      await api()
        .get(`${orders}?filter=${encodeURIComponent('[{"column":"id","op":"notNull"}]')}`)
        .expect(200);

      expect(batch.body).toMatchObject({ problem: "outdated" });
      expect(page.body).toMatchObject({ problem: "outdated" });
      expect(written).toEqual([]);
      expect(
        received.filter((call) => call.path.endsWith("/rows")).map((call) => call.query),
      ).toEqual([`?filter=${encodeURIComponent('[{"column":"id","op":"notNull"}]')}`]);
    });

    it("says to regenerate a project older than revision 6 asked to write, and sends it nothing", async () => {
      const { projectId, environmentId } = await deployedAt([{ slug: "api", url: adminUrl }]);

      const { body } = await api()
        .post(`/projects/${projectId}/environments/${environmentId}/tables/orders/rows`)
        .send({ values: { status: "paid" } })
        .expect(424);

      expect(body).toMatchObject({ problem: "outdated" });
      expect(written).toEqual([]);
    });

    it.each([
      ["a table that is no name of the code", "post", "orders-old", { values: {} }],
      ["no values", "post", "orders", {}],
      ["values that are a list", "post", "orders", { values: [1] }],
      ["a row named by no key", "patch", "orders", { key: {}, values: { status: "paid" } }],
      ["no values to change", "patch", "orders", { key: { id: RUN } }],
      ["no row to delete", "delete", "orders", { keys: [] }],
      [
        "more than 100 rows to delete",
        "delete",
        "orders",
        { keys: Array.from({ length: 101 }, () => ({ id: RUN })) },
      ],
    ] as const)(
      "refuses a write with %s, without asking the project",
      async (_name, method, table, body) => {
        const { projectId, environmentId } = await deployedAt([
          { slug: "api", url: `${adminUrl}/r2/api` },
        ]);

        await api()
          [method](`/projects/${projectId}/environments/${environmentId}/tables/${table}/rows`)
          .send(body)
          .expect(400);
        expect(received).toEqual([]);
      },
    );

    it.each([
      ["no row", { rows: [] }],
      ["more than 100 rows", { rows: Array.from({ length: 101 }, () => ({})) }],
      ["rows that are not objects", { rows: [1] }],
      ["values instead of rows", { values: {} }],
    ])(
      "refuses rows added by the hundred with %s, without asking the project",
      async (_name, body) => {
        const { projectId, environmentId } = await deployedAt([
          { slug: "api", url: `${adminUrl}/r2/api` },
        ]);

        await api()
          .post(`/projects/${projectId}/environments/${environmentId}/tables/orders/rows/batch`)
          .send(body)
          .expect(400);
        expect(received).toEqual([]);
      },
    );

    it.each([
      ["a status it does not know among others", "status=failed,asleep"],
      ["an empty value among others", "workflow=a,,b"],
      ["a duration below zero", "minDuration=-1"],
      ["a period that is no instant", "from=yesterday"],
      ["a sort it does not know", "sort=name"],
      ["a version that is no number", "version=v2"],
    ])("refuses a filter with %s", async (_name, query) => {
      const { projectId, environmentId } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/api` },
      ]);

      await api()
        .get(`/projects/${projectId}/environments/${environmentId}/runs?${query}`)
        .expect(400);
      expect(received).toEqual([]);
    });

    it("shares one health between the callers of the same 5 s", async () => {
      const { projectId, environmentId } = await deployedAt([
        { slug: "api", url: `${adminUrl}/r2/api` },
      ]);
      const path = `/projects/${projectId}/environments/${environmentId}/health`;

      await Promise.all([api().get(path).expect(200), api().get(path).expect(200)]);
      await api().get(path).expect(200);

      expect(received.filter((call) => call.path.endsWith("/workflows"))).toHaveLength(1);
    });

    it("gives the description each API gave, live, then kept when it no longer answers", async () => {
      const { projectId, environmentId, idOf } = await deployedAt([
        { slug: "shipping", url: `${adminUrl}/r2/shipping` },
      ]);
      const path = `/projects/${projectId}/environments/${environmentId}/plan`;

      const live = await api().get(path).expect(200);
      mode = "closed";
      app.get(AdminClient).forget();
      const kept = await api().get(path).expect(200);

      expect(live.body.applications).toEqual([
        {
          applicationId: idOf("shipping"),
          source: "live",
          readAt: expect.any(String),
          plan: descriptionOf("shipping"),
        },
      ]);
      expect(kept.body.applications).toEqual([
        {
          applicationId: idOf("shipping"),
          source: "kept",
          readAt: expect.any(String),
          plan: descriptionOf("shipping"),
          problem: "closed",
        },
      ]);
    });

    it("writes a kept description when it changes or was read long ago, at its address only", async () => {
      const { projectId, environmentId } = await deployedAt([
        { slug: "shipping", url: `${adminUrl}/r2/shipping` },
      ]);
      const path = `/projects/${projectId}/environments/${environmentId}/plan`;
      const readAt = async () =>
        (await db.select({ at: deploymentsTable.planReadAt }).from(deploymentsTable))[0]?.at;

      await api().get(path).expect(200);
      const first = await readAt();
      app.get(AdminClient).forget();
      await api().get(path).expect(200);
      const same = await readAt();
      await db.update(deploymentsTable).set({ planReadAt: sql`now() - interval '10 minutes'` });
      app.get(AdminClient).forget();
      await api().get(path).expect(200);
      const refreshed = await readAt();
      // A read that left from the old address writes nothing once the address changed.
      const [row] = await db.select().from(deploymentsTable);
      await app
        .get(ProjectsService)
        .keepPlan(row!.id, elsewhereUrl, { ...descriptionOf("shipping"), port: 9999 });

      expect(same).toEqual(first);
      expect(refreshed!.getTime()).toBeGreaterThan(first!.getTime());
      const [kept] = await db.select({ plan: deploymentsTable.plan }).from(deploymentsTable);
      expect((kept!.plan as AdminApp).port).toBe(3001);
    });
  });
});

/** The names of the tests, resolved as a DNS would: each address of a name must be checked. */
const NAMES: Record<string, string[]> = {
  "here.test": ["127.0.0.1"],
  "metadata.test": ["169.254.169.254"],
  "mixed.test": ["127.0.0.1", "169.254.169.254"],
};
const lookupOfTests: LookupFunction = (hostname, options, callback) => {
  const addresses = NAMES[hostname]?.map((address) => ({ address, family: isIP(address) }));
  if (addresses === undefined) {
    const missing = Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), {
      code: "ENOTFOUND",
    });
    callback(missing, "");
  } else if (options.all) {
    callback(null, addresses);
  } else {
    callback(null, addresses[0]!.address, addresses[0]!.family);
  }
};

describe("the addresses of environments the platform connects to", () => {
  // An app under each setting, and an admin API on this machine that counts its connections.
  let anyApp: INestApplication;
  let publicApp: INestApplication;
  let port: string;
  let connections = 0;
  const server = createServer(serveAdminApi).on("connection", () => {
    connections += 1;
  });

  beforeAll(async () => {
    port = new URL(await listen(server)).port;
    [anyApp, publicApp] = await Promise.all([
      startApp({
        env: { ENVIRONMENT_KEYS_SECRET: SECRET, ENVIRONMENT_ADDRESSES: "any" },
        override: (builder) => builder.overrideProvider(LOOKUP).useValue(lookupOfTests),
      }),
      startApp({ env: { ENVIRONMENT_KEYS_SECRET: SECRET, ENVIRONMENT_ADDRESSES: "public" } }),
    ]);
    await Promise.all([anyApp.listen(0, "127.0.0.1"), publicApp.listen(0, "127.0.0.1")]);
  });

  beforeEach(async () => {
    mode = "ok";
    connections = 0;
    await anyApp.get<Db>(DB).delete(projectsTable);
  });

  afterAll(async () => {
    await Promise.all([anyApp.close(), publicApp.close()]);
    server.closeAllConnections();
    server.close();
  });

  /** An environment at `url`, saved through `app`: the state of its API, and its runs. */
  async function read(app: INestApplication, url: string) {
    const api = () => request(app.getHttpServer());
    const { body: project } = await api()
      .post("/projects")
      .send({ name: "Boutique", applications: [MAIN_API] })
      .expect(201);
    const environment = project.environments.find(
      (item: { slug: string }) => item.slug === "staging",
    );
    await api()
      .put(`/projects/${project.id}/environments/${environment.id}`)
      .send({
        name: "Staging",
        key: KEY,
        deployments: [{ application: project.applications[0].id, deployed: true, url }],
      })
      .expect(200);
    const base = `/projects/${project.id}/environments/${environment.id}`;
    const { body: health } = await api().get(`${base}/health`).expect(200);
    const state = health.applications[0];
    const runs = await api().get(`${base}/runs`);
    return { state, runs };
  }

  it("reaches an environment of this machine under any, by its address or a name, and refuses it under public, saying why", async () => {
    const byAddress = await read(anyApp, `http://127.0.0.1:${port}`);
    const byName = await read(anyApp, `http://here.test:${port}`);
    expect(byAddress.state).toMatchObject({ state: "up" });
    expect(byName.state).toMatchObject({ state: "up" });
    expect(connections).toBeGreaterThan(0);
    connections = 0;

    const { state, runs } = await read(publicApp, `http://127.0.0.1:${port}`);

    expect(state).toMatchObject({
      state: "blocked",
      message: `http://127.0.0.1:${port} leads to 127.0.0.1, an address the platform does not connect to: loopback (127.0.0.0/8), this server, refused as ENVIRONMENT_ADDRESSES is public`,
    });
    expect(runs.status).toBe(424);
    expect(runs.body).toEqual({ statusCode: 424, problem: "blocked", message: state.message });
    expect(connections).toBe(0);
  });

  it("refuses under public a name of this machine, as the system resolves it", async () => {
    const { state } = await read(publicApp, `http://localhost:${port}`);

    expect(state.state).toBe("blocked");
    expect(state.message).toMatch(
      /^http:\/\/localhost:\d+ leads to (::1|127\.0\.0\.1), an address the platform does not connect to: loopback/,
    );
    expect(connections).toBe(0);
  });

  it.each([
    // What is typed, what the platform keeps of it, and where it leads.
    [
      "a name that resolves to it",
      "http://metadata.test",
      "http://metadata.test",
      "169.254.169.254",
      "",
    ],
    [
      "a name that resolves to it and to this machine",
      "http://mixed.test:PORT",
      "http://mixed.test:PORT",
      "169.254.169.254",
      "",
    ],
    [
      "its IPv4-mapped form",
      "http://[::ffff:169.254.169.254]/",
      "http://[::ffff:a9fe:a9fe]",
      "::ffff:a9fe:a9fe",
      "the IPv4-mapped form of 169.254.169.254, ",
    ],
  ])(
    "refuses under any the metadata address of the cloud, reached by %s, without a connection",
    async (_name, typed, kept, address, form) => {
      const { state, runs } = await read(anyApp, typed.replace("PORT", port));

      expect(state).toMatchObject({
        state: "blocked",
        message: `${kept.replace("PORT", port)} leads to ${address}, an address the platform does not connect to: ${form}link-local (169.254.0.0/16), where clouds serve the metadata of their servers`,
      });
      expect(runs.body).toEqual({ statusCode: 424, problem: "blocked", message: state.message });
      expect(JSON.stringify([state, runs.body])).not.toContain(KEY);
      expect(connections).toBe(0);
    },
  );
});

describe("the repository of a project", () => {
  const executor = new FakeExecutor();
  let app: INestApplication;
  let db: Db;
  const api = () => request(app.getHttpServer());
  const REMOTE = "https://git.example.com/team/shop.git";
  const TOKEN = "ghp_a-token-of-the-tests-1234";

  async function newProject(
    applications: object[] = [{ slug: "shop", name: "Boutique", type: "api" }],
  ) {
    const { body } = await api()
      .post("/projects")
      .send({ name: "Ma Boutique", applications })
      .expect(201);
    return body.id as string;
  }

  function emptyRemote(token?: string) {
    executor.remotes.set(REMOTE, { defaultBranch: "main", branches: new Map(), token });
  }

  beforeAll(async () => {
    app = await startApp({
      env: { ENVIRONMENT_KEYS_SECRET: SECRET },
      override: (builder) => builder.overrideProvider(ExecutorClient).useValue(executor),
    });
    db = app.get<Db>(DB);
  });

  beforeEach(async () => {
    executor.reset();
    await db.delete(projectsTable);
  });

  afterAll(async () => {
    // No repository left behind: the e2e, which run without an executor, delete what is there.
    await db.delete(projectsTable);
    await app.close();
  });

  it("starts with none, and a project without one has no tree", async () => {
    const id = await newProject();
    const { body } = await api().get(`/projects/${id}/repository`).expect(200);
    expect(body).toEqual({
      createdAt: null,
      remote: null,
      fetchedAt: null,
      commitConvention: { kind: "none" },
      workspace: null,
    });
    const tree = await api()
      .get(`/projects/${id}/repository/tree`)
      .query({ branch: "main" })
      .expect(404);
    expect(tree.body.problem).toBe("not_found");
    await api().get(`/projects/${randomUUID()}/repository`).expect(404);
    expect(executor.calls).toEqual([]);
  });

  it("lists every file of a branch for the palette, and answers 404 for a project without a repository", async () => {
    const id = await newProject();
    await api().get(`/projects/${id}/repository/files`).query({ branch: "main" }).expect(404);
    await api()
      .put(`/projects/${id}/repository`)
      .send({ start: "empty", defaultBranch: "trunk" })
      .expect(201);

    const { body } = await api()
      .get(`/projects/${id}/repository/files`)
      .query({ branch: "trunk" })
      .expect(200);

    expect(body).toMatchObject({ branch: "trunk", truncated: false });
    expect(body.paths).toContain("package.json");
    expect(body.paths).toEqual(body.paths.toSorted());
    await api().get(`/projects/${id}/repository/files`).query({ branch: "" }).expect(400);
  });

  it("starts from scratch: the platform commits the monorepo of the first API", async () => {
    const id = await newProject();
    const { body } = await api()
      .put(`/projects/${id}/repository`)
      .send({ start: "empty", defaultBranch: "trunk" })
      .expect(201);
    expect(body).toMatchObject({
      remote: null,
      fetchedAt: null,
      workspace: { defaultBranch: "trunk" },
    });
    expect(body.workspace.branches.map((branch: { name: string }) => branch.name)).toEqual([
      "trunk",
    ]);

    const [commit] = executor.commits;
    expect(commit).toMatchObject({
      branch: "trunk",
      parent: null,
      message: STARTER_MESSAGE,
      author: PLATFORM_AUTHOR,
    });
    const paths = commit!.changes.map((change) => change.path);
    expect(paths).toContain("apps/shop/package.json");
    expect(paths).toContain("pnpm-workspace.yaml");
    expect(commit!.changes.find((change) => change.path === "package.json")?.content).toContain(
      '"name": "ma-boutique"',
    );

    const again = await api().get(`/projects/${id}/repository`).expect(200);
    expect(again.body.createdAt).toEqual(body.createdAt);
    const conflict = await api()
      .put(`/projects/${id}/repository`)
      .send({ start: "empty" })
      .expect(409);
    expect(conflict.body.problem).toBe("workspace_exists");
  });

  it("makes one repository of two asked at once, and keeps its workspace", async () => {
    const id = await newProject();

    const answers = await Promise.all(
      [0, 1].map(async () => {
        const { status, body } = await api()
          .put(`/projects/${id}/repository`)
          .send({ start: "empty" });
        return { status, problem: body.problem as string | undefined };
      }),
    );

    expect(answers.map((answer) => answer.status).toSorted((a, b) => a - b)).toEqual([201, 409]);
    expect(answers.find((answer) => answer.status === 409)?.problem).toBe("workspace_exists");
    // The second waited for the first, and found its repository: the executor was asked once.
    expect(
      executor.calls.filter((call) => call.action === "createWorkspace" && call.projectId === id),
    ).toHaveLength(1);
    expect(executor.workspaces.has(id)).toBe(true);
    expect(executor.commits).toHaveLength(1);
    await api().get(`/projects/${id}/repository/tree`).query({ branch: "main" }).expect(200);
  });

  it("answers 404 when the project goes while its repository is made, and leaves no workspace", async () => {
    const id = await newProject();
    const commit = executor.commit.bind(executor);
    const spy = vi.spyOn(executor, "commit").mockImplementationOnce(async (projectId, input) => {
      await db.delete(projectsTable).where(eq(projectsTable.id, id));
      return commit(projectId, input);
    });
    try {
      const { body } = await api()
        .put(`/projects/${id}/repository`)
        .send({ start: "empty" })
        .expect(404);

      expect(body.message).toBe("No such project");
      expect(executor.workspaces.has(id)).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it("answers once its first migration is started: the page that made it follows it at once", async () => {
    // The executor slow to take the job: the answer waits for it.
    const take = executor.startMigrations.bind(executor);
    const start = vi.spyOn(executor, "startMigrations").mockImplementationOnce(async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return take(...args);
    });
    try {
      const id = await newProject();
      await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);

      const { body } = await api()
        .get(`/projects/${id}/repository/jobs`)
        .query({ branch: "main", kind: "migrations" })
        .expect(200);
      expect(body.jobs).toEqual([expect.objectContaining({ kind: "migrations", branch: "main" })]);
    } finally {
      start.mockRestore();
    }
  });

  it("gives the repository even when its first migration cannot start, and logs why", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    const start = vi
      .spyOn(executor, "startMigrations")
      .mockRejectedValueOnce(new Error("The executor does not answer"));
    try {
      const id = await newProject();
      await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);

      await vi.waitFor(() =>
        expect(warn).toHaveBeenCalledWith(
          `First migration of ${id} not started: The executor does not answer`,
        ),
      );
      await api().get(`/projects/${id}/repository`).expect(200);
    } finally {
      start.mockRestore();
      warn.mockRestore();
    }
  });

  it("names the application api when the project declares none", async () => {
    const id = await newProject([]);
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    expect(executor.commits[0]!.changes.map((change) => change.path)).toContain(
      "apps/api/package.json",
    );
  });

  it("pushes the new monorepo to an empty remote, and keeps the token sealed", async () => {
    emptyRemote(TOKEN);
    const id = await newProject();
    const { body, text } = await api()
      .put(`/projects/${id}/repository`)
      .send({ start: "empty", remote: { url: REMOTE, token: TOKEN } })
      .expect(201);
    expect(body.remote).toMatchObject({ url: REMOTE, tokenHint: "1234" });
    expect(body.fetchedAt).not.toBeNull();
    expect(text).not.toContain(TOKEN);
    expect(executor.remotes.get(REMOTE)!.branches.has("main")).toBe(true);

    const [row] = await db
      .select()
      .from(repositoriesTable)
      .where(eq(repositoriesTable.projectId, id));
    expect(row!.token).not.toContain(TOKEN);
    const vault = app.get(KeyVault);
    expect(vault.open(row!.token!, repositoryBinding(id, REMOTE))).toBe(TOKEN);
    // Bound to its project: copied to another, it does not open.
    const other = randomUUID();
    expect(() => vault.open(row!.token!, repositoryBinding(other, REMOTE))).toThrow(
      `The key of deployment repository/${other} does not open for ${REMOTE}:`,
    );
  });

  it("leaves nothing behind when the remote is not empty, or refuses the token", async () => {
    executor.remotes.set(REMOTE, {
      defaultBranch: "main",
      branches: new Map([["main", "a".repeat(40)]]),
      token: TOKEN,
    });
    const id = await newProject();
    const full = await api()
      .put(`/projects/${id}/repository`)
      .send({ start: "empty", remote: { url: REMOTE, token: TOKEN } })
      .expect(409);
    expect(full.body.problem).toBe("remote_not_empty");
    const refused = await api()
      .put(`/projects/${id}/repository`)
      .send({ start: "remote", remote: { url: REMOTE, token: "wrong" } })
      .expect(424);
    expect(refused.body.problem).toBe("remote_auth");
    expect(executor.workspaces.has(id)).toBe(false);
    const { body } = await api().get(`/projects/${id}/repository`).expect(200);
    expect(body.createdAt).toBeNull();
  });

  it("takes an existing remote as it is, with its default branch", async () => {
    executor.remotes.set(REMOTE, {
      defaultBranch: "trunk",
      branches: new Map([
        ["trunk", "a".repeat(40)],
        ["staging", "b".repeat(40)],
      ]),
      token: TOKEN,
    });
    const id = await newProject();
    const { body } = await api()
      .put(`/projects/${id}/repository`)
      .send({ start: "remote", defaultBranch: "main", remote: { url: REMOTE, token: TOKEN } })
      .expect(201);
    expect(body.workspace.defaultBranch).toBe("trunk");
    expect(body.workspace.branches).toHaveLength(2);
    expect(executor.commits).toEqual([]);
  });

  // Production followed `main` whatever main branch « Nouveau projet » was given (test of
  // 2026-12-13, J7).
  it("has Production follow the main branch the repository starts on, the one typed or the remote's own, unless set by hand (J7)", async () => {
    const branches = async (id: string) => {
      const { body } = await api().get("/projects").expect(200);
      const project = body.projects.find((item: { id: string }) => item.id === id);
      return Object.fromEntries(
        project.environments.map((item: { slug: string; branch: string | null }) => [
          item.slug,
          item.branch,
        ]),
      );
    };
    const typed = await newProject();
    expect((await branches(typed)).production).toBe("main");
    await api()
      .put(`/projects/${typed}/repository`)
      .send({ start: "empty", defaultBranch: "trunk" })
      .expect(201);
    expect(await branches(typed)).toEqual({
      local: "dev",
      dev: "dev",
      staging: "staging",
      production: "trunk",
    });

    executor.remotes.set(REMOTE, {
      defaultBranch: "master",
      branches: new Map([["master", "a".repeat(40)]]),
      token: TOKEN,
    });
    const linked = await newProject();
    await api()
      .put(`/projects/${linked}/repository`)
      .send({ start: "remote", defaultBranch: "main", remote: { url: REMOTE, token: TOKEN } })
      .expect(201);
    expect((await branches(linked)).production).toBe("master");

    // A branch set in the form of Production before the repository is made stays.
    const set = await newProject();
    await saveFixed(api, set, { name: "Production", branch: "release" });
    await api()
      .put(`/projects/${set}/repository`)
      .send({ start: "empty", defaultBranch: "trunk" })
      .expect(201);
    expect((await branches(set)).production).toBe("release");
  });

  it("never has Production, protected, follow the branch Dev or Staging follows (test of 2026-12-15, L7)", async () => {
    const typed = await newProject();
    await api()
      .put(`/projects/${typed}/repository`)
      .send({ start: "empty", defaultBranch: "dev" })
      .expect(400);
    expect(executor.workspaces.has(typed)).toBe(false);

    // A repository that exists has the default branch it has: Production waits for its own.
    for (const branch of ["dev", "staging"]) {
      executor.remotes.set(REMOTE, {
        defaultBranch: branch,
        branches: new Map([[branch, "a".repeat(40)]]),
        token: TOKEN,
      });
      const id = await newProject();
      const made = await api()
        .put(`/projects/${id}/repository`)
        .send({ start: "remote", remote: { url: REMOTE, token: TOKEN } })
        .expect(201);
      expect(made.body.workspace.defaultBranch).toBe(branch);
      const { body } = await api().get("/projects").expect(200);
      const { environments } = body.projects.find((item: { id: string }) => item.id === id);
      const production = environments.find((item: { slug: string }) => item.slug === "production");
      expect(production.branch, branch).toBe("main");
    }
  });

  it("starts again after a workspace that a crash left without its row", async () => {
    const id = await newProject();
    await executor.createWorkspace(id, { defaultBranch: "main" });
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    expect(executor.commits).toHaveLength(1);
  });

  it("links an empty remote later, once", async () => {
    const id = await newProject();
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    emptyRemote(TOKEN);
    const { body } = await api()
      .put(`/projects/${id}/repository/remote`)
      .send({ url: REMOTE, token: TOKEN })
      .expect(200);
    expect(body.remote).toMatchObject({ url: REMOTE, tokenHint: "1234" });
    expect(executor.calls.at(-1)).toMatchObject({ action: "linkRemote", token: TOKEN });
    const twice = await api()
      .put(`/projects/${id}/repository/remote`)
      .send({ url: REMOTE, token: TOKEN })
      .expect(409);
    expect(twice.body.problem).toBe("has_remote");
  });

  it("fetches with the token it keeps, and keeps a new one only once it works", async () => {
    emptyRemote(TOKEN);
    const id = await newProject();
    await api()
      .put(`/projects/${id}/repository`)
      .send({ start: "empty", remote: { url: REMOTE, token: TOKEN } })
      .expect(201);
    executor.remotes.get(REMOTE)!.branches.set("staging", "c".repeat(40));
    const fetched = await api().post(`/projects/${id}/repository/fetch`).expect(200);
    expect(fetched.body.workspace.branches.map((branch: { name: string }) => branch.name)).toEqual([
      "main",
      "staging",
    ]);
    expect(executor.calls.at(-1)).toMatchObject({ action: "fetch", token: TOKEN });

    // The owner of the remote replaced the token: the old one no longer works.
    executor.remotes.get(REMOTE)!.token = "ghp_new-token-9876";
    const wrong = await api()
      .put(`/projects/${id}/repository/token`)
      .send({ token: "ghp_still-wrong-0000" })
      .expect(424);
    expect(wrong.body.problem).toBe("remote_auth");
    const kept = await api().get(`/projects/${id}/repository`).expect(200);
    expect(kept.body.remote.tokenHint).toBe("1234");
    const replaced = await api()
      .put(`/projects/${id}/repository/token`)
      .send({ token: "ghp_new-token-9876" })
      .expect(200);
    expect(replaced.body.remote.tokenHint).toBe("9876");
    await api().post(`/projects/${id}/repository/fetch`).expect(200);
    expect(executor.calls.at(-1)).toMatchObject({ action: "fetch", token: "ghp_new-token-9876" });
  });

  it("has nothing to fetch without a remote", async () => {
    const id = await newProject();
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    const { body } = await api().post(`/projects/${id}/repository/fetch`).expect(409);
    expect(body.problem).toBe("no_remote");
    await api().put(`/projects/${id}/repository/token`).send({ token: TOKEN }).expect(409);
  });

  it("creates branches, and reads folders and files", async () => {
    emptyRemote(TOKEN);
    const id = await newProject();
    await api()
      .put(`/projects/${id}/repository`)
      .send({ start: "empty", remote: { url: REMOTE, token: TOKEN } })
      .expect(201);
    const { body } = await api()
      .post(`/projects/${id}/repository/branches`)
      .send({ name: "feature/orders", from: "main" })
      .expect(201);
    expect(body).toMatchObject({ name: "feature/orders", pushed: true });
    expect(executor.calls.at(-1)).toMatchObject({ action: "createBranch", token: TOKEN });
    const exists = await api()
      .post(`/projects/${id}/repository/branches`)
      .send({ name: "feature/orders", from: "main" })
      .expect(409);
    expect(exists.body.problem).toBe("branch_exists");

    const root = await api()
      .get(`/projects/${id}/repository/tree`)
      .query({ branch: "feature/orders" })
      .expect(200);
    expect(root.body.entries.map((entry: { path: string }) => entry.path)).toContain("apps");
    const file = await api()
      .get(`/projects/${id}/repository/file`)
      .query({ branch: "main", path: "pnpm-workspace.yaml" })
      .expect(200);
    expect(file.body).toMatchObject({ encoding: "utf-8", path: "pnpm-workspace.yaml" });
    await api()
      .get(`/projects/${id}/repository/file`)
      .query({ branch: "main", path: "nope.ts" })
      .expect(404);

    // As one of its commits had it: the code a version of a workflow started with (ADR 0022).
    const started = executor.workspaces.get(id)!.branches.get("main")!;
    await executor.commit(id, {
      branch: "main",
      parent: started,
      message: "chore: later",
      token: TOKEN,
      author: { name: "Ada", email: "ada@example.com" },
      changes: [{ path: "pnpm-workspace.yaml", content: "packages: []\n" }],
    });
    const before = await api()
      .get(`/projects/${id}/repository/file`)
      .query({ branch: "main", path: "pnpm-workspace.yaml", commit: started })
      .expect(200);
    expect(before.body).toMatchObject({ commit: started, content: file.body.content });
    const invalid = await api()
      .get(`/projects/${id}/repository/file`)
      .query({ branch: "main", path: "pnpm-workspace.yaml", commit: "HEAD~1" })
      .expect(400);
    expect(JSON.stringify(invalid.body)).toContain("The identifier of a commit");
  });

  it("says when each version of a workflow started, as the executor reads it (ADR 0022)", async () => {
    const id = await newProject();
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    const history = {
      branch: "main",
      head: "a".repeat(40),
      path: "apps/api/src/orders/ship-order.workflow.ts",
      versions: [
        {
          version: 2,
          commit: "b".repeat(40),
          at: "2026-12-14T10:00:00.000Z",
          reasons: [
            {
              key: "change.step.removed",
              values: { name: "label" },
              message: "step label removed",
            },
          ],
        },
        { version: 1, commit: "c".repeat(40), at: "2026-12-10T10:00:00.000Z", reasons: null },
      ],
      complete: true,
    };
    executor.versionHistories.set(`${id} main ship-order`, history);
    const read = (slug: string) =>
      api().get(`/projects/${id}/repository/version-history`).query({ branch: "main", slug });

    expect((await read("ship-order").expect(200)).body).toEqual(history);
    expect((await read("other").expect(404)).body.problem).toBe("not_found");
    await api()
      .get(`/projects/${id}/repository/version-history`)
      .query({ branch: "main" })
      .expect(400);
  });

  it("finds the code of a version of a workflow, in the branch or a commit before (ADR 0022)", async () => {
    const id = await newProject();
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    const path = "apps/api/src/orders/ship-order.v1.workflow.ts";
    const code = `@Workflow({ slug: "ship-order", version: 1, trigger: { type: "event", event: "order.paid" } })
export class ShipOrderWorkflowV1 {
  async run() {}
}
`;
    const at = (changes: { path: string; content: string | null }[]) =>
      executor.commit(id, {
        branch: "main",
        parent: executor.workspaces.get(id)!.branches.get("main")!,
        message: "chore: versions",
        author: { name: "Ada", email: "ada@example.com" },
        changes,
      });
    const source = (version: number | string) =>
      api()
        .get(`/projects/${id}/repository/version-source`)
        .query({ branch: "main", slug: "ship-order", version });
    const kept = await at([{ path, content: code }]);
    expect((await source(1).expect(200)).body).toEqual({
      branch: "main",
      inHead: true,
      path,
      commit: kept.commit,
      content: null,
    });
    await at([{ path, content: null }]);
    expect((await source(1).expect(200)).body).toEqual({
      branch: "main",
      inHead: false,
      path,
      commit: kept.commit,
      content: code,
    });
    expect((await source(2).expect(404)).body.problem).toBe("not_found");
    await source("one").expect(400);
  });

  it("serves the bytes of a file: an image to show, any other file to save", async () => {
    const id = await newProject();
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    await executor.commit(id, {
      branch: "main",
      parent: executor.workspaces.get(id)!.branches.get("main")!,
      message: "chore: files",
      author: { name: "Ada", email: "ada@example.com" },
      changes: [
        { path: "apps/site/public/logo.PNG", content: "the bytes of a logo" },
        { path: "seed/images.zip", content: "PK" },
        { path: "icon.svg", content: "<svg onload='alert(1)'/>" },
        { path: 'Été "1".png', content: "é" },
      ],
    });
    const raw = (path: string) =>
      api()
        .get(`/projects/${id}/repository/raw`)
        .query({ branch: "main", path })
        .buffer(true)
        .parse((response, done) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () => done(null, Buffer.concat(chunks)));
        });

    const logo = await raw("apps/site/public/logo.PNG").expect(200);
    expect(logo.body.toString()).toBe("the bytes of a logo");
    expect(logo.headers).toMatchObject({
      "content-type": "image/png",
      "content-disposition": `inline; filename="logo.PNG"; filename*=UTF-8''logo.PNG`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "private, no-cache",
      etag: `"${FakeExecutor.blob("the bytes of a logo")}"`,
    });
    expect(executor.calls.at(-1)).toMatchObject({ action: "raw" });

    // The same bytes asked again: not sent again.
    await raw("apps/site/public/logo.PNG").set("If-None-Match", logo.headers.etag!).expect(304);
    // To save, even an image.
    const saved = await raw("apps/site/public/logo.PNG").query({ download: "1" }).expect(200);
    expect(saved.headers["content-disposition"]).toMatch(/^attachment; /);
    // The blob the console read, in its address: the same bytes, whatever it says.
    const keyed = await raw("apps/site/public/logo.PNG")
      .query({ sha: "b".repeat(40) })
      .expect(200);
    expect(keyed.body.toString()).toBe("the bytes of a logo");

    // Any other file is bytes to save, an SVG too, which could run a script.
    for (const path of ["seed/images.zip", "icon.svg"]) {
      const file = await raw(path).expect(200);
      expect(file.headers["content-type"]).toBe("application/octet-stream");
      expect(file.headers["content-disposition"]).toMatch(/^attachment; /);
    }
    // A name past ASCII: plain for old readers, whole in UTF-8.
    const named = await raw('Été "1".png').expect(200);
    expect(named.headers["content-disposition"]).toBe(
      `inline; filename="_t_ _1_.png"; filename*=UTF-8''%C3%89t%C3%A9%20%221%22.png`,
    );

    await raw("nope.png").expect(404);
    await api()
      .get(`/projects/${id}/repository/raw`)
      .query({ branch: "main", path: "a.png", download: "yes" })
      .expect(400);
    await api()
      .get(`/projects/${id}/repository/raw`)
      .query({ branch: "main", path: "a.png", sha: "not a sha" })
      .expect(400);
    await api()
      .get(`/projects/${randomUUID()}/repository/raw`)
      .query({ branch: "main", path: "a.png" })
      .expect(404);
  });

  // « Télécharger le code » (staging test of 2026-12-13, owner's yes of 2026-12-14): the code of
  // a project with no remote, which no clone can get.
  it("serves the committed files of a branch as a zip named for the project and the branch", async () => {
    const id = await newProject();
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    // « Ma Boutique », the name newProject gives.
    const slug = "ma-boutique";
    await api()
      .post(`/projects/${id}/repository/branches`)
      .send({ name: "feature/orders", from: "main" })
      .expect(201);
    const archive = (branch: string) =>
      api()
        .get(`/projects/${id}/repository/archive`)
        .query({ branch })
        .buffer(true)
        .parse((response, done) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () => done(null, Buffer.concat(chunks)));
        });

    const main = await archive("main").expect(200);
    expect(main.body.toString()).toBe(`zip of main under ${slug}-main/`);
    expect(main.headers).toMatchObject({
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${slug}-main.zip"; filename*=UTF-8''${slug}-main.zip`,
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
    });
    expect(executor.calls.at(-1)).toMatchObject({ action: "archive" });
    // A branch in a folder: its slash would be a folder in the name of the file.
    const feature = await archive("feature/orders").expect(200);
    expect(feature.body.toString()).toBe(`zip of feature/orders under ${slug}-feature-orders/`);
    expect(feature.headers["content-disposition"]).toBe(
      `attachment; filename="${slug}-feature-orders.zip"; filename*=UTF-8''${slug}-feature-orders.zip`,
    );

    await archive("nope").expect(404);
    await api().get(`/projects/${id}/repository/archive`).expect(400);
    await archive("a..b").expect(400);
    await api()
      .get(`/projects/${randomUUID()}/repository/archive`)
      .query({ branch: "main" })
      .expect(404);
  });

  it("gives the element index of a branch, as the executor reads it", async () => {
    const id = await newProject();
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);

    const index = await api()
      .get(`/projects/${id}/repository/index`)
      .query({ branch: "main" })
      .expect(200);
    expect(index.body).toMatchObject({ branch: "main", truncated: false, problems: [] });
    expect(index.body.head).toMatch(/\S/);
    expect(Array.isArray(index.body.elements)).toBe(true);
    expect(executor.calls.at(-1)).toMatchObject({ action: "index" });
    await api().get(`/projects/${id}/repository/index`).query({ branch: "nope" }).expect(404);
    await api().get(`/projects/${id}/repository/index`).query({ branch: "a..b" }).expect(400);
    await api()
      .get(`/projects/${randomUUID()}/repository/index`)
      .query({ branch: "main" })
      .expect(404);
  });

  it("relays the schema of an event field by field, as the executor read it (G3)", async () => {
    const id = await newProject();
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    const before = await api()
      .get(`/projects/${id}/repository/index`)
      .query({ branch: "main" })
      .expect(200);
    await executor.commit(id, {
      branch: "main",
      parent: before.body.head,
      message: "feat(api): order.placed",
      author: { name: "Ada", email: "ada@example.com" },
      changes: [
        {
          path: "apps/api/src/orders/events/order-placed.event.ts",
          content: `import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const orderPlacedEvent = defineEvent(
  "order.placed",
  z.object({ order_id: z.uuid(), lines: z.array(z.object({ sku: z.string() })).min(1) }),
);
`,
        },
      ],
    });

    const index = await api()
      .get(`/projects/${id}/repository/index`)
      .query({ branch: "main" })
      .expect(200);
    const event = index.body.elements.find((element: { kind: string }) => element.kind === "event");
    // Flat, each field with what the table shows and its code: none of it left out on the way.
    expect(event.schema).toEqual({
      fields: [
        {
          name: "order_id",
          type: "text",
          format: "uuid",
          code: "z.uuid()",
          at: expect.any(Object),
        },
        {
          name: "lines",
          type: "object",
          array: true,
          items: { min: 1 },
          code: "z.array(z.object({ sku: z.string() })).min(1)",
          at: expect.any(Object),
        },
        {
          name: "sku",
          parent: "lines[]",
          type: "text",
          code: "z.string()",
          at: expect.any(Object),
        },
      ],
    });
    expect(event.fields).toEqual(["order_id", "lines"]);
  });

  it("relays the documentation of a field, as a text or as the code that gives it (G3)", async () => {
    const id = await newProject();
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    const before = await api()
      .get(`/projects/${id}/repository/index`)
      .query({ branch: "main" })
      .expect(200);
    await executor.commit(id, {
      branch: "main",
      parent: before.body.head,
      message: "feat(api): order.placed",
      author: { name: "Ada", email: "ada@example.com" },
      changes: [
        {
          path: "apps/api/src/orders/events/order-placed.event.ts",
          content: `import { defineEvent } from "@repo/workflow";
import { z } from "zod";

import { AMOUNT_DOC } from "#src/orders/docs";

export const orderPlacedEvent = defineEvent(
  "order.placed",
  z.object({ order_id: z.uuid().describe("La commande passée"), amount: z.int().describe(AMOUNT_DOC) }),
);
`,
        },
      ],
    });

    const index = await api()
      .get(`/projects/${id}/repository/index`)
      .query({ branch: "main" })
      .expect(200);
    const event = index.body.elements.find((element: { kind: string }) => element.kind === "event");
    expect(
      event.schema.fields.map(
        ({ name, description, descriptionCode }: Record<string, string | undefined>) => ({
          name,
          description,
          descriptionCode,
        }),
      ),
    ).toEqual([
      { name: "order_id", description: "La commande passée" },
      { name: "amount", descriptionCode: "AMOUNT_DOC" },
    ]);
  });

  it("relays « Sans doublon » of a list and the dates around a date (G3)", async () => {
    const id = await newProject();
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    const before = await api()
      .get(`/projects/${id}/repository/index`)
      .query({ branch: "main" })
      .expect(200);
    await executor.commit(id, {
      branch: "main",
      parent: before.body.head,
      message: "feat(api): order.placed",
      author: { name: "Ada", email: "ada@example.com" },
      changes: [
        {
          path: "apps/api/src/orders/events/order-placed.event.ts",
          content: `import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const orderPlacedEvent = defineEvent(
  "order.placed",
  z.object({
    tags: z.array(z.string()).min(1).refine((items) => new Set(items).size === items.length),
    placed_at: z.date().min(new Date("2026-01-01")).max(new Date("2026-12-31T23:59:59Z")),
  }),
);
`,
        },
      ],
    });

    const index = await api()
      .get(`/projects/${id}/repository/index`)
      .query({ branch: "main" })
      .expect(200);
    const event = index.body.elements.find((element: { kind: string }) => element.kind === "event");
    expect(
      event.schema.fields.map(({ name, items, after, before: until }: Record<string, unknown>) => ({
        name,
        items,
        after,
        before: until,
      })),
    ).toEqual([
      { name: "tags", items: { min: 1, unique: true } },
      { name: "placed_at", after: "2026-01-01", before: "2026-12-31T23:59:59Z" },
    ]);
  });

  it("relays the check, the message and the place of a rule in code (G3)", async () => {
    const id = await newProject();
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    const before = await api()
      .get(`/projects/${id}/repository/index`)
      .query({ branch: "main" })
      .expect(200);
    await executor.commit(id, {
      branch: "main",
      parent: before.body.head,
      message: "feat(api): order.placed",
      author: { name: "Ada", email: "ada@example.com" },
      changes: [
        {
          path: "apps/api/src/orders/events/order-placed.event.ts",
          content: `import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const orderPlacedEvent = defineEvent(
  "order.placed",
  z
    .object({ day: z.iso.date().refine(isWorkday, "Un jour ouvré"), name: z.string().trim() })
    .refine((value) => value.day !== "", { message: "Un jour", path: ["day"] }),
);
`,
        },
      ],
    });

    const index = await api()
      .get(`/projects/${id}/repository/index`)
      .query({ branch: "main" })
      .expect(200);
    const event = index.body.elements.find((element: { kind: string }) => element.kind === "event");
    const [day, name] = event.schema.fields;
    expect(day.rules).toEqual([
      {
        name: "isWorkday",
        code: '.refine(isWorkday, "Un jour ouvré")',
        at: { from: expect.any(Number), to: expect.any(Number), line: 7, endLine: 7 },
        check: "isWorkday",
        message: "Un jour ouvré",
      },
    ]);
    expect(name.rules).toEqual([
      { name: "trim", code: ".trim()", at: expect.objectContaining({ line: 7 }) },
    ]);
    expect(event.schema.rules).toEqual([
      {
        name: "refine",
        code: '.refine((value) => value.day !== "", { message: "Un jour", path: ["day"] })',
        at: expect.objectContaining({ line: 8 }),
        check: '(value) => value.day !== ""',
        messageCode: '{ message: "Un jour", path: ["day"] }',
      },
    ]);
  });

  it("relays the values a column lists, its mode, its list and what an insert must give it (P15)", async () => {
    const id = await newProject();
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    const before = await api()
      .get(`/projects/${id}/repository/index`)
      .query({ branch: "main" })
      .expect(200);
    await executor.commit(id, {
      branch: "main",
      parent: before.body.head,
      message: "feat(db): parcels",
      author: { name: "Ada", email: "ada@example.com" },
      changes: [
        {
          path: "packages/db/src/tables/parcels.table.ts",
          content: `import { snakeCase, text, timestamp } from "drizzle-orm/pg-core";

export const parcelsTable = snakeCase.table("parcels", {
  state: text({ enum: ["new", "sent"] }).notNull(),
  sent_at: timestamp({ withTimezone: true, mode: "string" }).defaultNow(),
  tags: text().array(),
});
`,
        },
      ],
    });

    const index = await api()
      .get(`/projects/${id}/repository/index`)
      .query({ branch: "main" })
      .expect(200);
    const table = index.body.elements.find(
      (element: { kind: string; name?: string }) =>
        element.kind === "table" && element.name === "parcels",
    );
    // And what an insert must give each: a value, or nothing the database fills.
    expect(table.columns).toEqual([
      {
        name: "state",
        type: "text",
        values: ["new", "sent"],
        required: true,
        at: expect.any(Object),
      },
      {
        name: "sent_at",
        type: "timestamp",
        mode: "string",
        filled: true,
        at: expect.any(Object),
      },
      { name: "tags", type: "text", array: true, at: expect.any(Object) },
    ]);
  });

  it("formats a file of the editor as its project does, with the settings of its branch", async () => {
    const id = await newProject();
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    const path = "apps/api/src/orders/workflows/ship.workflow.ts";

    // The starter's settings sort the imports, as a generated project has them.
    const formatted = await api()
      .post(`/projects/${id}/repository/format`)
      .send({
        branch: "main",
        path,
        content: 'import { b } from "x";\nimport { a } from "a";\nconst  y = {a:1}\n',
      })
      .expect(200);
    expect(formatted.body).toEqual({
      content: 'import { a } from "a";\nimport { b } from "x";\nconst y = { a: 1 };\n',
    });
    expect(executor.calls.at(-1)).toMatchObject({ action: "file" });

    // Code that does not parse is not formatted: the editor keeps what it wrote.
    const broken = await api()
      .post(`/projects/${id}/repository/format`)
      .send({ branch: "main", path, content: "const = ;\n" })
      .expect(400);
    expect(broken.body).toMatchObject({ problem: "unformatted", said: expect.stringMatching(/./) });
    await api()
      .post(`/projects/${id}/repository/format`)
      .send({ branch: "main", path: "../x.ts", content: "" })
      .expect(400);
    await api()
      .post(`/projects/${randomUUID()}/repository/format`)
      .send({ branch: "main", path, content: "" })
      .expect(404);
    // Only TypeScript: the editor formats workflows.
    for (const other of ["README.md", "package.json", "Makefile"]) {
      await api()
        .post(`/projects/${id}/repository/format`)
        .send({ branch: "main", path: other, content: "" })
        .expect(400);
    }
  });

  // Express parses 100 KB of JSON by default: a longer file got a 413 before its schema read it.
  it("formats a file as long as a draft, and refuses a longer one with the schema's message", async () => {
    const id = await newProject();
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    const path = "apps/api/src/orders/workflows/ship.workflow.ts";
    const lines = Array.from({ length: 7000 }, (_, index) => index);
    const content = lines.map((index) => `const  a${index} = {b:"c"}\n`).join("");
    expect(content.length).toBeGreaterThan(150_000);

    const formatted = await api()
      .post(`/projects/${id}/repository/format`)
      .send({ branch: "main", path, content })
      .expect(200);
    expect(formatted.body.content).toBe(
      lines.map((index) => `const a${index} = { b: "c" };\n`).join(""),
    );

    const over = await api()
      .post(`/projects/${id}/repository/format`)
      .send({ branch: "main", path, content: "\u0001".repeat(MAX_DRAFT_LENGTH + 1) })
      .expect(400);
    expect(over.body.message).toEqual(["content: 2 MB at most"]);
  });

  describe("the applications read in apps/* (lot 3)", () => {
    /** A project whose repository starts from the starter: its folder apps/shop. */
    async function started(applications?: object[]) {
      const id = await newProject(applications);
      await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
      await openMain(api, id);
      return id;
    }

    const read = async (id: string) =>
      (await api().get(`/projects/${id}/applications`).expect(200)).body as {
        branch: string | null;
        devBranch: string | null;
        problem: string | null;
        changed: boolean;
        applications: {
          id: string;
          slug: string;
          name: string;
          type: string;
          missingSince: string | null;
        }[];
        kinds: Record<string, string>;
        unrecognised: { folder: string; reason: string }[];
      };

    it("takes each folder of the default branch that reads as an application, and says why the others do not", async () => {
      const id = await started([
        { slug: "shop", name: "Boutique", type: "api" },
        { slug: "ship", name: "shipping", type: "api" },
      ]);
      await push(executor, id, {
        "apps/shipping/package.json": AN_API,
        "apps/site/package.json": A_SITE,
        "apps/docs/README.md": "# Docs\n",
        "apps/Bad_Name/package.json": AN_API,
        "apps/broken/package.json": "{",
        "apps/list/package.json": "[]",
        "apps/plain/package.json": JSON.stringify({ dependencies: { "@nestjs/core": "^12.0.0" } }),
        "apps/notes.md": "Pas une application.\n",
      });

      const first = await read(id);
      const trees = executor.calls.filter((call) => call.action === "tree").length;
      const again = await read(id);

      expect(first).toMatchObject({ branch: "main", problem: null, changed: true });
      expect(
        first.applications.map(({ slug, name, type, missingSince }) => ({
          slug,
          name,
          type,
          missing: missingSince !== null,
        })),
      ).toEqual([
        { slug: "shop", name: "Boutique", type: "api", missing: false },
        // Declared at the creation, with no folder in the starter.
        { slug: "ship", name: "shipping", type: "api", missing: true },
        // Named after its folder, or after it with a number when another has that name.
        { slug: "shipping", name: "shipping 2", type: "api", missing: false },
        { slug: "site", name: "site", type: "web", missing: false },
      ]);
      expect(first.unrecognised).toEqual([
        {
          folder: "Bad_Name",
          reason: "name",
        },
        { folder: "broken", reason: "not_json" },
        { folder: "docs", reason: "no_package" },
        { folder: "list", reason: "not_json" },
        {
          folder: "plain",
          reason: "neither",
        },
      ]);
      // The branch has not moved: nothing is read again, nothing changes.
      expect(again).toEqual({ ...first, changed: false });
      expect(executor.calls.filter((call) => call.action === "tree").length).toBe(trees);
      const { body } = await api().get("/projects").expect(200);
      expect(body.projects[0].applications).toEqual(first.applications);
    });

    it("says an application missing while its folder is gone, and keeps its addresses until it comes back", async () => {
      const id = await started([{ slug: "shop", name: "Boutique", type: "api" }]);
      const [shop] = (await read(id)).applications;
      const { body: environment } = await saveFixed(
        api,
        id,
        {
          name: "Staging",
          key: KEY,
          deployments: [
            {
              application: shop!.id,
              deployed: true,
              url: "https://shop.example.com",
            },
          ],
        },
        { slug: "staging" },
      );

      await push(executor, id, { "apps/shop/package.json": null });
      // Dev runs it still, from its own branch.
      expect(await read(id)).toMatchObject({ changed: false, devBranch: "dev" });
      await push(executor, id, { "apps/shop/package.json": null }, "dev");
      const gone = await read(id);
      await push(executor, id, { "apps/shop/package.json": A_SITE });
      const back = await read(id);

      expect(gone.changed).toBe(true);
      expect(gone.applications[0]!.missingSince).not.toBeNull();
      expect(back.changed).toBe(true);
      // Back, as a site now: the row follows its code, with its addresses.
      expect(back.applications[0]).toMatchObject({ slug: "shop", type: "web", missingSince: null });
      const deployments = await db
        .select()
        .from(deploymentsTable)
        .where(eq(deploymentsTable.environmentId, environment.id));
      expect(deployments.map((row) => row.url)).toEqual(["https://shop.example.com"]);
    });

    it("deletes an application only once its folder is gone", async () => {
      const id = await started([{ slug: "shop", name: "Boutique", type: "api" }]);
      const [shop] = (await read(id)).applications;

      const kept = await api().delete(`/projects/${id}/applications/${shop!.id}`).expect(409);
      await push(executor, id, { "apps/shop/package.json": "{" });
      await api().delete(`/projects/${id}/applications/${shop!.id}`).expect(409);
      await push(executor, id, { "apps/shop/package.json": "{" }, "dev");
      // Its folder no longer reads as an application: the deletion reads it again first.
      await api().delete(`/projects/${id}/applications/${shop!.id}`).expect(204);
      const after = await read(id);

      expect(kept.body.message).toBe(
        "The repository has its folder apps/shop: delete the folder first",
      );
      expect(after.applications).toEqual([]);
      expect(after.unrecognised).toEqual([{ folder: "shop", reason: "not_json" }]);
    });

    // It waited for a merge into the branch of Production (test of 2026-12-16, N3).
    it("takes an application as soon as the branch of Dev has it, and runs it there (N3)", async () => {
      const id = await started([{ slug: "shop", name: "Boutique", type: "api" }]);
      expect(await read(id)).toMatchObject({ branch: "main", devBranch: "dev" });
      const { body } = await api()
        .post(`/projects/${id}/applications`)
        .send({ name: "Livraisons", slug: "deliveries", type: "api", port: 3001, branch: "dev" })
        .expect(201);
      expect(body.application.upcoming).toBe(true);
      // On a branch neither Dev nor the repository starts from, it still waits.
      await executor.createBranch(id, { name: "feature", from: "dev" });
      await push(executor, id, { "apps/deliveries/package.json": AN_API }, "feature");
      expect((await read(id)).changed).toBe(false);

      await push(executor, id, { "apps/deliveries/package.json": AN_API }, "dev");
      const there = await read(id);

      expect(there.changed).toBe(true);
      expect(there.applications.map(({ slug }) => slug)).toEqual(["shop", "deliveries"]);
      expect(there.applications[1]).toMatchObject({ upcoming: false, missingSince: null });
      await vi.waitFor(() => {
        expect(executor.devs.get(id)?.apps.map((app) => app.id)).toEqual(["shop", "deliveries"]);
      });
      // Merged, it is the same one.
      await push(executor, id, { "apps/deliveries/package.json": AN_API });
      expect(await read(id)).toEqual({ ...there, changed: false });
    });

    // Asked to build one it does not find, turbo builds none: every deploy failed until the merge.
    it("no longer runs in Dev an application deleted on its branch, while the default one has it", async () => {
      const id = await started([{ slug: "shop", name: "Boutique", type: "api" }]);
      await push(executor, id, { "apps/deliveries/package.json": AN_API });
      await push(executor, id, { "apps/deliveries/package.json": AN_API }, "dev");
      const { applications } = await read(id);
      const deploy = async () => {
        const { body } = await api().get("/projects").expect(200);
        const dev = body.projects
          .find((project: { id: string }) => project.id === id)
          .environments.find((environment: { slug: string }) => environment.slug === "dev");
        const path = `/projects/${id}/environments/${dev.id}/dev`;
        await api().post(`${path}/deploy`).expect(202);
        const { body: state } = await api().get(path).expect(200);
        const deployed = await db
          .select({ id: deploymentsTable.applicationId })
          .from(deploymentsTable)
          .where(eq(deploymentsTable.environmentId, dev.id));
        return {
          asked: executor.devs.get(id)!.apps.map((app) => app.id),
          shown: state.applications.map((app: { slug: string }) => app.slug),
          deployed: deployed.map((row) => row.id).toSorted(),
        };
      };
      const both = applications.map((application) => application.id).toSorted();
      const there = { asked: ["shop", "deliveries"], shown: ["shop", "deliveries"] };
      expect(await deploy()).toEqual({ ...there, deployed: both });

      await push(executor, id, { "apps/deliveries/package.json": null }, "dev");
      expect(await deploy()).toEqual({
        asked: ["shop"],
        shown: ["shop"],
        deployed: [applications[0]!.id],
      });
      // Of the project still: the default branch has it, and Production may run it.
      expect(await read(id)).toMatchObject({ changed: false, applications });

      await push(executor, id, { "apps/deliveries/package.json": AN_API }, "dev");
      expect(await deploy()).toEqual({ ...there, deployed: both });
    });

    it("says what a folder is as the branch of Dev has it, or the one that reads it", async () => {
      const id = await started([{ slug: "shop", name: "Boutique", type: "api" }]);
      await push(executor, id, {
        "apps/panel/package.json": AN_API,
        "apps/broken/package.json": "{",
        "apps/tools/package.json": AN_API,
      });
      await push(
        executor,
        id,
        {
          "apps/panel/package.json": A_SITE,
          "apps/broken/package.json": "{",
          "apps/tools/package.json": "{",
        },
        "dev",
      );

      const { applications, unrecognised } = await read(id);

      expect(applications.map(({ slug, type }) => [slug, type])).toEqual(
        expect.arrayContaining([
          ["shop", "api"],
          ["panel", "web"],
          ["tools", "api"],
        ]),
      );
      expect(unrecognised).toEqual([{ folder: "broken", reason: "not_json" }]);
    });

    it("keeps the applications as last read without a repository, or with no executor answering", async () => {
      const bare = await newProject();
      const id = await started();
      await read(id);
      await push(executor, id, { "apps/shipping/package.json": AN_API });
      executor.down = true;

      const none = await read(bare);
      const down = await read(id);

      expect(none).toMatchObject({ branch: null, problem: "no_repository", changed: false });
      expect(none.applications.map((application) => application.slug)).toEqual(["shop"]);
      expect(down).toMatchObject({ branch: null, problem: "executor_unavailable", changed: false });
      expect(down.applications.map((application) => application.slug)).toEqual(["shop"]);
      executor.down = false;
      await api().get(`/projects/${randomUUID()}/applications`).expect(404);
    });

    it("never makes a thirteenth application, nor two rows of one folder read twice at once", async () => {
      const twelve = [
        { slug: "shop", name: "Boutique", type: "api" },
        ...Array.from({ length: 11 }, (_, index) => ({
          slug: `app${index}`,
          name: `App ${index}`,
          type: "api",
        })),
      ];
      const full = await started(twelve);
      await push(executor, full, { "apps/extra/package.json": AN_API });
      const id = await started();
      await push(executor, id, { "apps/shipping/package.json": AN_API });

      const refused = await read(full);
      const both = await Promise.all([read(id), read(id)]);

      expect(refused.applications).toHaveLength(12);
      expect(refused.unrecognised).toEqual([
        {
          folder: "extra",
          reason: "full",
        },
      ]);
      for (const answer of both) {
        expect(answer.applications.map((application) => application.slug)).toEqual([
          "shop",
          "shipping",
        ]);
      }
      expect(both.filter((answer) => answer.changed)).toHaveLength(1);
    });
    /** The drafts of a branch, with the text of each. */
    async function draftsOf(id: string, branch: string) {
      const { body } = await api()
        .get(`/projects/${id}/repository/drafts`)
        .query({ branch })
        .expect(200);
      return Promise.all(
        (body.drafts as { path: string }[]).map(
          async ({ path }) =>
            (
              await api()
                .get(`/projects/${id}/repository/drafts/file`)
                .query({ branch, path })
                .expect(200)
            ).body as { path: string; content: string; baseSha: string | null },
        ),
      );
    }

    const billing = { name: "Facturation", slug: "billing", type: "api", port: 3001 };

    it("makes a new application as drafts of a branch, « À venir » until the default branch has its folder", async () => {
      const id = await started([{ slug: "shop", name: "Boutique", type: "api" }]);
      await push(executor, id, { "apps/site/package.json": A_SITE });
      await read(id);
      await api()
        .post(`/projects/${id}/repository/branches`)
        .send({ name: "feature/billing", from: "main" })
        .expect(201);

      const { body } = await api()
        .post(`/projects/${id}/applications`)
        .send({ ...billing, branch: "feature/billing" })
        .expect(201);
      const drafts = await draftsOf(id, "feature/billing");
      const waiting = await read(id);

      expect(body.application).toMatchObject({
        slug: "billing",
        name: "Facturation",
        type: "api",
        group: null,
        upcoming: true,
        missingSince: expect.any(String),
      });
      expect(body.files).toContain("apps/billing/package.json");
      expect(body.files.every((path: string) => path.startsWith("apps/billing/"))).toBe(true);
      expect(drafts.map((draft) => draft.path).toSorted()).toEqual(body.files.toSorted());
      expect(drafts.every((draft) => draft.baseSha === null)).toBe(true);
      const text = (path: string) => drafts.find((draft) => draft.path === path)!.content;
      expect(text("apps/billing/.env.example")).toMatch(/^PORT=3001$/m);
      // Its tests after those of the applications of the branch, the site's too.
      expect(text("apps/billing/turbo.jsonc")).toContain('"shop#test"');
      expect(text("apps/billing/turbo.jsonc")).toContain('"site#test"');
      // No folder on the default branch yet: it waits, and no other read takes it as missing.
      expect(waiting.applications.find((application) => application.slug === "billing")).toEqual(
        body.application,
      );
      expect(await draftsOf(id, "main")).toEqual([]);

      // Its branch merged: its folder read, it keeps its name.
      await push(executor, id, { "apps/billing/package.json": AN_API });
      const there = await read(id);
      expect(there.applications.find((application) => application.slug === "billing")).toEqual({
        ...body.application,
        upcoming: false,
        missingSince: null,
      });
    });

    it("makes a FastAPI application from its model when asked, a guest that waits for no test", async () => {
      const id = await started([{ slug: "shop", name: "Boutique", type: "api" }]);
      await read(id);

      const { body } = await api()
        .post(`/projects/${id}/applications`)
        .send({ ...billing, kind: "fastapi", branch: "main" })
        .expect(201);
      const drafts = await draftsOf(id, "main");
      const text = (path: string) => drafts.find((draft) => draft.path === path)?.content;

      expect(body.application).toMatchObject({ slug: "billing", type: "api", upcoming: true });
      expect(body.files).toEqual(
        expect.arrayContaining(["apps/billing/pyproject.toml", "apps/billing/src/app/main.py"]),
      );
      expect(body.files.every((path: string) => path.startsWith("apps/billing/"))).toBe(true);
      expect(drafts.map((draft) => draft.path).toSorted()).toEqual(body.files.toSorted());
      expect(JSON.parse(text("apps/billing/package.json")!)).toMatchObject({
        name: "billing",
        nocode: { kind: "fastapi" },
      });
      expect(text("apps/billing/.env.example")).toMatch(/^PORT=3001$/m);
      expect(body.files).not.toContain("apps/billing/turbo.jsonc");

      // Its folder on the branch: read as an API, as the platform reads any.
      await push(executor, id, { "apps/billing/package.json": text("apps/billing/package.json")! });
      const there = await read(id);
      expect(
        there.applications.find((application) => application.slug === "billing"),
      ).toMatchObject({ type: "api", upcoming: false, missingSince: null });
    });

    it("says the kind of each application its code says, stored nowhere (ADR 0032)", async () => {
      const id = await started([{ slug: "shop", name: "Boutique", type: "api" }]);
      await push(executor, id, {
        "apps/site/package.json": A_SITE,
        "apps/billing/package.json": JSON.stringify({
          name: "billing",
          nocode: { kind: "fastapi" },
        }),
      });

      const found = await read(id);
      const idOf = (slug: string) =>
        found.applications.find((application) => application.slug === slug)!.id;

      expect(found.kinds).toEqual({
        [idOf("shop")]: "nestjs",
        [idOf("site")]: "vite",
        [idOf("billing")]: "fastapi",
      });
    });

    it("refuses a kind it has no model of", async () => {
      const id = await started([{ slug: "shop", name: "Boutique", type: "api" }]);
      await read(id);
      await api()
        .post(`/projects/${id}/applications`)
        .send({ ...billing, kind: "django", branch: "main" })
        .expect(400);
      expect(await draftsOf(id, "main")).toEqual([]);
    });

    it("refuses a taken name or folder, a folder or a draft the branch has, a protected branch, and makes nothing then", async () => {
      const id = await started([{ slug: "shop", name: "Boutique", type: "api" }]);
      await read(id);
      await api()
        .post(`/projects/${id}/applications`)
        .send({ ...billing, branch: "main" })
        .expect(201);
      // dev, which Dev made from main at its first deploy.
      const head = executor.workspaces.get(id)!.branches.get("dev")!;
      await api()
        .put(`/projects/${id}/repository/drafts`)
        .send({
          branch: "dev",
          path: "apps/notes/README.md",
          content: "x\n",
          base: head,
          baseSha: null,
        })
        .expect(200);
      await api()
        .post(`/projects/${id}/repository/branches`)
        .send({ name: "release", from: "main" })
        .expect(201);
      // What it does of each application: deploys none.
      const deployments = (await read(id)).applications.map((application) => ({
        application: application.id,
        deployed: false,
      }));
      await saveFixed(api, id, {
        name: "Production",
        branch: "release",
        protected: true,
        deployments,
      });
      const before = await read(id);
      const create = (body: object) =>
        api()
          .post(`/projects/${id}/applications`)
          .send({ ...billing, branch: "dev", ...body });

      const name = await create({ slug: "invoices", name: "Boutique" }).expect(409);
      const slug = await create({ name: "Factures" }).expect(409);
      const folder = await create({ slug: "shop", name: "Factures" }).expect(409);
      const draft = await create({ slug: "notes", name: "Notes" }).expect(409);
      const locked = await create({ slug: "notes", name: "Notes", branch: "release" }).expect(409);
      await create({ slug: "notes", name: "Notes", branch: "nowhere" }).expect(404);
      await create({ slug: "Notes", name: "Notes" }).expect(400);
      await create({ slug: "notes", name: "Notes", port: 80 }).expect(400);
      await create({ slug: "notes", name: "Notes", type: "web" }).expect(400);

      expect(name.body.message).toBe("The project has an application named Boutique");
      expect(slug.body.message).toBe("The project has an application whose identifier is billing");
      expect(folder.body).toMatchObject({
        problem: "file_exists",
        message: "apps/shop is on dev already",
      });
      expect(draft.body).toMatchObject({ problem: "file_exists" });
      expect(locked.body).toMatchObject({ problem: "branch_protected" });
      expect(await read(id)).toEqual(before);
      expect((await draftsOf(id, "dev")).map((draft) => draft.path)).toEqual([
        "apps/notes/README.md",
      ]);
      expect(await draftsOf(id, "release")).toEqual([]);
    });

    it("makes no application without a repository, nor a thirteenth", async () => {
      const bare = await newProject();
      const full = await started([
        { slug: "shop", name: "Boutique", type: "api" },
        ...Array.from({ length: 11 }, (_, index) => ({
          slug: `app${index}`,
          name: `App ${index}`,
          type: "api",
        })),
      ]);

      await api()
        .post(`/projects/${bare}/applications`)
        .send({ ...billing, branch: "main" })
        .expect(404);
      const refused = await api()
        .post(`/projects/${full}/applications`)
        .send({ ...billing, branch: "main" })
        .expect(409);

      expect(refused.body.message).toBe("The project has 12 applications already");
      expect((await read(full)).applications).toHaveLength(12);
      expect(await draftsOf(full, "main")).toEqual([]);
    });

    it("deletes an application still to come", async () => {
      const id = await started([{ slug: "shop", name: "Boutique", type: "api" }]);
      const { body } = await api()
        .post(`/projects/${id}/applications`)
        .send({ ...billing, branch: "main" })
        .expect(201);

      await api().delete(`/projects/${id}/applications/${body.application.id}`).expect(204);

      expect((await read(id)).applications.map((application) => application.slug)).toEqual([
        "shop",
      ]);
    });
  });

  describe("the settings of the formatter", () => {
    const path = "apps/api/src/orders/workflows/ship.workflow.ts";
    const unsorted = 'import { b } from "x";\nimport { a } from "a";\n';

    /** Commits the `.oxfmtrc.json` of main; null deletes it. */
    async function settings(id: string, content: string | null) {
      await executor.commit(id, {
        branch: "main",
        parent: executor.workspaces.get(id)!.branches.get("main")!,
        message: "chore: settings",
        author: PLATFORM_AUTHOR,
        changes: [{ path: ".oxfmtrc.json", content }],
      });
    }

    async function formatted(id: string, content: string) {
      const { body } = await api()
        .post(`/projects/${id}/repository/format`)
        .send({ branch: "main", path, content })
        .expect(200);
      return body.content as string;
    }

    it("formats with the formatter's own settings when the branch's are missing or do not read", async () => {
      const id = await newProject();
      await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);

      // No settings: the imports keep their order, which only the starter's settings sort.
      await settings(id, null);
      expect(await formatted(id, unsorted)).toBe(unsorted);
      // Settings that are not JSON.
      await settings(id, "{");
      expect(await formatted(id, `${unsorted}const  y = 1\n`)).toBe(`${unsorted}const y = 1;\n`);
      // Settings the formatter refuses: the code is not to blame.
      await settings(id, JSON.stringify({ printWidth: "120", sortImports: true }));
      expect(await formatted(id, unsorted)).toBe(unsorted);
    });

    // A branch's settings once made the API run the JS file that sortTailwindcss.config names.
    it("never reads or runs a file the branch's settings name", async () => {
      const folder = mkdtempSync(join(tmpdir(), "format-settings-"));
      onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
      const marker = join(folder, "ran").replaceAll("\\", "/");
      const config = join(folder, "tailwind.config.js").replaceAll("\\", "/");
      writeFileSync(
        config,
        `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");\nmodule.exports = {};\n`,
      );
      const id = await newProject();
      await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
      await settings(
        id,
        JSON.stringify({ semi: false, sortTailwindcss: { config, functions: ["cn"] } }),
      );

      // The settings that say how to write still apply.
      expect(await formatted(id, 'const a = cn("p-2 m-1");\n')).toBe('const a = cn("p-2 m-1")\n');
      expect(existsSync(marker)).toBe(false);
    });

    // oxfmt overflowed its native stack on these, which stopped the whole API; the last one got
    // past a guard that measured the nesting with another parser. Where the stack is large enough
    // (Linux gives a process more than Windows), oxfmt formats them instead: either way, the API
    // keeps answering. Where it overflows, a Linux that hands the memory of a stopped process to a
    // program (as Ubuntu and WSL do) takes about 4 s to tell that it stopped, each time.
    it("refuses code too nested to format, and keeps answering", { timeout: 30_000 }, async () => {
      const id = await newProject();
      await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);

      for (const content of [
        `const a = ${"[".repeat(2000)}${"]".repeat(2000)};\n`,
        `const a = css\`${"a{".repeat(1000)}${"}".repeat(1000)}\`;\n`,
        `a=${"async<T,>()=>".repeat(3200)}1`,
      ]) {
        const { status, body } = await api()
          .post(`/projects/${id}/repository/format`)
          .send({ branch: "main", path, content });
        if (process.platform === "win32") expect(status).toBe(400);
        else expect([200, 400]).toContain(status);
        if (status === 400) {
          expect(body).toMatchObject({
            problem: "too_nested",
            message: "Code nested too deep to be formatted",
          });
        }
        await api().get(`/projects/${id}/repository`).expect(200);
        expect(await formatted(id, "const  y = 1\n")).toBe("const y = 1;\n");
      }
      // Nested code a person writes is formatted.
      const nested = `const a = ${"[".repeat(50)}${"]".repeat(50)};\n`;
      expect(await formatted(id, nested)).toMatch(/^const a = \[/);
    });

    it("refuses the file the formatter stopped on, one file at a time, and formats the next", async () => {
      const folder = mkdtempSync(join(tmpdir(), "format-worker-"));
      onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
      // Stops on the file that says so, as oxfmt stops on code nested too deep, whatever the stack.
      const worker = join(folder, "stopping.mjs");
      writeFileSync(
        worker,
        [
          "process.send({ ready: true });",
          'process.on("message", ({ content }) => {',
          '  if (content.includes("stop")) process.exit(134);',
          '  process.send({ code: content.replace(/ {2,}/g, " "), errors: [] });',
          "});",
          "",
        ].join("\n"),
      );
      const other = new Formatter({ worker, timeout: 5000 });
      onTestFinished(() => other.onApplicationShutdown());
      const spy = vi
        .spyOn(app.get(Formatter), "format")
        .mockImplementation((...args) => other.format(...args));
      onTestFinished(() => spy.mockRestore());
      const id = await newProject();
      await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);

      const answers = await Promise.all(
        ["const  a = 1\n", "const stop = 1\n", "const  b = 2\n"].map((content) =>
          api().post(`/projects/${id}/repository/format`).send({ branch: "main", path, content }),
        ),
      );
      expect(answers.map(({ status }) => status)).toEqual([200, 400, 200]);
      expect(answers[1]!.body).toMatchObject({
        problem: "too_nested",
        message: "Code nested too deep to be formatted",
      });
      expect(answers[2]!.body).toEqual({ content: "const b = 2\n" });
    });

    it("starts the formatter with nothing of the API's environment, nor its options of Node", async () => {
      const folder = mkdtempSync(join(tmpdir(), "format-worker-"));
      onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
      // Answers with what it was started with, instead of a formatted file.
      const worker = join(folder, "telling.mjs");
      writeFileSync(
        worker,
        [
          "process.send({ ready: true });",
          'process.on("message", () => {',
          "  const told = { env: Object.keys(process.env), execArgv: process.execArgv };",
          "  process.send({ code: JSON.stringify(told), errors: [] });",
          "});",
          "",
        ].join("\n"),
      );
      vi.stubEnv("FORMATTER_TEST_SECRET", "kept by the API");
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });
      const other = new Formatter({ worker, timeout: 5000 });
      onTestFinished(() => other.onApplicationShutdown());

      const { code } = await other.format(path, "const a = 1\n", {});
      const told = JSON.parse(code) as { env: string[]; execArgv: string[] };
      // The secrets of the API are in its environment: none of it goes to the worker.
      expect(process.env.DATABASE_URL).toBeDefined();
      for (const name of ["FORMATTER_TEST_SECRET", "DATABASE_URL", "NODE_OPTIONS"]) {
        expect(told.env).not.toContain(name);
      }
      // Never the API's own flags: an --inspect would take its port.
      expect(told.execArgv).toEqual([]);
    });

    // The API once turned it off whatever the branch said, so that a file it formatted failed
    // the project's `pnpm format`.
    it("formats the code inside a template as the branch's settings say", async () => {
      const id = await newProject();
      await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
      const css = "const a = css`a{color:red}`;\n";

      expect(await formatted(id, css)).toBe("const a = css`\n  a {\n    color: red;\n  }\n`;\n");
      await settings(id, JSON.stringify({ embeddedLanguageFormatting: "off" }));
      expect(await formatted(id, css)).toBe(css);
    });

    it("answers 503 when the formatter does not start or answer in time, then formats", async () => {
      const folder = mkdtempSync(join(tmpdir(), "format-worker-"));
      onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
      const formatter = app.get(Formatter);
      const id = await newProject();
      await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);

      for (const [name, script] of [
        // Takes every file and never answers.
        ["hanging.mjs", 'process.send({ ready: true });\nprocess.on("message", () => {});\n'],
        // Stops before it is ready: no file is to blame.
        ["broken.mjs", "process.exit(1);\n"],
        // Never gets ready.
        ["stuck.mjs", "setInterval(() => {}, 1000);\n"],
      ] as const) {
        const worker = join(folder, name);
        writeFileSync(worker, script);
        const other = new Formatter({ worker, timeout: 300 });
        onTestFinished(() => other.onApplicationShutdown());
        const spy = vi
          .spyOn(formatter, "format")
          .mockImplementation((...args) => other.format(...args));
        onTestFinished(() => spy.mockRestore());

        const { body } = await api()
          .post(`/projects/${id}/repository/format`)
          .send({ branch: "main", path, content: unsorted })
          .expect(503);
        expect(body.problem).toBe("formatter_unavailable");
        spy.mockRestore();
        expect(await formatted(id, "const  y = 1\n")).toBe("const y = 1;\n");
      }
    });

    it("answers 503 while the executor, which holds the settings, does not answer", async () => {
      const id = await newProject();
      await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
      executor.down = true;

      const { body } = await api()
        .post(`/projects/${id}/repository/format`)
        .send({ branch: "main", path, content: unsorted })
        .expect(503);
      expect(body.problem).toBe("executor_unavailable");
    });
  });

  it("refuses an address that is not https or holds credentials, and invalid branches", async () => {
    const id = await newProject();
    for (const remote of [
      { url: "http://git.example.com/a.git" },
      { url: "https://me:secret@git.example.com/a.git" },
      { url: "git@git.example.com:a.git" },
    ]) {
      await api().put(`/projects/${id}/repository`).send({ start: "empty", remote }).expect(400);
    }
    await api().put(`/projects/${id}/repository`).send({ start: "remote" }).expect(400);
    for (const defaultBranch of ["-x", "a..b", "a b", ".hidden", "main.lock"]) {
      await api()
        .put(`/projects/${id}/repository`)
        .send({ start: "empty", defaultBranch })
        .expect(400);
    }
    expect(executor.calls).toEqual([]);
  });

  it("still shows what it keeps while the executor does not answer", async () => {
    emptyRemote(TOKEN);
    const id = await newProject();
    await api()
      .put(`/projects/${id}/repository`)
      .send({ start: "empty", remote: { url: REMOTE, token: TOKEN } })
      .expect(201);
    executor.down = true;
    const { body } = await api().get(`/projects/${id}/repository`).expect(200);
    expect(body).toMatchObject({ remote: { url: REMOTE }, workspace: null });
    const fetch = await api().post(`/projects/${id}/repository/fetch`).expect(503);
    expect(fetch.body.problem).toBe("executor_unavailable");
  });

  it("deletes the workspace with the project, and keeps the project while the executor is down", async () => {
    const id = await newProject();
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    executor.down = true;
    await api().delete(`/projects/${id}`).expect(503);
    await api().get(`/projects/${id}/repository`).expect(200);
    executor.down = false;
    await api().delete(`/projects/${id}`).expect(204);
    expect(executor.workspaces.has(id)).toBe(false);
    // A project without a repository never asks the executor.
    const other = await newProject();
    executor.calls.length = 0;
    await api().delete(`/projects/${other}`).expect(204);
    expect(executor.calls).toEqual([]);
  });
});

describe("the drafts of a project", () => {
  const executor = new FakeExecutor();
  let app: INestApplication;
  let db: Db;
  const api = () => request(app.getHttpServer());
  const author = { name: "Ada", email: "ada@example.com" };

  /** A project with its starter monorepo on main, and the head of main. */
  async function started() {
    const { body } = await api()
      .post("/projects")
      .send({ name: "Brouillons", applications: [] })
      .expect(201);
    const id = body.id as string;
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    await openMain(api, id);
    const head = executor.workspaces.get(id)!.branches.get("main")!;
    return { id, head };
  }

  /** The file as the editor reads it: its text and blob, at the head. */
  async function read(id: string, path: string) {
    const { body } = await api()
      .get(`/projects/${id}/repository/file`)
      .query({ branch: "main", path })
      .expect(200);
    return body as { content: string; sha: string; commit: string };
  }

  function save(id: string, draft: object) {
    return api()
      .put(`/projects/${id}/repository/drafts`)
      .send({ branch: "main", ...draft });
  }

  beforeAll(async () => {
    app = await startApp({
      env: { ENVIRONMENT_KEYS_SECRET: SECRET },
      override: (builder) => builder.overrideProvider(ExecutorClient).useValue(executor),
    });
    db = app.get<Db>(DB);
  });

  beforeEach(async () => {
    executor.reset();
    await db.delete(projectsTable);
  });

  afterAll(async () => {
    // No repository left behind: the e2e, which run without an executor, delete what is there.
    await db.delete(projectsTable);
    await app.close();
  });

  it("saves drafts as they are typed, and lists them by kind", async () => {
    const { id, head } = await started();
    const file = await read(id, "README.md");
    await save(id, {
      path: "README.md",
      content: "# Changé\n",
      base: head,
      baseSha: file.sha,
    }).expect(200);
    const last = await save(id, {
      path: "README.md",
      content: "# Changé deux fois\n",
      base: head,
      baseSha: file.sha,
    }).expect(200);
    expect(last.body).toMatchObject({ content: "# Changé deux fois\n", base: head });
    await save(id, { path: "docs/new.md", content: "Nouveau\n", base: head, baseSha: null }).expect(
      200,
    );
    const turbo = await read(id, "turbo.json");
    await save(id, { path: "turbo.json", content: null, base: head, baseSha: turbo.sha }).expect(
      200,
    );

    const { body } = await api()
      .get(`/projects/${id}/repository/drafts`)
      .query({ branch: "main" })
      .expect(200);
    expect(body.head).toBe(head);
    expect(
      body.drafts.map((draft: { path: string; kind: string; stale: boolean }) => [
        draft.path,
        draft.kind,
        draft.stale,
      ]),
    ).toEqual([
      ["README.md", "modified", false],
      ["docs/new.md", "added", false],
      ["turbo.json", "deleted", false],
    ]);
    const draft = await api()
      .get(`/projects/${id}/repository/drafts/file`)
      .query({ branch: "main", path: "README.md" })
      .expect(200);
    expect(draft.body.content).toBe("# Changé deux fois\n");

    await api()
      .delete(`/projects/${id}/repository/drafts`)
      .query({ branch: "main", path: "README.md" })
      .expect(204);
    await api()
      .get(`/projects/${id}/repository/drafts/file`)
      .query({ branch: "main", path: "README.md" })
      .expect(404);
  });

  it("says which tab typed the last save of a draft, and none once something else wrote it (ADR 0019)", async () => {
    const { id, head } = await started();
    const file = await read(id, "README.md");
    const typed = (content: string, savedBy?: string) =>
      save(id, { path: "README.md", content, base: head, baseSha: file.sha, savedBy });
    const summary = async () => {
      const { body } = await api()
        .get(`/projects/${id}/repository/drafts`)
        .query({ branch: "main" })
        .expect(200);
      return body.drafts[0];
    };

    expect((await typed("# Un\n", "tab-a").expect(200)).body.savedBy).toBe("tab-a");
    expect(await summary()).toMatchObject({ path: "README.md", savedBy: "tab-a" });
    // Another tab typed in it since: the last save is its.
    await typed("# Deux\n", "tab-b").expect(200);
    expect(await summary()).toMatchObject({ savedBy: "tab-b" });
    const { body: opened } = await api()
      .get(`/projects/${id}/repository/drafts/file`)
      .query({ branch: "main", path: "README.md" })
      .expect(200);
    expect(opened.savedBy).toBe("tab-b");
    // A save that names no tab, as before the soft lock.
    await typed("# Trois\n").expect(200);
    expect(await summary()).toMatchObject({ savedBy: null });

    await typed("# Quatre\n", "tab-a").expect(200);
    // A merge is no one typing.
    await api()
      .post(`/projects/${id}/repository/drafts/merge`)
      .send({ branch: "main", path: "README.md" })
      .expect(200);
    expect(await summary()).toMatchObject({ savedBy: null });

    await typed("# Cinq\n", "x".repeat(65)).expect(400);
    await typed("# Cinq\n", "").expect(400);
  });

  // Two tabs on one file: the second wrote over the first, which never knew (test of 2026-12-13).
  it("refuses a text typed over a draft saved since, and makes again a draft gone since", async () => {
    const { id, head } = await started();
    const file = await read(id, "README.md");
    const typed = (content: string, previous: string | null) =>
      save(id, { path: "README.md", content, base: head, baseSha: file.sha, previous });
    const draftNow = async () => {
      const { body } = await api()
        .get(`/projects/${id}/repository/drafts/file`)
        .query({ branch: "main", path: "README.md" })
        .expect(200);
      return body as { content: string; updatedAt: string };
    };

    // The first tab types over the file, then over its own draft.
    const first = await typed("# Un\n", null).expect(200);
    const again = await typed("# Un, deux\n", first.body.updatedAt).expect(200);

    // The second tab read the file before: it typed over no draft, then over the first one.
    const overNone = await typed("# Autre\n", null).expect(409);
    expect(overNone.body).toMatchObject({ problem: "draft_changed" });
    const overOld = await typed("# Autre\n", first.body.updatedAt).expect(409);
    expect(overOld.body).toMatchObject({ problem: "draft_changed" });
    expect(await draftNow()).toMatchObject({ content: "# Un, deux\n" });

    // Said without `previous`, the last save wins, as « Garder ce texte » asks.
    await typed("# Autre\n", again.body.updatedAt).expect(200);
    await save(id, {
      path: "README.md",
      content: "# Gagne\n",
      base: head,
      baseSha: file.sha,
    }).expect(200);
    expect(await draftNow()).toMatchObject({ content: "# Gagne\n" });

    // Committed or given up elsewhere: the text typed over it makes the draft again.
    const gone = (await draftNow()).updatedAt;
    await api()
      .delete(`/projects/${id}/repository/drafts`)
      .query({ branch: "main", path: "README.md" })
      .expect(204);
    await typed("# Repris\n", gone).expect(200);
    expect(await draftNow()).toMatchObject({ content: "# Repris\n" });
    await api()
      .put(`/projects/${id}/repository/drafts`)
      .send({
        branch: "main",
        path: "README.md",
        content: "x",
        base: head,
        baseSha: null,
        previous: "hier",
      })
      .expect(400);
  });

  // Express parses 100 KB of JSON by default: a longer draft got a 413 before its schema read it.
  it("saves a draft as long as its schema allows, and refuses a longer one with its message", async () => {
    const { id, head } = await started();
    const long = 'console.log("Une ligne du brouillon");\n'.repeat(4000);
    expect(long.length).toBeGreaterThan(150_000);
    await save(id, { path: "src/long.ts", content: long, base: head, baseSha: null }).expect(200);
    const { body } = await api()
      .get(`/projects/${id}/repository/drafts/file`)
      .query({ branch: "main", path: "src/long.ts" })
      .expect(200);
    expect(body.content).toBe(long);

    // The characters JSON writes longest, six bytes each: the schema still judges the length.
    const longest = "\u0001".repeat(MAX_DRAFT_LENGTH);
    await save(id, { path: "src/longest.ts", content: longest, base: head, baseSha: null }).expect(
      200,
    );
    const over = await save(id, {
      path: "src/over.ts",
      content: `${longest}\u0001`,
      base: head,
      baseSha: null,
    }).expect(400);
    expect(over.body.message).toEqual(["content: 2 MB at most"]);
  });

  it("commits the drafts checked, with the author given, and keeps the others", async () => {
    const { id, head } = await started();
    const readme = await read(id, "README.md");
    await save(id, {
      path: "README.md",
      content: "# Commité\n",
      base: head,
      baseSha: readme.sha,
    }).expect(200);
    await save(id, {
      path: "docs/later.md",
      content: "Plus tard\n",
      base: head,
      baseSha: null,
    }).expect(200);
    const turbo = await read(id, "turbo.json");
    await save(id, { path: "turbo.json", content: null, base: head, baseSha: turbo.sha }).expect(
      200,
    );

    const { body } = await api()
      .post(`/projects/${id}/repository/commits`)
      .send({
        branch: "main",
        message: "docs: le README",
        author,
        paths: ["README.md", "turbo.json"],
      })
      .expect(201);
    expect(body).toMatchObject({
      parent: head,
      pushed: false,
      committed: ["README.md", "turbo.json"],
    });
    const commit = executor.commits.at(-1)!;
    expect(commit).toMatchObject({
      branch: "main",
      parent: head,
      message: "docs: le README",
      author,
    });
    expect(commit.changes).toEqual(
      expect.arrayContaining([
        { path: "README.md", content: "# Commité\n" },
        { path: "turbo.json", content: null },
      ]),
    );
    expect((await read(id, "README.md")).content).toBe("# Commité\n");
    const left = await api()
      .get(`/projects/${id}/repository/drafts`)
      .query({ branch: "main" })
      .expect(200);
    expect(left.body.drafts.map((draft: { path: string }) => draft.path)).toEqual([
      "docs/later.md",
    ]);
  });

  // « Nouveau dossier » holds a folder with an empty `.gitkeep`, which went into the commit with
  // the files added to that folder since (test of 2026-12-13, J41).
  it("leaves out the empty .gitkeep of a folder the commit adds a file to, and gives up its draft (J41)", async () => {
    const { id, head } = await started();
    const paths = [
      "billing/.gitkeep",
      "billing/pdf/.gitkeep",
      "billing/pdf/invoice.ts",
      "empty/.gitkeep",
      "kept/.gitkeep",
      "kept/notes.md",
    ];
    const contents: Record<string, string> = {
      "billing/pdf/invoice.ts": "export {};\n",
      // Written by hand, with a text: the project's own.
      "kept/.gitkeep": "# Ce dossier reste.\n",
      "kept/notes.md": "Notes\n",
    };
    for (const path of paths) {
      await save(id, { path, content: contents[path] ?? "", base: head, baseSha: null }).expect(
        200,
      );
    }

    const { body } = await api()
      .post(`/projects/${id}/repository/commits`)
      .send({ branch: "main", message: "feat: la facturation", author, paths })
      .expect(201);
    const committed = [
      "billing/pdf/invoice.ts",
      "empty/.gitkeep",
      "kept/.gitkeep",
      "kept/notes.md",
    ];
    expect(body.committed).toEqual(committed);
    expect(
      executor.commits
        .at(-1)!
        .changes.map((change) => change.path)
        .toSorted(),
    ).toEqual(committed);
    const left = await api()
      .get(`/projects/${id}/repository/drafts`)
      .query({ branch: "main" })
      .expect(200);
    expect(left.body.drafts).toEqual([]);
  });

  it("refuses a draft the branch went past, merges it, and commits once its conflicts are settled", async () => {
    const { id, head } = await started();
    const readme = await read(id, "README.md");
    await save(id, {
      path: "README.md",
      content: "# Mon brouillon\n",
      base: head,
      baseSha: readme.sha,
    }).expect(200);
    // Someone else commits the same file on the branch.
    await executor.commit(id, {
      branch: "main",
      parent: head,
      message: "Elsewhere",
      author,
      changes: [{ path: "README.md", content: "# Leur version\n" }],
    });

    const listed = await api()
      .get(`/projects/${id}/repository/drafts`)
      .query({ branch: "main" })
      .expect(200);
    expect(listed.body.drafts[0]).toMatchObject({ path: "README.md", stale: true });
    const stale = await api()
      .post(`/projects/${id}/repository/commits`)
      .send({ branch: "main", message: "Mine", author, paths: ["README.md"] })
      .expect(409);
    expect(stale.body.problem).toBe("draft_stale");

    const merged = await api()
      .post(`/projects/${id}/repository/drafts/merge`)
      .send({ branch: "main", path: "README.md" })
      .expect(200);
    expect(merged.body).toMatchObject({ conflicts: 1, deleted: false });
    expect(merged.body.draft.content).toContain("<<<<<<< Your draft");
    const conflicted = await api()
      .post(`/projects/${id}/repository/commits`)
      .send({ branch: "main", message: "Mine", author, paths: ["README.md"] })
      .expect(409);
    expect(conflicted.body.problem).toBe("draft_conflicts");

    // Settled by hand, on the base the merge gave.
    await save(id, {
      path: "README.md",
      content: "# Les deux\n",
      base: merged.body.draft.base,
      baseSha: merged.body.draft.baseSha,
    }).expect(200);
    await api()
      .post(`/projects/${id}/repository/commits`)
      .send({ branch: "main", message: "Mine", author, paths: ["README.md"] })
      .expect(201);
    expect((await read(id, "README.md")).content).toBe("# Les deux\n");
  });

  it("creates again a file the branch deleted since the draft", async () => {
    const { id, head } = await started();
    const readme = await read(id, "README.md");
    await save(id, {
      path: "README.md",
      content: "# Gardé\n",
      base: head,
      baseSha: readme.sha,
    }).expect(200);
    await executor.commit(id, {
      branch: "main",
      parent: head,
      message: "Gone",
      author,
      changes: [{ path: "README.md", content: null }],
    });
    const { body } = await api()
      .post(`/projects/${id}/repository/drafts/merge`)
      .send({ branch: "main", path: "README.md" })
      .expect(200);
    expect(body).toMatchObject({ deleted: true, draft: { baseSha: null, content: "# Gardé\n" } });
    const listed = await api()
      .get(`/projects/${id}/repository/drafts`)
      .query({ branch: "main" })
      .expect(200);
    expect(listed.body.drafts[0]).toMatchObject({ kind: "added", stale: false });
  });

  it("refuses what is not a draft of the repository", async () => {
    const { id, head } = await started();
    for (const path of ["../x", "/etc/passwd", "a/.git/config", "-x", "a\\b"]) {
      await save(id, { path, content: "x", base: head, baseSha: null }).expect(400);
    }
    await save(id, { path: "a.ts", content: "x", base: "nope", baseSha: null }).expect(400);
    await api()
      .put(`/projects/${id}/repository/drafts`)
      .send({ branch: "-x", path: "a.ts", content: "x", base: head, baseSha: null })
      .expect(400);
    for (const body of [
      { message: " ", author, paths: ["a.ts"] },
      { message: "m", author: { name: "Ada", email: "pas une adresse" }, paths: ["a.ts"] },
      { message: "m", author, paths: [] },
    ]) {
      await api()
        .post(`/projects/${id}/repository/commits`)
        .send({ branch: "main", ...body })
        .expect(400);
    }
    const missing = await api()
      .post(`/projects/${id}/repository/commits`)
      .send({ branch: "main", message: "m", author, paths: ["nope.ts"] })
      .expect(404);
    expect(missing.body.problem).toBe("not_found");
  });

  it("has none for a project without a repository", async () => {
    const { body } = await api()
      .post("/projects")
      .send({ name: "Sans dépôt", applications: [] })
      .expect(201);
    await api().get(`/projects/${body.id}/repository/drafts`).query({ branch: "main" }).expect(404);
  });

  describe("drafts saved together (V3-nouvel-element)", () => {
    const saveAll = (id: string, drafts: object[]) =>
      api().put(`/projects/${id}/repository/drafts/batch`).send({ branch: "main", drafts });
    const listed = async (id: string) => {
      const { body } = await api()
        .get(`/projects/${id}/repository/drafts`)
        .query({ branch: "main" })
        .expect(200);
      return body.drafts.map((draft: { path: string; kind: string }) => [draft.path, draft.kind]);
    };

    it("saves a new file and the files that list it, all at once", async () => {
      const { id, head } = await started();
      const readme = await read(id, "README.md");
      const { body } = await saveAll(id, [
        { path: "src/notify.workflow.ts", content: "export {};\n", base: head, baseSha: null },
        { path: "README.md", content: "# Listé\n", base: head, baseSha: readme.sha },
      ]).expect(200);
      expect(body.drafts).toMatchObject([
        { path: "src/notify.workflow.ts", content: "export {};\n", base: head, baseSha: null },
        { path: "README.md", content: "# Listé\n", baseSha: readme.sha },
      ]);
      expect(await listed(id)).toEqual([
        ["README.md", "modified"],
        ["src/notify.workflow.ts", "added"],
      ]);
    });

    it("saves none of them when a file it creates is on the branch, or has a draft", async () => {
      const { id, head } = await started();
      const readme = await read(id, "README.md");
      const listing = { path: "README.md", content: "# Listé\n", base: head, baseSha: readme.sha };

      // On the branch: the last save would write over it.
      const there = await saveAll(id, [
        listing,
        { path: "turbo.json", content: "{}\n", base: head, baseSha: null },
      ]).expect(409);
      expect(there.body).toMatchObject({ problem: "file_exists" });
      expect(there.body.message).toContain("turbo.json");
      expect(await listed(id)).toEqual([]);

      // Made as a draft meanwhile: the drafts saved before it in the batch go too.
      await save(id, { path: "src/new.ts", content: "a\n", base: head, baseSha: null }).expect(200);
      const drafted = await saveAll(id, [
        listing,
        { path: "src/new.ts", content: "b\n", base: head, baseSha: null },
      ]).expect(409);
      expect(drafted.body).toMatchObject({ problem: "file_exists" });
      expect(await listed(id)).toEqual([["src/new.ts", "added"]]);
      const kept = await api()
        .get(`/projects/${id}/repository/drafts/file`)
        .query({ branch: "main", path: "src/new.ts" })
        .expect(200);
      expect(kept.body.content).toBe("a\n");
    });

    // « En faire un module » then « Nouveau workflow » before any commit: the module only a draft
    // adds was sent as a file to create, refused as there already (test of 2026-12-13).
    it("writes again a draft that adds its file, said by the draft it was written over", async () => {
      const { id, head } = await started();
      const module = await save(id, {
        path: "apps/api/src/orders/orders.module.ts",
        content: "@Module({})\nexport class OrdersModule {}\n",
        base: head,
        baseSha: null,
      }).expect(200);
      const listing = (previous: string) => ({
        path: "apps/api/src/orders/orders.module.ts",
        content: "@Module({ providers: [Notify] })\nexport class OrdersModule {}\n",
        base: head,
        baseSha: null,
        previous,
      });
      const workflow = {
        path: "apps/api/src/orders/notify.workflow.ts",
        content: "export {};\n",
        base: head,
        baseSha: null,
      };

      const { body } = await saveAll(id, [workflow, listing(module.body.updatedAt)]).expect(200);
      expect(body.drafts).toMatchObject([
        { path: workflow.path, baseSha: null },
        { path: "apps/api/src/orders/orders.module.ts", baseSha: null },
      ]);
      expect(await listed(id)).toEqual([
        ["apps/api/src/orders/notify.workflow.ts", "added"],
        ["apps/api/src/orders/orders.module.ts", "added"],
      ]);

      // Written over a draft saved since: none of them, the new file neither.
      const stale = await saveAll(id, [
        { ...workflow, path: "apps/api/src/orders/ship.workflow.ts" },
        listing(module.body.updatedAt),
      ]).expect(409);
      expect(stale.body).toMatchObject({ problem: "draft_changed" });
      expect(await listed(id)).toEqual([
        ["apps/api/src/orders/notify.workflow.ts", "added"],
        ["apps/api/src/orders/orders.module.ts", "added"],
      ]);
    });

    it("refuses no file, the same file twice, more than three files, or a deletion", async () => {
      const { id, head } = await started();
      const draft = (path: string) => ({ path, content: "x\n", base: head, baseSha: null });
      await saveAll(id, []).expect(400);
      await saveAll(id, [draft("a.ts"), draft("a.ts")]).expect(400);
      await saveAll(id, [draft("a.ts"), draft("b.ts"), draft("c.ts"), draft("d.ts")]).expect(400);
      // Deleting a file is not creating an element.
      await saveAll(id, [{ ...draft("a.ts"), content: null }]).expect(400);
      expect(await listed(id)).toEqual([]);
    });
  });

  describe("files moved as drafts (F-deplacer)", () => {
    const move = (id: string, from: string, to: string) =>
      api().post(`/projects/${id}/repository/drafts/move`).send({ branch: "main", from, to });
    const listed = async (id: string) => {
      const { body } = await api()
        .get(`/projects/${id}/repository/drafts`)
        .query({ branch: "main" })
        .expect(200);
      return body.drafts.map((draft: { path: string; kind: string }) => [draft.path, draft.kind]);
    };
    const draftOf = async (id: string, path: string) => {
      const { body } = await api()
        .get(`/projects/${id}/repository/drafts/file`)
        .query({ branch: "main", path })
        .expect(200);
      return body as { content: string | null; base: string; baseSha: string | null };
    };

    it("moves a file of the branch: its text to the new path, the old one deleted from the head", async () => {
      const { id, head } = await started();
      const readme = await read(id, "README.md");
      const { body } = await move(id, "README.md", "docs/README.md").expect(200);
      expect(body).toMatchObject({
        from: { path: "README.md", content: null, base: head, baseSha: readme.sha },
        to: { path: "docs/README.md", content: readme.content, base: head, baseSha: null },
      });
      expect(await listed(id)).toEqual([
        ["README.md", "deleted"],
        ["docs/README.md", "added"],
      ]);
    });

    it("moves the text of its draft, and a file only a draft adds with its draft", async () => {
      const { id, head } = await started();
      const readme = await read(id, "README.md");
      await save(id, {
        path: "README.md",
        content: "# Changé\n",
        base: head,
        baseSha: readme.sha,
      }).expect(200);
      await move(id, "README.md", "LISEZMOI.md").expect(200);
      expect(await draftOf(id, "LISEZMOI.md")).toMatchObject({ content: "# Changé\n" });

      await save(id, { path: "src/new.ts", content: "a\n", base: head, baseSha: null }).expect(200);
      const { body } = await move(id, "src/new.ts", "src/old.ts").expect(200);
      // Not on the branch: nothing to delete there.
      expect(body.from).toBeNull();
      expect(body.to).toMatchObject({ path: "src/old.ts", content: "a\n", baseSha: null });
      expect(await listed(id)).toEqual([
        ["LISEZMOI.md", "added"],
        ["README.md", "deleted"],
        ["src/old.ts", "added"],
      ]);
    });

    it("is undone by the same move the other way, with the draft the file had", async () => {
      const { id, head } = await started();
      await move(id, "README.md", "docs/README.md").expect(200);
      const { body } = await move(id, "docs/README.md", "README.md").expect(200);
      // The branch's file, as it was: no draft left.
      expect(body).toEqual({ from: null, to: null, rewritten: [] });
      expect(await listed(id)).toEqual([]);

      const readme = await read(id, "README.md");
      await save(id, {
        path: "README.md",
        content: "# Changé\n",
        base: head,
        baseSha: readme.sha,
      }).expect(200);
      await move(id, "README.md", "docs/README.md").expect(200);
      await move(id, "docs/README.md", "README.md").expect(200);
      expect(await listed(id)).toEqual([["README.md", "modified"]]);
      expect(await draftOf(id, "README.md")).toMatchObject({
        content: "# Changé\n",
        base: head,
        baseSha: readme.sha,
      });
    });

    it("moves nothing to a path the branch or a draft has", async () => {
      const { id, head } = await started();
      const onBranch = await move(id, "README.md", "turbo.json").expect(409);
      expect(onBranch.body).toMatchObject({ problem: "file_exists" });
      expect(onBranch.body.message).toContain("turbo.json");

      await save(id, { path: "src/new.ts", content: "a\n", base: head, baseSha: null }).expect(200);
      const drafted = await move(id, "README.md", "src/new.ts").expect(409);
      expect(drafted.body).toMatchObject({ problem: "file_exists" });
      expect(await listed(id)).toEqual([["src/new.ts", "added"]]);
      expect(await draftOf(id, "src/new.ts")).toMatchObject({ content: "a\n" });
    });

    it("moves no file that is not there, or that a draft deletes", async () => {
      const { id, head } = await started();
      const missing = await move(id, "nowhere.ts", "somewhere.ts").expect(404);
      expect(missing.body).toMatchObject({ problem: "not_found" });

      const readme = await read(id, "README.md");
      await save(id, { path: "README.md", content: null, base: head, baseSha: readme.sha }).expect(
        200,
      );
      const deleted = await move(id, "README.md", "docs/README.md").expect(404);
      expect(deleted.body).toMatchObject({ problem: "not_found" });
      expect(await listed(id)).toEqual([["README.md", "deleted"]]);
    });

    it("refuses a move to the same path, or to a path the repository refuses", async () => {
      const { id } = await started();
      await move(id, "README.md", "README.md").expect(400);
      await move(id, "README.md", "../README.md").expect(400);
      await move(id, "README.md", "docs/").expect(400);
      expect(await listed(id)).toEqual([]);
    });

    describe("with the imports it rewrites", () => {
      const SHIP = "apps/api/src/orders/ship.ts";
      const SHIPPED = "apps/api/src/orders/shipping/ship.ts";
      const MODULE = "apps/api/src/orders/orders.module.ts";
      const CHARGE = "apps/api/src/billing/charge.ts";
      const texts = {
        ship: 'import { risk } from "./risk";\n',
        module: 'import { ship } from "./ship";\n',
        charge: 'import { ship } from "#src/orders/ship";\n',
      };

      /** A project whose main has a file and two files that import it, and the head of main. */
      async function withImports() {
        const { id, head } = await started();
        const { commit } = await executor.commit(id, {
          branch: "main",
          parent: head,
          message: "Orders",
          author,
          changes: [
            { path: SHIP, content: texts.ship },
            { path: MODULE, content: texts.module },
            { path: CHARGE, content: texts.charge },
          ],
        });
        return { id, head: commit };
      }

      const moveWith = (id: string, body: object) =>
        api()
          .post(`/projects/${id}/repository/drafts/move`)
          .send({ branch: "main", ...body });

      it("gives the file moved the text it is given, and saves the files it rewrote with it", async () => {
        const { id, head } = await withImports();
        const module = await read(id, MODULE);
        const charge = await read(id, CHARGE);
        // A draft the editor had saved before: the rewrite, made from it, wins.
        await save(id, {
          path: CHARGE,
          content: `${texts.charge}// changé\n`,
          base: head,
          baseSha: charge.sha,
        }).expect(200);

        const { body } = await moveWith(id, {
          from: SHIP,
          to: SHIPPED,
          content: 'import { risk } from "../risk";\n',
          rewrites: [
            {
              path: MODULE,
              content: 'import { ship } from "./shipping/ship";\n',
              base: head,
              baseSha: module.sha,
            },
            {
              path: CHARGE,
              content: 'import { ship } from "#src/orders/shipping/ship";\n// changé\n',
              base: head,
              baseSha: charge.sha,
            },
          ],
        }).expect(200);
        expect(body.to).toMatchObject({
          path: SHIPPED,
          content: 'import { risk } from "../risk";\n',
          baseSha: null,
        });
        // In the order given.
        expect(body.rewritten).toEqual([
          {
            path: MODULE,
            draft: expect.objectContaining({
              content: 'import { ship } from "./shipping/ship";\n',
              base: head,
              baseSha: module.sha,
            }),
          },
          {
            path: CHARGE,
            draft: expect.objectContaining({
              content: 'import { ship } from "#src/orders/shipping/ship";\n// changé\n',
            }),
          },
        ]);
        expect(await listed(id)).toEqual([
          [CHARGE, "modified"],
          [MODULE, "modified"],
          [SHIP, "deleted"],
          [SHIPPED, "added"],
        ]);
        expect(await draftOf(id, MODULE)).toMatchObject({
          content: 'import { ship } from "./shipping/ship";\n',
        });
      });

      it("is undone by the same move the other way, the files it rewrote back to the branch's text", async () => {
        const { id, head } = await withImports();
        const module = await read(id, MODULE);
        await moveWith(id, {
          from: SHIP,
          to: SHIPPED,
          content: 'import { risk } from "../risk";\n',
          rewrites: [
            {
              path: MODULE,
              content: 'import { ship } from "./shipping/ship";\n',
              base: head,
              baseSha: module.sha,
            },
          ],
        }).expect(200);

        const { body } = await moveWith(id, {
          from: SHIPPED,
          to: SHIP,
          content: texts.ship,
          rewrites: [{ path: MODULE, content: texts.module, base: head, baseSha: module.sha }],
        }).expect(200);
        expect(body).toEqual({ from: null, to: null, rewritten: [{ path: MODULE, draft: null }] });
        expect(await listed(id)).toEqual([]);
      });

      it("saves no rewrite when the move is refused: all or nothing", async () => {
        const { id, head } = await withImports();
        const module = await read(id, MODULE);
        const refused = await moveWith(id, {
          from: SHIP,
          to: CHARGE,
          rewrites: [{ path: MODULE, content: "changé\n", base: head, baseSha: module.sha }],
        }).expect(409);
        expect(refused.body).toMatchObject({ problem: "file_exists" });
        expect(await listed(id)).toEqual([]);
      });

      it("refuses the file moved among its rewrites, a file twice, too many, and a text for a binary file", async () => {
        const { id, head } = await withImports();
        const rewrite = (path: string) => ({ path, content: "x\n", base: head, baseSha: null });
        await moveWith(id, { from: SHIP, to: SHIPPED, rewrites: [rewrite(SHIP)] }).expect(400);
        await moveWith(id, { from: SHIP, to: SHIPPED, rewrites: [rewrite(SHIPPED)] }).expect(400);
        await moveWith(id, {
          from: SHIP,
          to: SHIPPED,
          rewrites: [rewrite(MODULE), rewrite(MODULE)],
        }).expect(400);
        const many = Array.from({ length: MAX_REWRITES + 1 }, (_, index) =>
          rewrite(`src/file-${index}.ts`),
        );
        await moveWith(id, { from: SHIP, to: SHIPPED, rewrites: many }).expect(400);
        expect(await listed(id)).toEqual([]);

        await executor.commit(id, {
          branch: "main",
          parent: head,
          message: "Logo",
          author,
          changes: [
            {
              path: "logo.png",
              content: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]).toString("base64"),
              encoding: "base64",
            },
          ],
        });
        const binary = await moveWith(id, {
          from: "logo.png",
          to: "public/logo.png",
          content: "texte\n",
        }).expect(400);
        expect(binary.body).toMatchObject({ problem: "invalid" });
        expect(await listed(id)).toEqual([]);
      });
    });
  });

  describe("files deleted with the files that listed them (F-deplacer)", () => {
    const SHIP = "apps/api/src/orders/functions/ship.function.ts";
    const MODULE = "apps/api/src/orders/orders.module.ts";
    const texts = {
      ship: "export class Ship {}\n",
      module:
        'import { Ship } from "./functions/ship.function";\n\nexport const providers = [Ship];\n',
      without: "export const providers = [];\n",
    };
    const remove = (id: string, body: object) =>
      api()
        .post(`/projects/${id}/repository/drafts/delete`)
        .send({ branch: "main", ...body });
    const listed = async (id: string) => {
      const { body } = await api()
        .get(`/projects/${id}/repository/drafts`)
        .query({ branch: "main" })
        .expect(200);
      return body.drafts.map((draft: { path: string; kind: string }) => [draft.path, draft.kind]);
    };

    /** A project whose main has a function and the module that provides it, and the head. */
    async function withModule() {
      const { id, head } = await started();
      const { commit } = await executor.commit(id, {
        branch: "main",
        parent: head,
        message: "Ship",
        author,
        changes: [
          { path: SHIP, content: texts.ship },
          { path: MODULE, content: texts.module },
        ],
      });
      return { id, head: commit };
    }

    it("deletes a file of the branch, and saves the files that listed it with it", async () => {
      const { id, head } = await withModule();
      const ship = await read(id, SHIP);
      const module = await read(id, MODULE);
      const { body } = await remove(id, {
        path: SHIP,
        rewrites: [{ path: MODULE, content: texts.without, base: head, baseSha: module.sha }],
      }).expect(200);
      expect(body).toEqual({
        file: expect.objectContaining({ path: SHIP, content: null, base: head, baseSha: ship.sha }),
        rewritten: [
          {
            path: MODULE,
            draft: expect.objectContaining({
              content: texts.without,
              base: head,
              baseSha: module.sha,
            }),
          },
        ],
        deleted: [],
      });
      // By path: functions/ comes before orders.module.ts.
      expect(await listed(id)).toEqual([
        [SHIP, "deleted"],
        [MODULE, "modified"],
      ]);
    });

    it("deletes a file with its draft, and gives up a draft only it made", async () => {
      const { id, head } = await withModule();
      const module = await read(id, MODULE);
      // A file a creation added, and the module it listed itself in: both drafts.
      await save(id, {
        path: "apps/api/src/new.ts",
        content: "a\n",
        base: head,
        baseSha: null,
      }).expect(200);
      await save(id, {
        path: MODULE,
        content: `${texts.module}// new\n`,
        base: head,
        baseSha: module.sha,
      }).expect(200);
      const { body } = await remove(id, {
        path: "apps/api/src/new.ts",
        // The module back to the branch's text: its draft goes.
        rewrites: [{ path: MODULE, content: texts.module, base: head, baseSha: module.sha }],
      }).expect(200);
      expect(body).toEqual({
        file: null,
        rewritten: [{ path: MODULE, draft: null }],
        deleted: [],
      });
      expect(await listed(id)).toEqual([]);

      // A file of the branch its draft changed: the deletion takes the draft's place.
      const ship = await read(id, SHIP);
      await save(id, { path: SHIP, content: "changé\n", base: head, baseSha: ship.sha }).expect(
        200,
      );
      const changed = await remove(id, { path: SHIP }).expect(200);
      expect(changed.body).toMatchObject({ file: { content: null, baseSha: ship.sha } });
      expect(await listed(id)).toEqual([[SHIP, "deleted"]]);
    });

    // A workflow created with its controller: deleted, the controller it emptied goes with it, and
    // the module lists neither (first pass of the staging test of 2026-12-13).
    it("deletes with it the files it empties, from the branch or from their drafts", async () => {
      const { id, head } = await withModule();
      const ship = await read(id, SHIP);
      const module = await read(id, MODULE);
      const CONTROLLER = "apps/api/src/orders/orders.controller.ts";
      // Added by a draft, as a creation adds it.
      await save(id, {
        path: CONTROLLER,
        content: "export class OrdersController {}\n",
        base: head,
        baseSha: null,
      }).expect(200);
      const { body } = await remove(id, {
        path: SHIP,
        rewrites: [{ path: MODULE, content: texts.without, base: head, baseSha: module.sha }],
        deletes: [CONTROLLER],
      }).expect(200);
      expect(body).toMatchObject({
        file: { path: SHIP, content: null, baseSha: ship.sha },
        deleted: [{ path: CONTROLLER, draft: null }],
      });
      expect(await listed(id)).toEqual([
        [SHIP, "deleted"],
        [MODULE, "modified"],
      ]);

      // Of the branch: a draft deletes it.
      const second = await withModule();
      const shipped = await read(second.id, MODULE);
      const both = await remove(second.id, {
        path: SHIP,
        deletes: [MODULE],
      }).expect(200);
      expect(both.body.deleted).toEqual([
        {
          path: MODULE,
          draft: expect.objectContaining({ content: null, baseSha: shipped.sha }),
        },
      ]);
      expect(await listed(second.id)).toEqual([
        [SHIP, "deleted"],
        [MODULE, "deleted"],
      ]);
    });

    it("deletes nothing when a file it empties is not there", async () => {
      const { id, head } = await withModule();
      const module = await read(id, MODULE);
      const missing = await remove(id, {
        path: SHIP,
        rewrites: [{ path: MODULE, content: texts.without, base: head, baseSha: module.sha }],
        deletes: ["apps/api/src/orders/orders.controller.ts"],
      }).expect(404);
      expect(missing.body).toMatchObject({ problem: "not_found" });
      expect(await listed(id)).toEqual([]);
    });

    it("deletes no file that is not there, or that a draft deletes, nor saves what listed it", async () => {
      const { id, head } = await withModule();
      const module = await read(id, MODULE);
      const rewrites = [{ path: MODULE, content: texts.without, base: head, baseSha: module.sha }];
      const missing = await remove(id, { path: "nowhere.ts", rewrites }).expect(404);
      expect(missing.body).toMatchObject({ problem: "not_found" });
      expect(await listed(id)).toEqual([]);

      const ship = await read(id, SHIP);
      await save(id, { path: SHIP, content: null, base: head, baseSha: ship.sha }).expect(200);
      const deleted = await remove(id, { path: SHIP, rewrites }).expect(404);
      expect(deleted.body).toMatchObject({ problem: "not_found" });
      expect(await listed(id)).toEqual([[SHIP, "deleted"]]);
    });

    it("refuses the file deleted among its rewrites, a file twice, and too many", async () => {
      const { id, head } = await withModule();
      const rewrite = (path: string) => ({ path, content: "x\n", base: head, baseSha: null });
      await remove(id, { path: SHIP, rewrites: [rewrite(SHIP)] }).expect(400);
      await remove(id, { path: SHIP, rewrites: [rewrite(MODULE), rewrite(MODULE)] }).expect(400);
      await remove(id, { path: SHIP, deletes: [SHIP] }).expect(400);
      await remove(id, { path: SHIP, rewrites: [rewrite(MODULE)], deletes: [MODULE] }).expect(400);
      const many = Array.from({ length: MAX_REWRITES + 1 }, (_, index) =>
        rewrite(`src/file-${index}.ts`),
      );
      await remove(id, { path: SHIP, rewrites: many }).expect(400);
      await remove(id, { path: "../x.ts" }).expect(400);
      expect(await listed(id)).toEqual([]);
    });
  });

  describe("the search in the files of a branch", () => {
    const search = (id: string, body: object) =>
      api()
        .post(`/projects/${id}/repository/search`)
        .send({ branch: "main", ...body });

    it("searches the files of the branch, each of its drafts in place of its file", async () => {
      const { id, head } = await started();
      const { commit } = await executor.commit(id, {
        branch: "main",
        parent: head,
        message: "Files",
        author,
        changes: [
          { path: "src/a.ts", content: "const zebra = 1;\nconst other = 2;\n" },
          { path: "src/b.ts", content: "zebra.id\n" },
          { path: "docs/zebra.md", content: "A zebra\n" },
        ],
      });
      await save(id, {
        path: "src/b.ts",
        content: "nothing\n",
        base: commit,
        baseSha: null,
      }).expect(200);
      await save(id, {
        path: "src/c.ts",
        content: "Zebra again\n",
        base: commit,
        baseSha: null,
      }).expect(200);
      await save(id, { path: "docs/zebra.md", content: null, base: commit, baseSha: null }).expect(
        200,
      );
      const asked = vi.spyOn(executor, "search");
      onTestFinished(() => asked.mockRestore());

      const { body } = await search(id, { query: "zebra" }).expect(200);
      expect(body).toEqual({
        branch: "main",
        head: commit,
        files: [
          {
            path: "src/a.ts",
            draft: false,
            lines: [
              { line: 1, text: "const zebra = 1;", offset: 0, ranges: [{ from: 6, to: 11 }] },
            ],
          },
          {
            path: "src/c.ts",
            draft: true,
            lines: [{ line: 1, text: "Zebra again", offset: 0, ranges: [{ from: 0, to: 5 }] }],
          },
        ],
        total: 2,
        truncated: false,
        partial: false,
        timedOut: false,
      });
      // The query as asked, its switches off by default, and the drafts of the branch with it.
      expect(asked).toHaveBeenCalledWith(id, {
        branch: "main",
        query: "zebra",
        caseSensitive: false,
        wholeWord: false,
        regex: false,
        drafts: expect.arrayContaining([
          { path: "src/b.ts", content: "nothing\n" },
          { path: "src/c.ts", content: "Zebra again\n" },
          { path: "docs/zebra.md", content: null },
        ]),
      });
      expect(asked.mock.calls[0]![1].drafts).toHaveLength(3);

      const cased = await search(id, { query: "Zebra", caseSensitive: true }).expect(200);
      expect(cased.body.files.map((file: { path: string }) => file.path)).toEqual(["src/c.ts"]);
    });

    it("refuses a search that does not read, and says what stops it", async () => {
      const { id } = await started();
      const invalid = await search(id, { query: "(", regex: true }).expect(400);
      expect(invalid.body.problem).toBe("invalid");
      for (const body of [
        { query: "" },
        { query: "x".repeat(201) },
        { query: "x", regex: "yes" },
      ]) {
        await search(id, body).expect(400);
      }
      await search(id, { query: "x", branch: "nope" }).expect(404);
      await api()
        .post(`/projects/${randomUUID()}/repository/search`)
        .send({ branch: "main", query: "x" })
        .expect(404);
      executor.down = true;
      const down = await search(id, { query: "x" }).expect(503);
      expect(down.body.problem).toBe("executor_unavailable");
    });
  });

  describe("binary drafts (« Remplacer » an image)", () => {
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1]);
    const OTHER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 2, 3]);
    const base64 = (bytes: Buffer) => bytes.toString("base64");

    /** A project whose main has a binary file at `path`, and the head of main then. */
    async function withBinary(path = "logo.png", bytes = PNG) {
      const { id, head } = await started();
      const { commit } = await executor.commit(id, {
        branch: "main",
        parent: head,
        message: "Logo",
        author,
        changes: [{ path, content: base64(bytes), encoding: "base64" }],
      });
      return { id, head: commit };
    }

    const listed = async (id: string) => {
      const { body } = await api()
        .get(`/projects/${id}/repository/drafts`)
        .query({ branch: "main" })
        .expect(200);
      return body as {
        head: string;
        drafts: { path: string; kind: string; encoding: string; stale: boolean }[];
      };
    };

    it("replaces a binary file by its bytes in base64, lists it, and commits them as they are", async () => {
      const { id, head } = await withBinary();
      const file = await api()
        .get(`/projects/${id}/repository/file`)
        .query({ branch: "main", path: "logo.png" })
        .expect(200);
      expect(file.body).toMatchObject({ encoding: "binary", content: null });

      const saved = await save(id, {
        path: "logo.png",
        content: base64(OTHER),
        encoding: "base64",
        base: head,
        baseSha: file.body.sha,
      }).expect(200);
      expect(saved.body).toMatchObject({ content: base64(OTHER), encoding: "base64" });
      expect((await listed(id)).drafts).toMatchObject([
        { path: "logo.png", kind: "modified", encoding: "base64", stale: false, conflicted: false },
      ]);
      const draft = await api()
        .get(`/projects/${id}/repository/drafts/file`)
        .query({ branch: "main", path: "logo.png" })
        .expect(200);
      expect(draft.body).toMatchObject({ content: base64(OTHER), encoding: "base64" });

      // Its base64 is no text to search: the draft hides its file, as the search leaves out a
      // binary file.
      const search = await api()
        .post(`/projects/${id}/repository/search`)
        .send({ branch: "main", query: base64(OTHER).slice(0, 8) })
        .expect(200);
      expect(search.body.files).toEqual([]);

      const committed = await api()
        .post(`/projects/${id}/repository/commits`)
        .send({ branch: "main", message: "Nouveau logo", author, paths: ["logo.png"] })
        .expect(201);
      expect(executor.textAt(id, committed.body.commit, "logo.png")).toEqual(OTHER);
      expect((await listed(id)).drafts).toEqual([]);
      // A text saved again over it is a text.
      await save(id, {
        path: "logo.png",
        content: "plus une image",
        base: committed.body.commit,
        baseSha: FakeExecutor.blob(OTHER),
      }).expect(200);
      expect((await listed(id)).drafts).toMatchObject([{ path: "logo.png", encoding: "utf-8" }]);
    });

    it("refuses bytes that are not base64, or over 2 MB", async () => {
      const { id, head } = await started();
      const draft = (content: string) =>
        save(id, { path: "a.png", content, encoding: "base64", base: head, baseSha: null });
      for (const content of ["pas du base64", "QUJD=A==", "QUJ"]) {
        const refused = await draft(content).expect(400);
        expect(refused.body.message).toEqual(["content: Bytes in base64"]);
      }
      await draft(base64(Buffer.alloc(MAX_DRAFT_LENGTH, 1))).expect(200);
      const over = await draft(base64(Buffer.alloc(MAX_DRAFT_LENGTH + 1, 1))).expect(400);
      expect(over.body.message).toEqual(["content: 2 MB at most"]);
      await save(id, {
        path: "a.png",
        content: "AA==",
        encoding: "latin1",
        base: head,
        baseSha: null,
      }).expect(400);
    });

    it("merges by keeping its bytes, whatever the branch made of the file", async () => {
      const { id, head } = await withBinary();
      await save(id, {
        path: "logo.png",
        content: base64(OTHER),
        encoding: "base64",
        base: head,
        baseSha: FakeExecutor.blob(PNG),
      }).expect(200);
      // Someone else replaced the logo meanwhile.
      const theirs = Buffer.from([1, 2, 3, 0]);
      const { commit: moved } = await executor.commit(id, {
        branch: "main",
        parent: head,
        message: "Their logo",
        author,
        changes: [{ path: "logo.png", content: base64(theirs), encoding: "base64" }],
      });
      expect((await listed(id)).drafts).toMatchObject([{ path: "logo.png", stale: true }]);
      await api()
        .post(`/projects/${id}/repository/commits`)
        .send({ branch: "main", message: "Mon logo", author, paths: ["logo.png"] })
        .expect(409);

      const merged = await api()
        .post(`/projects/${id}/repository/drafts/merge`)
        .send({ branch: "main", path: "logo.png" })
        .expect(200);
      expect(merged.body).toMatchObject({
        conflicts: 0,
        deleted: false,
        draft: {
          content: base64(OTHER),
          encoding: "base64",
          base: moved,
          baseSha: FakeExecutor.blob(theirs),
        },
      });
      const committed = await api()
        .post(`/projects/${id}/repository/commits`)
        .send({ branch: "main", message: "Mon logo", author, paths: ["logo.png"] })
        .expect(201);
      expect(executor.textAt(id, committed.body.commit, "logo.png")).toEqual(OTHER);

      // The branch deleted it: the draft creates it again.
      await save(id, {
        path: "logo.png",
        content: base64(PNG),
        encoding: "base64",
        base: committed.body.commit,
        baseSha: FakeExecutor.blob(OTHER),
      }).expect(200);
      await executor.commit(id, {
        branch: "main",
        parent: committed.body.commit,
        message: "No logo",
        author,
        changes: [{ path: "logo.png", content: null }],
      });
      const again = await api()
        .post(`/projects/${id}/repository/drafts/merge`)
        .send({ branch: "main", path: "logo.png" })
        .expect(200);
      expect(again.body).toMatchObject({
        deleted: true,
        draft: { content: base64(PNG), encoding: "base64", baseSha: null },
      });
      expect((await listed(id)).drafts).toMatchObject([{ path: "logo.png", kind: "added" }]);
    });

    it("moves a binary file with its bytes, and back; one over 2 MB stays where it is", async () => {
      const { id, head } = await withBinary();
      const move = (from: string, to: string) =>
        api().post(`/projects/${id}/repository/drafts/move`).send({ branch: "main", from, to });
      const { body } = await move("logo.png", "public/logo.png").expect(200);
      expect(body).toMatchObject({
        from: { path: "logo.png", content: null, baseSha: FakeExecutor.blob(PNG) },
        to: { path: "public/logo.png", content: base64(PNG), encoding: "base64", base: head },
      });
      expect((await listed(id)).drafts.map((draft) => [draft.path, draft.kind])).toEqual([
        ["logo.png", "deleted"],
        ["public/logo.png", "added"],
      ]);
      // Back: the branch's bytes, so no draft left.
      expect((await move("public/logo.png", "logo.png").expect(200)).body).toEqual({
        from: null,
        to: null,
        rewritten: [],
      });

      const big = Buffer.alloc(MAX_DRAFT_LENGTH + 1, 0);
      const { commit } = await executor.commit(id, {
        branch: "main",
        parent: head,
        message: "Big",
        author,
        changes: [{ path: "big.bin", content: base64(big), encoding: "base64" }],
      });
      const refused = await move("big.bin", "data/big.bin").expect(413);
      expect(refused.body).toMatchObject({
        problem: "too_large",
        message: expect.stringMatching(/ is too large for a draft: more than 2 MB$/),
      });
      expect((await listed(id)).drafts).toEqual([]);
      expect(executor.workspaces.get(id)!.branches.get("main")).toBe(commit);
    });

    it("refuses as too large the move of a text past 2 MB, as one of bytes", async () => {
      const { id, head } = await withBinary();
      const move = (from: string, to: string) =>
        api().post(`/projects/${id}/repository/drafts/move`).send({ branch: "main", from, to });
      await executor.commit(id, {
        branch: "main",
        parent: head,
        message: "Big text",
        author,
        changes: [{ path: "big.txt", content: "a".repeat(MAX_DRAFT_LENGTH + 1) }],
      });
      const refused = await move("big.txt", "data/big.txt").expect(413);
      expect(refused.body).toMatchObject({
        problem: "too_large",
        message: expect.stringMatching(/ is too large for a draft: more than 2 MB$/),
      });
      expect((await listed(id)).drafts).toEqual([]);
    });
  });
});

describe("the protected branches of a project", () => {
  const executor = new FakeExecutor();
  let app: INestApplication;
  let db: Db;
  const api = () => request(app.getHttpServer());
  const author = { name: "Ada", email: "ada@example.com" };

  async function started() {
    const { body } = await api()
      .post("/projects")
      .send({ name: "Protégé", applications: [] })
      .expect(201);
    const id = body.id as string;
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    return { id, head: executor.workspaces.get(id)!.branches.get("main")! };
  }

  beforeAll(async () => {
    app = await startApp({
      env: { ENVIRONMENT_KEYS_SECRET: SECRET },
      override: (builder) => builder.overrideProvider(ExecutorClient).useValue(executor),
    });
    db = app.get<Db>(DB);
  });

  beforeEach(async () => {
    executor.reset();
    await db.delete(projectsTable);
  });

  afterAll(async () => {
    // No repository left behind: the e2e, which run without an executor, delete what is there.
    await db.delete(projectsTable);
    await app.close();
  });

  it("keeps the branch and the protection of an environment, unchanged when left out", async () => {
    const { id } = await started();
    const { body: listed } = await api().get("/projects").expect(200);
    const [local, , , created] = listed.projects[0].environments;
    // Made so with the project (ADR 0020): Local on dev, open; Production on main, protected.
    expect(local).toMatchObject({ branch: "dev", protected: false });
    expect(created).toMatchObject({ branch: "main", protected: true });

    const renamed = await api()
      .put(`/projects/${id}/environments/${created.id}`)
      .send({ name: "Prod", deployments: [] })
      .expect(200);
    expect(renamed.body).toMatchObject({ name: "Prod", branch: "main", protected: true });

    const opened = await api()
      .put(`/projects/${id}/environments/${created.id}`)
      .send({ name: "Prod", branch: null, protected: false, deployments: [] })
      .expect(200);
    expect(opened.body).toMatchObject({ branch: null, protected: false });

    await saveFixed(api, id, { name: "Staging", branch: "-x" }, { slug: "staging", status: 400 });
  });

  it("lists the drafts of a branch that is gone, and moves them to another branch or gives them up (ADR 0019)", async () => {
    const { id, head } = await started();
    const { text } = await api()
      .get(`/projects/${id}/repository/file`)
      .query({ branch: "main", path: "README.md" })
      .expect(200);
    const sha = JSON.parse(text).sha as string;
    await openMain(api, id);
    const branches = executor.workspaces.get(id)!.branches;
    branches.set("feature", head);
    branches.set("spike", head);
    const draft = (branch: string, path: string, content: string) =>
      api()
        .put(`/projects/${id}/repository/drafts`)
        .send({ branch, path, content, base: head, baseSha: path === "README.md" ? sha : null });
    await draft("feature", "README.md", "feature\n").expect(200);
    await draft("feature", "notes.md", "notes\n").expect(200);
    await draft("spike", "spike.md", "spike\n").expect(200);
    await draft("main", "README.md", "main\n").expect(200);
    const gone = () => api().get(`/projects/${id}/repository/drafts/gone`).expect(200);

    // Every branch is there: none is gone.
    expect((await gone()).body).toEqual({ branches: [] });

    // Deleted in git, from a clone: the tool finds its drafts nowhere else.
    branches.delete("feature");
    branches.delete("spike");
    expect((await gone()).body).toEqual({
      branches: [
        { branch: "feature", files: 2, updatedAt: expect.any(String) },
        { branch: "spike", files: 1, updatedAt: expect.any(String) },
      ],
    });

    const rebranch = (from: string, to: string) =>
      api().post(`/projects/${id}/repository/drafts/rebranch`).send({ from, to });
    // main has a draft of README.md: none moves.
    const taken = await rebranch("feature", "main").expect(409);
    expect(taken.body).toMatchObject({ problem: "file_exists" });
    expect(taken.body.message).toContain("README.md");
    await rebranch("feature", "nope").expect(404);
    await rebranch("feature", "feature").expect(400);
    await api()
      .delete(`/projects/${id}/repository/drafts`)
      .query({ branch: "main", path: "README.md" })
      .expect(204);

    expect((await rebranch("feature", "main").expect(200)).body).toEqual({ moved: 2 });
    const { body: onMain } = await api()
      .get(`/projects/${id}/repository/drafts`)
      .query({ branch: "main" })
      .expect(200);
    expect(onMain.drafts.map((summary: { path: string }) => summary.path)).toEqual([
      "README.md",
      "notes.md",
    ]);
    const { body: moved } = await api()
      .get(`/projects/${id}/repository/drafts/file`)
      .query({ branch: "main", path: "README.md" })
      .expect(200);
    // Its text and the commit it was started from: merged there as any draft behind its branch.
    expect(moved).toMatchObject({ content: "feature\n", base: head, baseSha: sha });

    await api()
      .delete(`/projects/${id}/repository/drafts/branch`)
      .query({ branch: "spike" })
      .expect(204);
    expect((await gone()).body).toEqual({ branches: [] });

    // Not onto the branch of a protected environment.
    await draft("old", "old.md", "old\n").expect(200);
    await saveFixed(api, id, { name: "Production", protected: true });
    expect((await rebranch("old", "main").expect(409)).body).toMatchObject({
      problem: "branch_protected",
    });
  });

  it("holds the titles of commits to the convention of the project, none by default (ADR 0020)", async () => {
    const { id, head } = await started();
    const { text } = await api()
      .get(`/projects/${id}/repository/file`)
      .query({ branch: "main", path: "README.md" })
      .expect(200);
    const sha = JSON.parse(text).sha as string;
    await openMain(api, id);
    const draft = (content: string) =>
      api()
        .put(`/projects/${id}/repository/drafts`)
        .send({ branch: "main", path: "README.md", content, base: head, baseSha: sha })
        .expect(200);
    const commit = (message: string) =>
      api()
        .post(`/projects/${id}/repository/commits`)
        .send({ branch: "main", message, author, paths: ["README.md"] });
    const convention = (body: object) =>
      api().put(`/projects/${id}/repository/commit-convention`).send(body);

    expect((await api().get(`/projects/${id}/repository`).expect(200)).body).toMatchObject({
      commitConvention: { kind: "none" },
    });

    expect((await convention({ kind: "conventional" }).expect(200)).body).toMatchObject({
      commitConvention: { kind: "conventional" },
    });
    await draft("a\n");
    const refused = await commit("Met à jour le README").expect(400);
    expect(refused.body).toMatchObject({ problem: "commit_convention" });
    expect(refused.body.message).toContain("Conventional Commits");
    // Its title only, the first line: the body says what it wants.
    await commit("docs(readme)!: met à jour le README\n\nPourquoi : rien.").expect(201);

    // A regular expression of its own; one that does not read is refused, the convention kept.
    expect(
      JSON.stringify((await convention({ kind: "pattern", pattern: "(" }).expect(400)).body),
    ).toContain("cannot be read");
    await convention({ kind: "pattern", pattern: "^\\[[A-Z]+-\\d+\\] " }).expect(200);
    const { body: read } = await api().get(`/projects/${id}/repository`).expect(200);
    expect(read.commitConvention).toEqual({ kind: "pattern", pattern: "^\\[[A-Z]+-\\d+\\] " });
    const { body: branch } = await api().get(`/projects/${id}/repository`).expect(200);
    const after = branch.workspace.branches.find((b: { name: string }) => b.name === "main").head;
    const { text: again } = await api()
      .get(`/projects/${id}/repository/file`)
      .query({ branch: "main", path: "README.md" })
      .expect(200);
    await api()
      .put(`/projects/${id}/repository/drafts`)
      .send({
        branch: "main",
        path: "README.md",
        content: "b\n",
        base: after,
        baseSha: JSON.parse(again).sha,
      })
      .expect(200);
    // The expression goes apart, for the console to say it in its own language.
    const unlike = await commit("feat: b").expect(400);
    expect(unlike.body.said).toBe("^\\[[A-Z]+-\\d+\\] ");
    await commit("[SHOP-12] Met à jour le README").expect(201);

    await convention({ kind: "none" }).expect(200);
    expect((await api().get(`/projects/${id}/repository`).expect(200)).body).toMatchObject({
      commitConvention: { kind: "none" },
    });
  });

  it("has no convention for the commits of a project without a repository, and takes none", async () => {
    const { body } = await api()
      .post("/projects")
      .send({ name: "Sans dépôt", applications: [] })
      .expect(201);
    expect((await api().get(`/projects/${body.id}/repository`).expect(200)).body).toMatchObject({
      commitConvention: { kind: "none" },
    });
    await api()
      .put(`/projects/${body.id}/repository/commit-convention`)
      .send({ kind: "conventional" })
      .expect(404);
  });

  it("refuses drafts, merges and commits on the branch of a protected environment", async () => {
    const { id, head } = await started();
    const { text } = await api()
      .get(`/projects/${id}/repository/file`)
      .query({ branch: "main", path: "README.md" })
      .expect(200);
    const sha = JSON.parse(text).sha as string;
    // A draft saved before the protection: it stays readable, and can be given up.
    await openMain(api, id);
    await api()
      .put(`/projects/${id}/repository/drafts`)
      .send({ branch: "main", path: "README.md", content: "x\n", base: head, baseSha: sha })
      .expect(200);
    await saveFixed(api, id, { name: "Production", protected: true });

    const saved = await api()
      .put(`/projects/${id}/repository/drafts`)
      .send({ branch: "main", path: "README.md", content: "y\n", base: head, baseSha: sha })
      .expect(409);
    expect(saved.body).toMatchObject({ problem: "branch_protected" });
    expect(saved.body.message).toContain("Production");
    await api()
      .post(`/projects/${id}/repository/drafts/merge`)
      .send({ branch: "main", path: "README.md" })
      .expect(409);
    const committed = await api()
      .post(`/projects/${id}/repository/commits`)
      .send({ branch: "main", message: "m", author, paths: ["README.md"] })
      .expect(409);
    expect(committed.body.problem).toBe("branch_protected");
    expect(executor.commits).toHaveLength(1);

    await api().get(`/projects/${id}/repository/drafts`).query({ branch: "main" }).expect(200);
    await api()
      .delete(`/projects/${id}/repository/drafts`)
      .query({ branch: "main", path: "README.md" })
      .expect(204);

    // Another branch takes drafts as before: dev, which Dev made from main at its first deploy.
    await api()
      .put(`/projects/${id}/repository/drafts`)
      .send({ branch: "dev", path: "README.md", content: "z\n", base: head, baseSha: sha })
      .expect(200);
  });

  it("refuses drafts saved together on the branch of a protected environment", async () => {
    // Production protects main from the start.
    const { id, head } = await started();
    const { body } = await api()
      .put(`/projects/${id}/repository/drafts/batch`)
      .send({
        branch: "main",
        drafts: [{ path: "src/new.workflow.ts", content: "x\n", base: head, baseSha: null }],
      })
      .expect(409);
    expect(body).toMatchObject({ problem: "branch_protected" });
    const { body: drafts } = await api()
      .get(`/projects/${id}/repository/drafts`)
      .query({ branch: "main" })
      .expect(200);
    expect(drafts.drafts).toEqual([]);
  });

  it("writes no lockfile on the branch of a protected environment (L13)", async () => {
    // Production protects main from the start.
    const { id } = await started();
    const before = executor.calls.length;
    const { body } = await api()
      .post(`/projects/${id}/repository/lockfile`)
      .send({ branch: "main" })
      .expect(409);
    expect(body).toMatchObject({ problem: "branch_protected" });
    expect(executor.calls.slice(before).map((call) => call.action)).not.toContain("startLockfile");
  });

  it("deletes no file on the branch of a protected environment", async () => {
    // Production protects main from the start.
    const { id } = await started();
    const { body } = await api()
      .post(`/projects/${id}/repository/drafts/delete`)
      .send({ branch: "main", path: "README.md" })
      .expect(409);
    expect(body).toMatchObject({ problem: "branch_protected" });
    const { body: drafts } = await api()
      .get(`/projects/${id}/repository/drafts`)
      .query({ branch: "main" })
      .expect(200);
    expect(drafts.drafts).toEqual([]);
  });

  it("moves no file on the branch of a protected environment", async () => {
    // Production protects main from the start.
    const { id } = await started();
    const { body } = await api()
      .post(`/projects/${id}/repository/drafts/move`)
      .send({ branch: "main", from: "README.md", to: "docs/README.md" })
      .expect(409);
    expect(body).toMatchObject({ problem: "branch_protected" });
    const { body: drafts } = await api()
      .get(`/projects/${id}/repository/drafts`)
      .query({ branch: "main" })
      .expect(200);
    expect(drafts.drafts).toEqual([]);
  });
});

describe("the checks of a project", () => {
  const executor = new FakeExecutor();
  let app: INestApplication;
  let db: Db;
  const api = () => request(app.getHttpServer());

  async function started() {
    const { body } = await api()
      .post("/projects")
      .send({ name: "Vérifié", applications: [] })
      .expect(201);
    const id = body.id as string;
    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    await openMain(api, id);
    return { id, head: executor.workspaces.get(id)!.branches.get("main")! };
  }

  beforeAll(async () => {
    app = await startApp({
      env: { ENVIRONMENT_KEYS_SECRET: SECRET },
      override: (builder) => builder.overrideProvider(ExecutorClient).useValue(executor),
    });
    db = app.get<Db>(DB);
  });

  beforeEach(async () => {
    executor.reset();
    await db.delete(projectsTable);
  });

  afterAll(async () => {
    // No repository left behind: the e2e, which run without an executor, delete what is there.
    await db.delete(projectsTable);
    await app.close();
  });

  it("checks each commit of a branch, in the background", async () => {
    const { id, head } = await started();
    const readme = await api()
      .get(`/projects/${id}/repository/file`)
      .query({ branch: "main", path: "README.md" })
      .expect(200);
    await api()
      .put(`/projects/${id}/repository/drafts`)
      .send({
        branch: "main",
        path: "README.md",
        content: "x\n",
        base: head,
        baseSha: readme.body.sha,
      })
      .expect(200);
    await api()
      .post(`/projects/${id}/repository/commits`)
      .send({
        branch: "main",
        message: "m",
        author: { name: "Ada", email: "ada@example.com" },
        paths: ["README.md"],
      })
      .expect(201);

    const { body } = await api()
      .get(`/projects/${id}/repository/jobs`)
      .query({ branch: "main" })
      .expect(200);
    expect(body.jobs).toHaveLength(1);
    expect(body.jobs[0]).toMatchObject({ kind: "checks", branch: "main", status: "queued" });
    const job = await api().get(`/projects/${id}/repository/jobs/${body.jobs[0].id}`).expect(200);
    expect(job.body.steps.map((step: { name: string }) => step.name)).toEqual([
      "checkout",
      "install",
      "checks",
    ]);
  });

  it("commits even when the checks cannot start, and logs why", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    const { id, head } = await started();
    const readme = await api()
      .get(`/projects/${id}/repository/file`)
      .query({ branch: "main", path: "README.md" })
      .expect(200);
    await api()
      .put(`/projects/${id}/repository/drafts`)
      .send({
        branch: "main",
        path: "README.md",
        content: "y\n",
        base: head,
        baseSha: readme.body.sha,
      })
      .expect(200);
    vi.spyOn(executor, "startChecks").mockRejectedValueOnce(new Error("down"));
    await api()
      .post(`/projects/${id}/repository/commits`)
      .send({
        branch: "main",
        message: "m",
        author: { name: "Ada", email: "ada@example.com" },
        paths: ["README.md"],
      })
      .expect(201);

    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(`Checks of ${id} on main not started: down`),
    );
  });

  /** Commits a new file on main, as the editor saves and commits it. */
  async function commitNew(id: string, head: string, path: string) {
    await api()
      .put(`/projects/${id}/repository/drafts`)
      .send({ branch: "main", path, content: "x\n", base: head, baseSha: null })
      .expect(200);
    const { body } = await api()
      .post(`/projects/${id}/repository/commits`)
      .send({
        branch: "main",
        message: "m",
        author: { name: "Ada", email: "ada@example.com" },
        paths: [path],
      })
      .expect(201);
    return body.commit as string;
  }

  it("tells drizzle-kit the columns the tool renamed in what is committed (L4)", async () => {
    const { id, head } = await started();
    const asked = vi.spyOn(executor, "startMigrations");
    onTestFinished(() => asked.mockRestore());
    const path = "packages/db/src/tables/shipments.table.ts";
    const save = (content: string, renames?: { table: string; from: string; to: string }[]) =>
      api()
        .put(`/projects/${id}/repository/drafts`)
        .send({ branch: "main", path, content, base: head, baseSha: null, renames });
    const rename = (from: string, to: string) => ({ table: "shipments", from, to });

    await save("1\n", [rename("shipper", "sender")]).expect(200);
    // Renamed again, then typed over: one rename, from the name the database has.
    await save("2\n", [rename("sender", "carrier")]).expect(200);
    const { body: saved } = await save("3\n").expect(200);
    expect(saved.renames).toEqual([rename("shipper", "carrier")]);
    await save("4\n", [rename("a b", "c")]).expect(400);

    // Moved, the file takes them along.
    const to = "packages/db/src/tables/parcels.table.ts";
    await api()
      .post(`/projects/${id}/repository/drafts/move`)
      .send({ branch: "main", from: path, to, rewrites: [] })
      .expect(200);
    const { body } = await api()
      .post(`/projects/${id}/repository/commits`)
      .send({
        branch: "main",
        message: "m",
        author: { name: "Ada", email: "ada@example.com" },
        paths: [to],
      })
      .expect(201);
    expect(asked).toHaveBeenLastCalledWith(id, {
      branch: "main",
      message: `chore: database migration (${body.commit.slice(0, 7)})`,
      author: { name: "No-code tool", email: "nocode@localhost" },
      token: undefined,
      hints: [
        {
          type: "rename",
          kind: "column",
          from: ["public", "shipments", "shipper"],
          to: ["public", "shipments", "carrier"],
        },
      ],
    });
  });

  it("writes the migration of the tables a commit changed, by the tool, before its checks", async () => {
    const { id, head } = await started();
    const asked = vi.spyOn(executor, "startMigrations");
    onTestFinished(() => asked.mockRestore());
    // The first migration, asked when the repository was made, is not this one.
    const before = executor.migrations.length;

    const commit = await commitNew(id, head, "packages/db/src/tables/shipments.table.ts");

    await vi.waitFor(() =>
      expect(executor.calls.some((call) => call.action === "startChecks")).toBe(true),
    );
    expect(asked).toHaveBeenCalledWith(id, {
      branch: "main",
      message: `chore: database migration (${commit.slice(0, 7)})`,
      author: { name: "No-code tool", email: "nocode@localhost" },
      token: undefined,
    });
    expect(executor.migrations.slice(before)).toEqual([{ projectId: id, branch: "main" }]);
    // Asked before the checks: the executor runs them in that order, the checks reading the
    // branch with its migration.
    const order = executor.calls
      .map((call) => call.action)
      .filter((action) => action === "startMigrations" || action === "startChecks");
    expect(order.slice(-2)).toEqual(["startMigrations", "startChecks"]);

    // Listed apart from the checks.
    const { body: migrations } = await api()
      .get(`/projects/${id}/repository/jobs`)
      .query({ branch: "main", kind: "migrations" })
      .expect(200);
    expect(migrations.jobs[0]).toMatchObject({ kind: "migrations", branch: "main" });
    const { body: checks } = await api()
      .get(`/projects/${id}/repository/jobs`)
      .query({ branch: "main" })
      .expect(200);
    expect(checks.jobs.map((job: { kind: string }) => job.kind)).toEqual(["checks"]);
    await api()
      .get(`/projects/${id}/repository/jobs`)
      .query({ branch: "main", kind: "deploys" })
      .expect(400);
  });

  it("writes it after a change of the schema too, and never after one that leaves both", async () => {
    const { id, head } = await started();
    const before = executor.migrations.length;

    await commitNew(id, head, "packages/db/src/tables.md");
    await vi.waitFor(() =>
      expect(executor.calls.some((call) => call.action === "startChecks")).toBe(true),
    );
    expect(executor.migrations.length).toBe(before);

    const schema = await api()
      .get(`/projects/${id}/repository/file`)
      .query({ branch: "main", path: "packages/db/src/schema.ts" })
      .expect(200);
    const now = executor.workspaces.get(id)!.branches.get("main")!;
    await api()
      .put(`/projects/${id}/repository/drafts`)
      .send({
        branch: "main",
        path: "packages/db/src/schema.ts",
        content: `${schema.body.content}export * from "./tables/shipments.table";\n`,
        base: now,
        baseSha: schema.body.sha,
      })
      .expect(200);
    await api()
      .post(`/projects/${id}/repository/commits`)
      .send({
        branch: "main",
        message: "m",
        author: { name: "Ada", email: "ada@example.com" },
        paths: ["packages/db/src/schema.ts"],
      })
      .expect(201);
    await vi.waitFor(() => expect(executor.migrations.length).toBe(before + 1));
  });

  /** What the tool asked of the executor after a commit, from the `from`th call, in its order. */
  const jobsAsked = (from: number) =>
    executor.calls
      .slice(from)
      .map((call) => call.action)
      .filter((action) => action.startsWith("start"));

  it("writes the lockfile after a commit that changes a manifest, before all that installs (L13, L14)", async () => {
    const { id, head } = await started();
    const asked = vi.spyOn(executor, "startLockfile");
    onTestFinished(() => asked.mockRestore());
    const before = executor.calls.length;

    const commit = await commitNew(id, head, "apps/livraison/package.json");

    await vi.waitFor(() => expect(jobsAsked(before)).toEqual(["startLockfile", "startChecks"]));
    expect(asked).toHaveBeenCalledExactlyOnceWith(id, {
      branch: "main",
      message: `chore: package versions (${commit.slice(0, 7)})`,
      author: { name: "No-code tool", email: "nocode@localhost" },
      token: undefined,
    });
    // Listed apart from the checks, as the migrations are.
    const { body } = await api()
      .get(`/projects/${id}/repository/jobs`)
      .query({ branch: "main", kind: "lockfile" })
      .expect(200);
    expect(body.jobs.map((job: { kind: string }) => job.kind)).toEqual(["lockfile"]);
  });

  it("writes none after a commit that changes no manifest, whatever its name looks like", async () => {
    const { id, head } = await started();
    const before = executor.calls.length;

    await commitNew(id, head, "apps/api/src/package.json.ts");

    await vi.waitFor(() => expect(jobsAsked(before)).toEqual(["startChecks"]));
  });

  it("writes the lockfile again when asked, then checks the branch", async () => {
    const { id } = await started();
    const before = executor.calls.length;

    const { body } = await api()
      .post(`/projects/${id}/repository/lockfile`)
      .send({ branch: "main" })
      .expect(202);

    expect(body).toMatchObject({ kind: "lockfile", branch: "main", status: "queued" });
    await vi.waitFor(() => expect(jobsAsked(before)).toEqual(["startLockfile", "startChecks"]));

    await api().post(`/projects/${id}/repository/lockfile`).send({ branch: "absente" }).expect(404);
  });

  it("checks the commit even when its migration cannot start, and logs why", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    const { id, head } = await started();
    const failed = vi.spyOn(executor, "startMigrations").mockRejectedValueOnce(new Error("down"));
    onTestFinished(() => failed.mockRestore());

    await commitNew(id, head, "packages/db/src/tables/shipments.table.ts");

    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(`Migrations of ${id} on main not started: down`),
    );
    await vi.waitFor(() =>
      expect(executor.calls.some((call) => call.action === "startChecks")).toBe(true),
    );
  });

  it("writes the migration again with the answers to what drizzle-kit asked, then checks it", async () => {
    const { id } = await started();
    const asked = vi.spyOn(executor, "startMigrations");
    onTestFinished(() => asked.mockRestore());
    const hints = [
      {
        type: "rename",
        kind: "column",
        from: ["public", "shipments", "shipper"],
        to: ["public", "shipments", "carrier"],
      },
      { type: "rename", kind: "table", from: ["public", "parcels"], to: ["public", "packages"] },
      { type: "create", kind: "column", entity: ["public", "shipments", "memo"] },
    ];

    const { body } = await api()
      .post(`/projects/${id}/repository/migrations`)
      .send({ branch: "main", hints })
      .expect(202);
    expect(body).toMatchObject({ kind: "migrations", branch: "main", status: "queued", hints });
    expect(asked).toHaveBeenLastCalledWith(id, {
      branch: "main",
      message:
        "chore: database migration\n\nRenamed: shipments.shipper → shipments.carrier, parcels → packages\nAdded: shipments.memo",
      author: { name: "No-code tool", email: "nocode@localhost" },
      token: undefined,
      hints,
    });
    // The checks after it, as after a commit: the executor runs them in that order.
    await vi.waitFor(() =>
      expect(
        executor.calls
          .map((call) => call.action)
          .filter((action) => action === "startMigrations" || action === "startChecks")
          .slice(-2),
      ).toEqual(["startMigrations", "startChecks"]),
    );
    // Listed with what it was given.
    const { body: migrations } = await api()
      .get(`/projects/${id}/repository/jobs`)
      .query({ branch: "main", kind: "migrations" })
      .expect(200);
    expect(migrations.jobs[0]).toMatchObject({ id: body.id, hints });

    // None: run again as it was.
    const again = await api()
      .post(`/projects/${id}/repository/migrations`)
      .send({ branch: "main" })
      .expect(202);
    expect(again.body.hints).toBeUndefined();
    expect(asked).toHaveBeenLastCalledWith(id, {
      branch: "main",
      message: "chore: database migration",
      author: { name: "No-code tool", email: "nocode@localhost" },
      token: undefined,
    });
  });

  it("puts migrations in conflict in a row when asked, and passes the refusal on (test of 2026-12-15, L1)", async () => {
    const { id } = await started();
    const asked = vi.spyOn(executor, "startMigrations");
    onTestFinished(() => asked.mockRestore());
    const repair = (status: number) =>
      api()
        .post(`/projects/${id}/repository/migrations`)
        .send({ branch: "main", repair: true })
        .expect(status);
    await repair(202);
    expect(asked).toHaveBeenLastCalledWith(id, {
      branch: "main",
      message: "chore: database migration",
      author: { name: "No-code tool", email: "nocode@localhost" },
      token: undefined,
      repair: { message: "chore: put the migrations in a row" },
    });

    asked.mockRejectedValueOnce(
      new ExecutorError(409, "migrations_unreadable", "The history cannot be read"),
    );
    expect((await repair(409)).body).toMatchObject({ problem: "migrations_unreadable" });

    // On a protected branch the tool commits nothing, this neither.
    await saveFixed(api, id, { name: "Production", protected: true });
    expect((await repair(409)).body).toMatchObject({ problem: "branch_protected" });
  });

  it("says what blocks Dev, and removes it when no other environment has it (test of 2026-12-15, L6)", async () => {
    const { id } = await started();
    const names = ["20261215100000_rayon", "20261215110000_rayon_back"];
    const path = (name: string) => `packages/db/migrations/${name}/migration.sql`;
    const asked = vi.spyOn(executor, "startMigrations");
    onTestFinished(() => asked.mockRestore());
    const blocking = async (branch = "dev") =>
      (
        await api()
          .get(`/projects/${id}/repository/migrations/blocking`)
          .query({ branch })
          .expect(200)
      ).body;
    const remove = (status: number) =>
      api()
        .post(`/projects/${id}/repository/migrations`)
        .send({ branch: "dev", remove: names })
        .expect(status);

    const branch = (name: string) =>
      api().post(`/projects/${id}/repository/branches`).send({ name, from: "main" }).expect(201);
    expect(await blocking()).toEqual({ failed: null, migrations: [], heldBy: null });
    expect(await blocking("nope")).toEqual({ failed: null, migrations: [], heldBy: null });
    executor.blocking.set(id, { failed: names[0]!, migrations: names });

    // Local runs `dev` too, on the machine of the person; Production runs `main`, without them;
    // Staging, a branch that is not there yet.
    expect(await blocking()).toEqual({ failed: names[0], migrations: names, heldBy: null });
    await remove(202);
    expect(asked).toHaveBeenLastCalledWith(id, {
      branch: "dev",
      message: "chore: database migration",
      author: { name: "No-code tool", email: "nocode@localhost" },
      token: undefined,
      remove: {
        message: `chore: remove the migrations that block Dev\n\nNo environment applied them:\n- ${names[0]}\n- ${names[1]}`,
        migrations: names,
      },
    });

    // Staging has its branch, without them; then with one: it may have applied it.
    await branch("staging");
    expect((await blocking()).heldBy).toBeNull();
    const { head } = await executor.status(id, { branch: "staging", paths: [] });
    await executor.commit(id, {
      branch: "staging",
      parent: head,
      message: "chore: migration",
      author: { name: "Ada", email: "ada@example.com" },
      changes: [{ path: path(names[0]!), content: "-- rayon\n" }],
    });
    expect((await blocking()).heldBy).toBe("Staging");
    const before = asked.mock.calls.length;
    expect((await remove(409)).body).toMatchObject({ problem: "migrations_elsewhere" });
    // An environment that runs the branch itself, which the tool does not deploy.
    await saveFixed(
      api,
      id,
      { name: "Staging", branch: "dev", protected: false },
      { slug: "staging" },
    );
    expect((await blocking()).heldBy).toBe("Staging");
    expect((await remove(409)).body).toMatchObject({ problem: "migrations_elsewhere" });
    expect(asked.mock.calls.length).toBe(before);
  });

  it("lists what a migration it committed may do to the rows there (test of 2026-12-14, J33)", async () => {
    const { id } = await started();
    const job = await executor.startMigrations(id, {
      branch: "main",
      message: "chore: database migration",
      author: { name: "No-code tool", email: "nocode@localhost" },
    });
    const path = "packages/db/migrations/20261214120000_reference/migration.sql";
    const warnings = [
      { kind: "not_null_without_default", path, table: "chantiers", column: "reference" },
      { kind: "drop_table", path, table: "brouillons" },
    ] as const;
    const listed = vi
      .spyOn(executor, "jobs")
      .mockResolvedValueOnce({ jobs: [{ ...job, status: "passed", warnings: [...warnings] }] });
    onTestFinished(() => listed.mockRestore());

    const { body } = await api()
      .get(`/projects/${id}/repository/jobs`)
      .query({ branch: "main", kind: "migrations" })
      .expect(200);
    expect(body.jobs[0]).toMatchObject({ id: job.id, warnings });
  });

  it("refuses answers it would not pass on, a branch that is not there, and a protected one", async () => {
    const { id } = await started();
    const before = executor.migrations.length;
    const rename = {
      type: "rename",
      kind: "column",
      from: ["public", "shipments", "shipper"],
      to: ["public", "shipments", "carrier"],
    };
    const refused = async (body: object, status: number) =>
      (
        await api()
          .post(`/projects/${id}/repository/migrations`)
          .send({ branch: "main", ...body })
          .expect(status)
      ).body;
    // A name passed to drizzle-kit through a shell holds nothing but letters, digits and _.
    await refused({ hints: [{ ...rename, from: ["public", "shipments", "x' || true"] }] }, 400);
    await refused({ hints: [{ ...rename, to: ["public", "shipments", "a b"] }] }, 400);
    await refused({ hints: [{ ...rename, kind: "trigger" }] }, 400);
    await refused({ hints: [{ type: "drop", kind: "column", entity: ["public", "x"] }] }, 400);
    await refused({ hints: [{ ...rename, to: ["a", "b", "c", "d"] }] }, 400);
    await refused({ hints: Array.from({ length: 201 }, () => rename) }, 400);
    await refused({ branch: "-x" }, 400);
    await refused({ branch: "nope" }, 404);
    expect(executor.migrations.length).toBe(before);

    await saveFixed(api, id, { name: "Production", protected: true });
    const locked = await refused({ hints: [rename] }, 409);
    expect(locked).toMatchObject({ problem: "branch_protected" });
    expect(locked.message).toContain("Production");
    expect(executor.migrations.length).toBe(before);

    const { body: bare } = await api()
      .post("/projects")
      .send({ name: "Sans dépôt", applications: [] })
      .expect(201);
    await api()
      .post(`/projects/${bare.id}/repository/migrations`)
      .send({ branch: "main" })
      .expect(404);
  });

  it("starts the checks of a branch when asked, and refuses what is not there", async () => {
    const { id } = await started();
    const { body } = await api()
      .post(`/projects/${id}/repository/checks`)
      .send({ branch: "main" })
      .expect(202);
    expect(body).toMatchObject({ branch: "main", status: "queued" });
    await api().post(`/projects/${id}/repository/checks`).send({ branch: "nope" }).expect(404);
    await api().post(`/projects/${id}/repository/checks`).send({ branch: "-x" }).expect(400);
    await api().get(`/projects/${id}/repository/jobs/${randomUUID()}`).expect(404);

    const { body: bare } = await api()
      .post("/projects")
      .send({ name: "Sans dépôt", applications: [] })
      .expect(201);
    await api().post(`/projects/${bare.id}/repository/checks`).send({ branch: "main" }).expect(404);
    await api().get(`/projects/${bare.id}/repository/jobs`).expect(404);
  });

  // The owner, 2026-12-13: « Vérifier » checks the drafts, not only the commit.
  it("checks the drafts of the branch over its head when asked, the commit alone otherwise", async () => {
    const { id, head } = await started();
    const { commit } = await executor.commit(id, {
      branch: "main",
      parent: head,
      message: "Notes",
      author: { name: "Ada", email: "ada@example.com" },
      changes: [{ path: "old.md", content: "ancien\n" }],
    });
    const old = await api()
      .get(`/projects/${id}/repository/file`)
      .query({ branch: "main", path: "old.md" })
      .expect(200);
    const put = (draft: object) =>
      api()
        .put(`/projects/${id}/repository/drafts`)
        .send({ branch: "main", base: commit, baseSha: null, ...draft })
        .expect(200);
    await put({ path: "new.md", content: "nouveau\n" });
    await put({ path: "old.md", content: null, baseSha: old.body.sha });
    const bytes = Buffer.from([0, 1, 2, 255]).toString("base64");
    await put({ path: "image.bin", content: bytes, encoding: "base64" });
    await api()
      .post(`/projects/${id}/repository/branches`)
      .send({ name: "other", from: "main" })
      .expect(201);
    await api()
      .put(`/projects/${id}/repository/drafts`)
      .send({ branch: "other", path: "elsewhere.md", content: "x\n", base: commit, baseSha: null })
      .expect(200);
    const listed = await api()
      .get(`/projects/${id}/repository/drafts`)
      .query({ branch: "main" })
      .expect(200);
    const savedAt = (listed.body.drafts as { updatedAt: string }[])
      .map((draft) => draft.updatedAt)
      .toSorted()
      .at(-1);

    const { body } = await api()
      .post(`/projects/${id}/repository/checks`)
      .send({ branch: "main", drafts: true })
      .expect(202);
    expect(body).toMatchObject({ branch: "main", status: "queued", drafts: { count: 3, savedAt } });
    expect(executor.checks.at(-1)).toEqual({
      projectId: id,
      branch: "main",
      drafts: {
        savedAt,
        changes: [
          { path: "image.bin", content: bytes, encoding: "base64" },
          { path: "new.md", content: "nouveau\n", encoding: "utf-8" },
          { path: "old.md", content: null, encoding: "utf-8" },
        ],
      },
    });

    // Not asked, or with no draft: the commit alone.
    const plain = await api()
      .post(`/projects/${id}/repository/checks`)
      .send({ branch: "main" })
      .expect(202);
    expect(plain.body.drafts).toBeUndefined();
    expect(executor.checks.at(-1)).toEqual({ projectId: id, branch: "main" });
    await api()
      .post(`/projects/${id}/repository/branches`)
      .send({ name: "clean", from: "main" })
      .expect(201);
    const clean = await api()
      .post(`/projects/${id}/repository/checks`)
      .send({ branch: "clean", drafts: true })
      .expect(202);
    expect(clean.body.drafts).toBeUndefined();
    expect(executor.checks.at(-1)).toEqual({ projectId: id, branch: "clean" });
  });
});

describe("the Dev of a project", () => {
  const executor = new FakeExecutor();
  let app: INestApplication;
  let db: Db;
  const api = () => request(app.getHttpServer());
  const SITE = { slug: "site", name: "Site", type: "web" } as const;
  const author = { name: "Ada", email: "ada@example.com" };

  /** A project with an API and a web app, and its repository unless asked otherwise. */
  async function project({ repository = true } = {}) {
    const { body } = await api()
      .post("/projects")
      .send({ name: "Avec Dev", applications: [MAIN_API, SITE] })
      .expect(201);
    if (repository) {
      await api().put(`/projects/${body.id}/repository`).send({ start: "empty" }).expect(201);
    }
    return body as { id: string; applications: { id: string; slug: string }[] };
  }

  /** A project as the list of projects gives it. */
  async function read(id: string) {
    const { body } = await api().get("/projects").expect(200);
    return body.projects.find((item: { id: string }) => item.id === id);
  }

  /** The Dev of a project as the list gives it. */
  async function devIn(id: string) {
    return (await read(id)).environments.find(
      (item: { deployedByTool: boolean }) => item.deployedByTool,
    );
  }

  /**
   * The Dev of a project once deployed: its repository, once made, deploys it in the background,
   * and its API has then an address.
   */
  async function devOf(id: string) {
    await vi.waitFor(async () => expect((await devIn(id)).deployments).not.toEqual([]));
    return devIn(id);
  }

  const deploys = (id: string) =>
    executor.calls.filter((call) => call.action === "deployDev" && call.projectId === id).length;

  /** An executor that answers no deploy until told to, or until the test ends. */
  function slowExecutor() {
    const { promise, resolve } = Promise.withResolvers<void>();
    executor.devAnswers = promise;
    onTestFinished(() => resolve());
    return { answer: resolve };
  }

  /** A commit on `branch` through drafts, as the editor makes it. */
  async function commit(id: string, branch: string) {
    const head = executor.workspaces.get(id)!.branches.get(branch)!;
    const readme = await api()
      .get(`/projects/${id}/repository/file`)
      .query({ branch, path: "README.md" })
      .expect(200);
    await api()
      .put(`/projects/${id}/repository/drafts`)
      .send({
        branch,
        path: "README.md",
        content: `${randomUUID()}\n`,
        base: head,
        baseSha: readme.body.sha,
      })
      .expect(200);
    await api()
      .post(`/projects/${id}/repository/commits`)
      .send({ branch, message: "m", author, paths: ["README.md"] })
      .expect(201);
  }

  beforeAll(async () => {
    app = await startApp({
      env: { ENVIRONMENT_KEYS_SECRET: SECRET },
      override: (builder) => builder.overrideProvider(ExecutorClient).useValue(executor),
    });
    db = app.get<Db>(DB);
  });

  beforeEach(async () => {
    executor.reset();
    await db.delete(projectsTable);
  });

  afterAll(async () => {
    await db.delete(projectsTable);
    await app.close();
  });

  it("deploys once the project has its code, each API with an address and a key of the tool's own, its branch made from the default one", async () => {
    const { id, applications } = await project();
    const environment = await devOf(id);
    expect(environment).toMatchObject({
      slug: "dev",
      name: "Dev",
      deployedByTool: true,
      branch: "dev",
    });
    // The API only: a web app is not deployed by Dev yet.
    expect(environment.deployments).toEqual([
      {
        applicationId: applications[0]!.id,
        url: "http://127.0.0.1:4100",
        keySetAt: expect.any(String),
      },
    ]);
    expect(deploys(id)).toBe(1);
    expect(executor.workspaces.get(id)!.branches.has("dev")).toBe(true);
    const deployed = executor.devs.get(id)!;
    expect(deployed.branch).toBe("dev");
    expect(deployed.apps).toEqual([
      { id: "api", adminKey: expect.stringMatching(/^[0-9a-f]{64}$/), port: 4100 },
    ]);
    // Sealed in the database, for the environment and its address (ADR 0022), never in clear,
    // and never sent back.
    const [row] = await db
      .select()
      .from(environmentsTable)
      .where(eq(environmentsTable.id, environment.id));
    expect(row!.keyUrls).toEqual(["http://127.0.0.1:4100"]);
    expect(row!.adminKey).toMatch(/^v2\./);
    expect(row!.adminKey).not.toContain(deployed.apps[0]!.adminKey);
    expect(JSON.stringify(environment)).not.toContain(deployed.apps[0]!.adminKey);
    // Renamed, it runs what it ran: nothing to deploy.
    const path = `/projects/${id}/environments/${environment.id}`;
    await api().put(path).send({ name: "Dev renommé", deployments: [] }).expect(200);
    expect(deploys(id)).toBe(1);
    // On another branch, it deploys again, with the same key and the same address.
    const { body: moved } = await api()
      .put(path)
      .send({ name: "Dev", branch: "main", deployments: [] })
      .expect(200);
    expect(deploys(id)).toBe(2);
    expect(executor.devs.get(id)).toMatchObject({ branch: "main", apps: deployed.apps });
    expect(moved.deployments).toEqual(environment.deployments);
    // Saved again on the same branch: nothing to deploy.
    await api().put(path).send({ name: "Dev", branch: "main", deployments: [] }).expect(200);
    expect(deploys(id)).toBe(2);
  });

  it("answers everything else while the executor takes its time over a deploy", async () => {
    const { id } = await project();
    const environment = await devOf(id);
    const path = `/projects/${id}/environments/${environment.id}`;
    const { answer } = slowExecutor();
    // As many as the connections to the database: none waits with one in hand.
    const asked = Promise.all(
      Array.from({ length: 10 }, async () => (await api().post(`${path}/dev/deploy`)).status),
    );
    await vi.waitFor(() => expect(deploys(id)).toBe(2));

    expect((await read(id)).id).toBe(id);
    const { body: renamed } = await api()
      .put(path)
      .send({ name: "Dev renommé", deployments: [] })
      .expect(200);
    expect(renamed.name).toBe("Dev renommé");
    // One deploy at a time all the same.
    expect(deploys(id)).toBe(2);
    answer();
    expect(await asked).toEqual(Array(10).fill(202));
    expect(deploys(id)).toBe(11);
    expect((await devIn(id)).deployments).toEqual(environment.deployments);
  }, 15_000);

  it("gives Dev one key when its first deploys come together", async () => {
    const { id } = await project({ repository: false });
    const waiting = await devIn(id);
    const { answer } = slowExecutor();
    const made = api()
      .put(`/projects/${id}/repository`)
      .send({ start: "empty" })
      .then(({ status }) => status);
    await vi.waitFor(() => expect(deploys(id)).toBe(1), { timeout: 5000 });
    // The next one would be answered at once, and written before the first.
    executor.devAnswers = Promise.resolve();
    const again = api()
      .post(`/projects/${id}/environments/${waiting.id}/dev/deploy`)
      .then(({ status }) => status);
    await new Promise((resolve) => setTimeout(resolve, 200));
    answer();
    expect(await made).toBe(201);
    expect(await again).toBe(202);

    const [row] = await db
      .select()
      .from(environmentsTable)
      .where(eq(environmentsTable.id, waiting.id));
    const kept = app
      .get(KeyVault)
      .open(row!.adminKey!, environmentBinding(waiting.id, row!.keyUrls));
    expect(executor.devs.get(id)!.apps.map((item) => item.adminKey)).toEqual([kept]);
  }, 15_000);

  it("stays as it was when its new branch is refused, by the executor or by the project", async () => {
    const { id } = await project();
    const environment = await devOf(id);
    const path = `/projects/${id}/environments/${environment.id}`;
    // A name another environment has: refused before anything is deployed.
    await api().put(path).send({ name: "Staging", branch: "main", deployments: [] }).expect(409);
    expect(deploys(id)).toBe(1);
    executor.devUnavailable = true;
    await api().put(path).send({ name: "Autre", branch: "main", deployments: [] }).expect(503);
    expect(deploys(id)).toBe(2);
    expect(await devIn(id)).toEqual(environment);
    expect(executor.devs.get(id)!.branch).toBe("dev");
  });

  it("runs its former branch again when its new one cannot be written in the end", async () => {
    const { id, applications } = await project();
    const environment = await devOf(id);
    const staging = (await read(id)).environments.find(
      (item: { slug: string }) => item.slug === "staging",
    );
    const { answer } = slowExecutor();
    const moved = api()
      .put(`/projects/${id}/environments/${environment.id}`)
      .send({ name: "Recette", branch: "main", deployments: [] })
      .then(({ status }) => status);
    await vi.waitFor(() => expect(deploys(id)).toBe(2));
    // Another environment takes the name while the executor deploys.
    await api()
      .put(`/projects/${id}/environments/${staging.id}`)
      .send({
        name: "Recette",
        deployments: applications.map((item) => ({ application: item.id, deployed: false })),
      })
      .expect(200);
    answer();
    expect(await moved).toBe(409);
    await vi.waitFor(() => expect(deploys(id)).toBe(3));
    await vi.waitFor(() => expect(executor.devs.get(id)!.branch).toBe("dev"));
    expect(await devIn(id)).toEqual(environment);
  }, 15_000);

  it("deploys what is left when an API, or its project, goes while the executor answers", async () => {
    const { id } = await project();
    const environment = await devOf(id);
    const deploy = `/projects/${id}/environments/${environment.id}/dev/deploy`;
    await push(executor, id, { "apps/shipping/package.json": AN_API }, "dev");
    await api().get(`/projects/${id}/applications`).expect(200);
    await vi.waitFor(async () => expect((await devIn(id)).deployments).toHaveLength(2));

    const { answer } = slowExecutor();
    const asked = api()
      .post(deploy)
      .then(({ status }) => status);
    await vi.waitFor(() => expect(deploys(id)).toBe(3));
    await push(executor, id, { "apps/shipping/package.json": null }, "dev");
    const { body } = await api().get(`/projects/${id}/applications`).expect(200);
    const shipping = body.applications.find((item: { slug: string }) => item.slug === "shipping");
    await api().delete(`/projects/${id}/applications/${shipping.id}`).expect(204);
    answer();
    expect(await asked).toBe(202);
    // The one that its folder leaving asked for.
    await vi.waitFor(() => expect(deploys(id)).toBe(4));
    await vi.waitFor(() =>
      expect(executor.devs.get(id)!.apps.map((item) => item.id)).toEqual(["api"]),
    );
    expect((await devIn(id)).deployments).toEqual(environment.deployments);

    const later = slowExecutor();
    const last = api()
      .post(deploy)
      .then(({ status }) => status);
    await vi.waitFor(() => expect(deploys(id)).toBe(5));
    await db.delete(projectsTable).where(eq(projectsTable.id, id));
    later.answer();
    expect(await last).toBe(404);
  }, 15_000);

  it("waits for the code of the project to deploy, on the branch saved meanwhile", async () => {
    const { id } = await project({ repository: false });
    const waiting = await devIn(id);
    expect(waiting).toMatchObject({ slug: "dev", branch: "dev", deployments: [] });
    const path = `/projects/${id}/environments/${waiting.id}`;

    // Saved before the code: nothing to deploy yet, and « Redéployer » says why.
    await api().put(path).send({ name: "Dev", branch: "main", deployments: [] }).expect(200);
    const { body: refused } = await api().post(`${path}/dev/deploy`).expect(409);
    expect(refused.message).toBe("Dev needs the repository of the project: give it its code first");
    expect(deploys(id)).toBe(0);

    await api().put(`/projects/${id}/repository`).send({ start: "empty" }).expect(201);
    const deployed = await devOf(id);
    expect(executor.devs.get(id)).toMatchObject({ branch: "main" });
    expect(deployed.deployments.map((item: { url: string }) => item.url)).toEqual([
      "http://127.0.0.1:4100",
    ]);
  });

  it("asks the executor for the first migration after the starter, and not for a remote's code", async () => {
    const { id } = await project();
    expect(executor.migrations).toEqual([{ projectId: id, branch: "main", name: "init" }]);
    // With a remote, it pushes the commit: the token goes with the job.
    const remote = "https://git.example.com/team/starter.git";
    executor.remotes.set(remote, { defaultBranch: "main", branches: new Map(), token: "t0k3n" });
    const { body: linked } = await api()
      .post("/projects")
      .send({ name: "Avec dépôt", applications: [MAIN_API] })
      .expect(201);
    await api()
      .put(`/projects/${linked.id}/repository`)
      .send({ start: "empty", remote: { url: remote, token: "t0k3n" } })
      .expect(201);
    expect(executor.migrations.at(-1)).toEqual({
      projectId: linked.id,
      branch: "main",
      name: "init",
      token: "t0k3n",
    });
    // A remote's code comes with its own migrations.
    const { body: existing } = await api()
      .post("/projects")
      .send({ name: "Code existant", applications: [MAIN_API] })
      .expect(201);
    await api()
      .put(`/projects/${existing.id}/repository`)
      .send({ start: "remote", remote: { url: remote, token: "t0k3n" } })
      .expect(201);
    expect(executor.migrations.map((item) => item.projectId)).not.toContain(existing.id);
  });

  it("deploys again at each commit on its branch, and not on another one", async () => {
    const { id } = await project();
    await devOf(id);
    await openMain(api, id);
    expect(deploys(id)).toBe(1);
    await commit(id, "dev");
    await vi.waitFor(() => expect(deploys(id)).toBe(2));
    await commit(id, "main");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(deploys(id)).toBe(2);
    // A commit goes through even when Dev cannot deploy.
    executor.devUnavailable = true;
    await commit(id, "dev");
  });

  it("deploys again after a fetch that moved its branch, and only then", async () => {
    const remote = "https://git.example.com/team/dev.git";
    executor.remotes.set(remote, { defaultBranch: "main", branches: new Map() });
    const { body } = await api()
      .post("/projects")
      .send({ name: "Avec Dev distant", applications: [MAIN_API] })
      .expect(201);
    const id = body.id as string;
    await api()
      .put(`/projects/${id}/repository`)
      .send({ start: "empty", remote: { url: remote } })
      .expect(201);
    await devOf(id);
    expect(deploys(id)).toBe(1);
    // A developer pushed on dev.
    executor.remotes.get(remote)!.branches.set("dev", "f".repeat(40));
    await api().post(`/projects/${id}/repository/fetch`).expect(200);
    await vi.waitFor(() => expect(deploys(id)).toBe(2));
    expect(executor.devs.get(id)!.commit).toBe("f".repeat(40));
    // Nothing moved: no deploy.
    await api().post(`/projects/${id}/repository/fetch`).expect(200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(deploys(id)).toBe(2);
  });

  it("deploys again when its branch gets a new API, and not one the default branch alone has", async () => {
    const { id } = await project();
    const environment = await devOf(id);
    await push(executor, id, { "apps/billing/package.json": AN_API });
    await api().get(`/projects/${id}/applications`).expect(200);
    await vi.waitFor(() => expect(deploys(id)).toBe(2));
    expect(executor.devs.get(id)!.apps.map((app) => app.id)).toEqual(["api"]);

    await push(executor, id, { "apps/shipping/package.json": AN_API }, "dev");
    await api().get(`/projects/${id}/applications`).expect(200);
    await vi.waitFor(() =>
      expect(executor.devs.get(id)!.apps.map((app) => app.id)).toEqual(["api", "shipping"]),
    );
    const now = await read(id);
    const dev = now.environments.find((item: { id: string }) => item.id === environment.id);
    expect(dev.deployments.map((item: { url: string }) => item.url)).toEqual([
      "http://127.0.0.1:4100",
      "http://127.0.0.1:4101",
    ]);
  });

  it("deploys again when an API's folder goes, and leaves Dev alone when a site comes or goes", async () => {
    const { id } = await project();
    await devOf(id);
    const applications = async () =>
      (await api().get(`/projects/${id}/applications`).expect(200)).body.applications as {
        id: string;
        slug: string;
      }[];

    // A site, which Dev does not deploy yet; the starter has no folder for the declared one.
    await push(executor, id, { "apps/blog/package.json": A_SITE });
    await applications();
    await push(executor, id, { "apps/blog/package.json": null });
    const blog = (await applications()).find((application) => application.slug === "blog")!;
    await api().delete(`/projects/${id}/applications/${blog.id}`).expect(204);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(deploys(id)).toBe(1);

    await push(executor, id, { "apps/shipping/package.json": AN_API });
    await applications();
    await vi.waitFor(() => expect(deploys(id)).toBe(2));
    await push(executor, id, { "apps/shipping/package.json": null });
    const shipping = (await applications()).find((application) => application.slug === "shipping")!;
    await vi.waitFor(() => expect(deploys(id)).toBe(3));
    expect(executor.devs.get(id)!.apps.map((app) => app.id)).toEqual(["api"]);
    // Gone from Dev with its folder: deleted, it has nothing more to deploy.
    await api().delete(`/projects/${id}/applications/${shipping.id}`).expect(204);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(deploys(id)).toBe(3);
  });

  it("deploys again after a new token whose fetch moved its branch", async () => {
    const remote = "https://git.example.com/team/token.git";
    executor.remotes.set(remote, {
      defaultBranch: "main",
      branches: new Map(),
      token: "ghp_old-token-1111",
    });
    const { body } = await api()
      .post("/projects")
      .send({ name: "Avec jeton", applications: [MAIN_API] })
      .expect(201);
    const id = body.id as string;
    await api()
      .put(`/projects/${id}/repository`)
      .send({ start: "empty", remote: { url: remote, token: "ghp_old-token-1111" } })
      .expect(201);
    await devOf(id);
    expect(deploys(id)).toBe(1);

    // The owner of the remote replaced the token, and a developer pushed on dev.
    executor.remotes.get(remote)!.token = "ghp_new-token-2222";
    executor.remotes.get(remote)!.branches.set("dev", "e".repeat(40));
    await api()
      .put(`/projects/${id}/repository/token`)
      .send({ token: "ghp_new-token-2222" })
      .expect(200);

    await vi.waitFor(() => expect(deploys(id)).toBe(2));
    expect(executor.devs.get(id)!.commit).toBe("e".repeat(40));
  });

  it("stays Dev: addresses given by hand are refused, and it goes with its project only", async () => {
    const { id, applications } = await project();
    const environment = await devOf(id);
    const path = `/projects/${id}/environments/${environment.id}`;

    // A form that would make it an environment of addresses given by hand.
    await api()
      .put(path)
      .send({
        name: "Dev",
        deployedByTool: false,
        key: KEY,
        deployments: [
          { application: applications[0]!.id, deployed: true, url: "http://dev.test" },
          { application: applications[1]!.id, deployed: false },
        ],
      })
      .expect(400);
    const { body: kept } = await api()
      .put(path)
      .send({ name: "Dev", deployedByTool: false, deployments: [] })
      .expect(200);
    expect(kept).toMatchObject({ deployedByTool: true, deployments: environment.deployments });
    expect(executor.calls.filter((call) => call.action === "deleteDev")).toEqual([]);
    await api().delete(path).expect(404);
    expect(executor.devs.has(id)).toBe(true);

    await api().delete(`/projects/${id}`).expect(204);
    expect(executor.devs.has(id)).toBe(false);
  });

  it("makes the repository even when the executor cannot make the bases of Dev, which says so when asked to deploy", async () => {
    executor.devUnavailable = true;
    const { id } = await project();
    await vi.waitFor(() => expect(deploys(id)).toBe(1));
    const dev = await devIn(id);
    expect(dev.deployments).toEqual([]);

    const { body } = await api()
      .post(`/projects/${id}/environments/${dev.id}/dev/deploy`)
      .expect(503);
    expect(body.problem).toBe("dev_unavailable");
    await api().get(`/projects/${id}/repository`).expect(200);
  });

  it("says what Dev runs: its commit, the head of its branch, its latest deploy, each API", async () => {
    const { id, applications } = await project();
    const environment = await devOf(id);
    const { body: state } = await api()
      .get(`/projects/${id}/environments/${environment.id}/dev`)
      .expect(200);
    const head = executor.workspaces.get(id)!.branches.get("dev")!;
    expect(state).toEqual({
      branch: "dev",
      head,
      commit: head,
      deployedAt: "2026-11-15T12:00:00.000Z",
      job: expect.objectContaining({ kind: "dev", branch: "dev" }),
      // The API only: a web app is not deployed by Dev yet.
      applications: [
        {
          applicationId: applications[0]!.id,
          name: "API principale",
          slug: "api",
          status: "running",
          restarts: 0,
          startedAt: "2026-11-15T12:00:00.000Z",
          output: "api écoute sur le port 4100\n",
        },
      ],
    });
  });

  it("deploys Dev again when asked, and only an environment the tool deploys", async () => {
    const { id, applications } = await project();
    const dev = await devOf(id);
    const { body: job } = await api()
      .post(`/projects/${id}/environments/${dev.id}/dev/deploy`)
      .expect(202);
    expect(job).toMatchObject({ kind: "dev", branch: "dev", status: "queued" });
    expect(deploys(id)).toBe(2);
    // A migration that could not be written holds it as it holds a commit, unless whoever asks says
    // otherwise (L2): one who was not told brought the code without its migration (N5).
    expect(executor.deploysAnyway.slice(-2)).toEqual([false, false]);
    await api()
      .post(`/projects/${id}/environments/${dev.id}/dev/deploy`)
      .send({ anyway: true })
      .expect(202);
    expect(executor.deploysAnyway.at(-1)).toBe(true);
    expect(deploys(id)).toBe(3);

    const { body: staging } = await saveFixed(
      api,
      id,
      {
        name: "Staging",
        key: KEY,
        deployments: [
          {
            application: applications[0]!.id,
            deployed: true,
            url: "http://staging.test",
          },
          { application: applications[1]!.id, deployed: false },
        ],
      },
      { slug: "staging" },
    );
    await api().get(`/projects/${id}/environments/${staging.id}/dev`).expect(404);
    await api().post(`/projects/${id}/environments/${staging.id}/dev/deploy`).expect(404);
    await api().get(`/projects/${id}/environments/${randomUUID()}/dev`).expect(404);
    expect(deploys(id)).toBe(3);

    // The executor down: 503, said as such.
    executor.down = true;
    const { body } = await api().get(`/projects/${id}/environments/${dev.id}/dev`).expect(503);
    expect(body.problem).toBe("executor_unavailable");
  });

  it("reads the routes of an API of Dev as those of Dev, and of another environment as its own", async () => {
    const { id, applications } = await project();
    const dev = await devOf(id);
    const { body: staging } = await saveFixed(
      api,
      id,
      {
        name: "Staging",
        key: KEY,
        deployments: [
          {
            application: applications[0]!.id,
            deployed: true,
            url: "http://staging.test",
          },
          { application: applications[1]!.id, deployed: false },
        ],
      },
      { slug: "staging" },
    );
    const document = { openapi: "3.1.0", info: { title: "api", version: "1" }, paths: {} };
    const openApi = vi
      .spyOn(app.get(AdminClient), "openApi")
      .mockResolvedValueOnce(document)
      .mockResolvedValueOnce(document);
    onTestFinished(() => openApi.mockRestore());
    const routes = (environmentId: string) =>
      `/projects/${id}/environments/${environmentId}/applications/${applications[0]!.id}/routes`;

    // Dev runs on the machine of the executor: read as Dev, never refused as a private address.
    const { body } = await api().get(routes(dev.id)).expect(200);
    expect(body).toEqual({ readAt: expect.any(String), routes: [] });
    expect(openApi).toHaveBeenLastCalledWith(dev.deployments[0].url, { dev: true });
    // Another environment goes through ENVIRONMENT_ADDRESSES.
    await api().get(routes(staging.id)).expect(200);
    expect(openApi).toHaveBeenLastCalledWith("http://staging.test", { dev: undefined });
    expect(openApi).toHaveBeenCalledTimes(2);
  });

  it("reaches Dev on this machine even when ENVIRONMENT_ADDRESSES is public", async () => {
    const server = createServer(serveAdminApi);
    const url = await listen(server);
    const client = new AdminClient(
      apiEnv({ ...process.env, ENVIRONMENT_KEYS_SECRET: SECRET, ENVIRONMENT_ADDRESSES: "public" }),
      lookupOfTests,
    );
    try {
      mode = "ok";
      await expect(client.meta({ url, key: KEY })).rejects.toMatchObject({ problem: "blocked" });
      await expect(client.meta({ url, key: KEY, dev: true })).resolves.toMatchObject({
        revision: expect.any(Number),
      });
      // The routes of an API of Dev too, read from the OpenAPI it serves.
      await expect(client.openApi(url)).rejects.toMatchObject({ problem: "blocked" });
      await expect(client.openApi(url, { dev: true })).resolves.toMatchObject({
        paths: expect.any(Object),
      });
    } finally {
      await client.onApplicationShutdown();
      server.closeAllConnections();
      server.close();
    }
  });
});

describe("the language server of the editor", () => {
  const executor = new FakeExecutor();
  let app: INestApplication;
  let db: Db;
  let base: string;
  const api = () => request(app.getHttpServer());
  /** What the executor's side received: the path, the secret, the messages. */
  const seen: { url: string; authorization?: string; messages: string[] }[] = [];
  let lsp: WebSocketServer;
  /** The executor's side: an echo of each message, a close 4409 for the branch dev. */
  function serveLsp(socket: WebSocket, incoming: IncomingMessage) {
    const entry = {
      url: incoming.url ?? "",
      authorization: incoming.headers.authorization,
      messages: [] as string[],
    };
    seen.push(entry);
    const branch = new URL(entry.url, "http://executor").searchParams.get("branch");
    if (branch === "dev") {
      socket.close(4409, "not_installed");
      return;
    }
    socket.on("message", (data) => {
      const text = (data as Buffer).toString("utf8");
      entry.messages.push(text);
      socket.send(JSON.stringify({ echo: JSON.parse(text) }));
    });
  }

  async function withRepository() {
    const { body } = await api()
      .post("/projects")
      .send({ name: "Éditeur", applications: [] })
      .expect(201);
    await api().put(`/projects/${body.id}/repository`).send({ start: "empty" }).expect(201);
    return body.id as string;
  }

  /** A connection as the console opens it, from a page of the site unless told otherwise. */
  function open(path: string, headers: Record<string, string> = {}) {
    const host = new URL(base).host;
    const socket = new WebSocket(`${base.replace(/^http/, "ws")}${path}`, {
      headers: { origin: `http://${host}`, ...headers },
    });
    const messages: unknown[] = [];
    socket.on("message", (data) => messages.push(JSON.parse((data as Buffer).toString("utf8"))));
    socket.on("error", () => {});
    const closed = new Promise<{ code: number; reason: string }>((done) =>
      socket.once("close", (code, reason) => done({ code, reason: String(reason) })),
    );
    const refused = new Promise<number>((done) =>
      socket.once("unexpected-response", (_request, response) => done(response.statusCode ?? 0)),
    );
    return { socket, messages, closed, refused };
  }

  beforeAll(async () => {
    lsp = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    lsp.on("connection", serveLsp);
    await once(lsp, "listening");
    const { port } = lsp.address() as AddressInfo;
    app = await startApp({
      env: {
        ENVIRONMENT_KEYS_SECRET: SECRET,
        EXECUTOR_URL: `http://127.0.0.1:${port}`,
        EXECUTOR_SECRET: "cd".repeat(32),
      },
      override: (builder) => builder.overrideProvider(ExecutorClient).useValue(executor),
    });
    db = app.get<Db>(DB);
    await app.listen(0, "127.0.0.1");
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });

  beforeEach(async () => {
    executor.reset();
    seen.length = 0;
    await db.delete(projectsTable);
  });

  afterAll(async () => {
    await db.delete(projectsTable);
    await app.close();
    lsp.close();
  });

  it("relays the messages both ways to the executor, with the secret the console never sees", async () => {
    const id = await withRepository();
    const editor = open(`/projects/${id}/repository/lsp?branch=feature%2Fpanier`);
    // Sent at once: it waits for the executor.
    await once(editor.socket, "open");
    editor.socket.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }));
    await vi.waitFor(() => expect(editor.messages).toHaveLength(1));
    expect(editor.messages[0]).toEqual({ echo: { jsonrpc: "2.0", id: 1, method: "initialize" } });
    expect(seen).toEqual([
      {
        url: `/v1/projects/${id}/lsp?branch=feature%2Fpanier`,
        authorization: `Bearer ${"cd".repeat(32)}`,
        messages: ['{"jsonrpc":"2.0","id":1,"method":"initialize"}'],
      },
    ]);
    editor.socket.close();
    await editor.closed;
  });

  it("passes the closes of the executor on, and says a project without repository", async () => {
    const id = await withRepository();
    expect(await open(`/projects/${id}/repository/lsp?branch=dev`).closed).toEqual({
      code: 4409,
      reason: "not_installed",
    });
    const { body } = await api()
      .post("/projects")
      .send({ name: "Sans dépôt", applications: [] })
      .expect(201);
    expect(await open(`/projects/${body.id}/repository/lsp?branch=main`).closed).toEqual({
      code: 4404,
      reason: "no_repository",
    });
  });

  it("closes a connection that sends text that is not UTF-8, and goes on serving", async () => {
    const id = await withRepository();
    // No Origin: a client that is no browser.
    const socket = new WebSocket(
      `${base.replace(/^http/, "ws")}/projects/${id}/repository/lsp?branch=main`,
    );
    socket.on("error", () => {});
    const closed = new Promise<number>((done) => socket.once("close", (code) => done(code)));
    await once(socket, "open");

    socket.send(Buffer.from([0xff]), { binary: false });

    expect(await closed).toBe(1007);
    await api().get("/health").expect(200);
  });

  it("refuses a page of another site, a name the API does not answer to, and another path", async () => {
    const id = await withRepository();
    const path = `/projects/${id}/repository/lsp?branch=main`;
    expect(await open(path, { origin: "https://evil.example" }).refused).toBe(403);
    expect(await open(path, { host: "evil.example", origin: "http://evil.example" }).refused).toBe(
      403,
    );
    expect(await open(`/projects/${id}/repository/tree`).refused).toBe(404);
    expect(seen).toEqual([]);
  });
});

describe("Local, read by the browser", () => {
  let app: INestApplication;
  let db: Db;
  const api = () => request(app.getHttpServer());
  const SITE = { slug: "site", name: "Site", type: "web" } as const;

  /** A project with an API and a web app, and the id of its Local. */
  async function project() {
    const { body } = await api()
      .post("/projects")
      .send({ name: "Avec Local", applications: [MAIN_API, SITE] })
      .expect(201);
    const local = body.environments.find((item: { slug: string }) => item.slug === "local");
    return { ...(body as { id: string; applications: { id: string; slug: string }[] }), local };
  }

  /** Local: each application at its address on the machine, and no key. */
  const local = (applications: { id: string }[], more: Record<string, unknown> = {}) => ({
    name: "Local",
    deployments: [
      { application: applications[0]!.id, deployed: true, url: "http://localhost:3000" },
      { application: applications[1]!.id, deployed: true, url: "http://localhost:5173" },
    ],
    ...more,
  });

  beforeAll(async () => {
    app = await startApp({ env: { ENVIRONMENT_KEYS_SECRET: SECRET } });
    db = app.get<Db>(DB);
  });

  beforeEach(async () => {
    await db.delete(projectsTable);
  });

  afterAll(async () => {
    await db.delete(projectsTable);
    await app.close();
  });

  it("keeps its addresses on the machine of the developer, and no key", async () => {
    const { id, applications, local: made } = await project();
    const { body: environment } = await api()
      .put(`/projects/${id}/environments/${made.id}`)
      .send(local(applications))
      .expect(200);
    expect(environment).toMatchObject({
      name: "Local",
      readByBrowser: true,
      deployedByTool: false,
    });
    expect(environment.deployments).toEqual([
      { applicationId: applications[0]!.id, url: "http://localhost:3000", keySetAt: null },
      { applicationId: applications[1]!.id, url: "http://localhost:5173", keySetAt: null },
    ]);
    const [row] = await db
      .select({ adminKey: environmentsTable.adminKey })
      .from(environmentsTable)
      .where(eq(environmentsTable.id, environment.id));
    expect(row?.adminKey).toBeNull();
  });

  it("never calls it: each route that reads an environment answers 409", async () => {
    const { id, applications, local: made } = await project();
    const { body: environment } = await api()
      .put(`/projects/${id}/environments/${made.id}`)
      .send(local(applications))
      .expect(200);
    const base = `/projects/${id}/environments/${environment.id}`;
    for (const path of [
      "meta",
      "workflows",
      "engine",
      "runs",
      "runs/facets",
      `runs/${RUN}`,
      `runs/${RUN}/steps/label`,
      "health",
      "plan",
      `applications/${applications[0]!.id}/routes`,
      "tables",
      "tables/orders/rows",
    ]) {
      const { body } = await api().get(`${base}/${path}`).expect(409);
      expect(body.message).toMatch(/read by the browser/);
    }
    for (const [method, body] of [
      ["post", { values: { status: "paid" } }],
      ["patch", { key: { id: RUN }, values: { status: "paid" } }],
      ["delete", { keys: [{ id: RUN }] }],
    ] as const) {
      const { body: answer } = await api()
        [method](`${base}/tables/orders/rows`)
        .send(body)
        .expect(409);
      expect(answer.message).toMatch(/read by the browser/);
    }
  });

  it("refuses a key, and stays Local whatever the form says", async () => {
    const { id, applications, local: made } = await project();
    const path = `/projects/${id}/environments/${made.id}`;
    const withKey = { ...local(applications), key: KEY };

    await api().put(path).send(withKey).expect(400);
    const { body } = await api()
      .put(path)
      .send(local(applications, { readByBrowser: false, deployedByTool: true }))
      .expect(200);

    expect(body).toMatchObject({ readByBrowser: true, deployedByTool: false });
    expect(body.deployments.map((item: { keySetAt: unknown }) => item.keySetAt)).toEqual([
      null,
      null,
    ]);
  });
});

describe("the test mode of an environment, relayed by the platform", () => {
  const DEV_KEY = "a-key-of-the-admin-api-of-dev-for-the-tests";
  const EMISSION = "0198f0b2-7f1c-7a3e-9b2d-4c5e6f708193";

  /** A project of revision 7, whose test mode is open unless a test closes it. */
  let devTestOpen = true;
  /** What the test mode of the fake app answers, by method and path (its query left out). */
  let devAnswers: Record<string, { status: number; body?: unknown; delayMs?: number }> = {};
  /** What the fake app was asked, its meta left out. */
  /** How many times Dev was asked who it is, which devReceived leaves out. */
  let devMetaAsked = 0;
  const devReceived: { method: string; path: string; authorization?: string; body?: unknown }[] =
    [];

  function devMeta(): AdminMeta {
    return {
      api: "admin",
      version: 1,
      revision: 7,
      features: ADMIN_FEATURES.filter((feature) => !feature.startsWith("tables")),
      limits: { runs: 100, steps: 2000 },
      now: "2026-12-09T10:00:00.000Z",
      app: { id: "api" },
      branch: null,
      test: devTestOpen,
      startedAt: "2026-12-09T09:00:00.000Z",
    };
  }

  async function devBodyOf(request: IncomingMessage) {
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(chunk as Buffer);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    return text === "" ? undefined : (JSON.parse(text) as unknown);
  }

  /** The API of Dev, as the executor runs it: its admin API, of which its test mode. */
  const devApi = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const reply = (status: number, body?: unknown) => {
      if (body === undefined) {
        response.writeHead(status).end();
      } else {
        response
          .writeHead(status, { "content-type": "application/json" })
          .end(JSON.stringify(body));
      }
    };
    if (request.headers.authorization !== `Bearer ${DEV_KEY}`) {
      reply(401, { statusCode: 401, message: "Unauthorized" });
      return;
    }
    if (url.pathname === "/admin/v1/meta") {
      devMetaAsked += 1;
      reply(200, devMeta());
      return;
    }
    const body = await devBodyOf(request);
    devReceived.push({
      method: request.method ?? "GET",
      path: url.pathname + url.search,
      authorization: request.headers.authorization,
      ...(body !== undefined && { body }),
    });
    const answer = devAnswers[`${request.method} ${url.pathname}`];
    if (!answer) {
      reply(404, { statusCode: 404, message: `Cannot ${request.method} ${url.pathname}` });
      return;
    }
    if (answer.delayMs) {
      await new Promise((resolve) => setTimeout(resolve, answer.delayMs));
    }
    reply(answer.status, answer.body);
  });

  let app: INestApplication;
  let db: Db;
  let devUrl: string;
  let projectId: string;
  let applicationId: string;
  let siteId: string;
  const environments: Record<string, string> = {};
  const api = () => request(app.getHttpServer());
  const testOf = (environment: string, path: string, application = applicationId) =>
    `/projects/${projectId}/environments/${environments[environment]}/applications/${application}/test/${path}`;

  /** Where Dev deploys the API of the project: at `url`, with its key, as the executor gives it. */
  async function deployDev(url: string) {
    await db.delete(deploymentsTable).where(eq(deploymentsTable.environmentId, environments.dev!));
    const id = randomUUID();
    await db.insert(deploymentsTable).values({
      id,
      projectId,
      environmentId: environments.dev!,
      applicationId,
      url,
    });
    // As Dev deploys: the key of the environment, sealed for its address (ADR 0022).
    await db
      .update(environmentsTable)
      .set({
        adminKey: app.get(KeyVault).seal(DEV_KEY, environmentBinding(environments.dev!, [url])),
        keySetAt: new Date(),
        keyUrls: [url],
      })
      .where(eq(environmentsTable.id, environments.dev!));
  }

  beforeAll(async () => {
    devApi.listen(0, "127.0.0.1");
    await once(devApi, "listening");
    devUrl = `http://127.0.0.1:${(devApi.address() as AddressInfo).port}`;
    app = await startApp({
      env: { ENVIRONMENT_KEYS_SECRET: SECRET, ENVIRONMENT_ADDRESSES: "any" },
    });
    await app.listen(0, "127.0.0.1");
    db = app.get<Db>(DB);
    await db.delete(projectsTable);
    const { body } = await api()
      .post("/projects")
      .send({
        name: "Boutique",
        applications: [
          { slug: "api", name: "API principale", type: "api" },
          { slug: "site", name: "Site", type: "web" },
        ],
      })
      .expect(201);
    projectId = body.id;
    applicationId = body.applications[0].id;
    for (const environment of body.environments as { slug: string; id: string }[]) {
      environments[environment.slug] = environment.id;
    }
    siteId = body.applications[1].id;
    // Staging and Production deploy the same API at the same address, with its key: its test mode
    // is closed to the platform all the same.
    for (const [slug, name] of [
      ["staging", "Staging"],
      ["production", "Production"],
    ]) {
      await api()
        .put(`/projects/${projectId}/environments/${environments[slug!]}`)
        .send({
          name,
          key: DEV_KEY,
          deployments: [
            { application: applicationId, deployed: true, url: devUrl },
            { application: siteId, deployed: false },
          ],
        })
        .expect(200);
    }
  });

  beforeEach(async () => {
    devTestOpen = true;
    devAnswers = {};
    devReceived.length = 0;
    app.get(AdminClient).forget();
    await deployDev(devUrl);
  });

  afterAll(async () => {
    await db.delete(projectsTable);
    await app.close();
    devApi.closeAllConnections();
    devApi.close();
  });

  it("relays each route to the API of Dev, with its key, its method and its body, and answers as it did", async () => {
    const breakpoints = { breakpoints: [{ workflow: "ship-order", step: "label" }] };
    const emissions = {
      emissions: [
        {
          id: EMISSION,
          seq: 4,
          event: "orders.paid",
          payload: { order: 7 },
          sourceRunId: null,
          sourceStepKey: null,
          createdAt: "2026-12-09T10:00:00.000Z",
          dispatchedAt: null,
        },
      ],
      last: 4,
    };
    const answer = {
      status: 201,
      contentType: "application/json",
      body: "{}",
      truncated: false,
      ms: 12,
    };
    devAnswers = {
      "GET /admin/v1/test/breakpoints": { status: 200, body: breakpoints },
      "PUT /admin/v1/test/breakpoints": { status: 200, body: breakpoints },
      "POST /admin/v1/test/runs": { status: 201, body: { id: RUN } },
      [`POST /admin/v1/test/runs/${RUN}/resume`]: { status: 204 },
      [`POST /admin/v1/test/runs/${RUN}/advance`]: { status: 204 },
      "GET /admin/v1/test/events": { status: 200, body: emissions },
      "POST /admin/v1/test/events": { status: 201, body: { id: EMISSION } },
      "POST /admin/v1/test/reset": { status: 204 },
      "POST /admin/v1/test/request": { status: 200, body: answer },
    };

    expect((await api().get(testOf("dev", "breakpoints")).expect(200)).body).toEqual(breakpoints);
    expect(
      (await api().put(testOf("dev", "breakpoints")).send(breakpoints).expect(200)).body,
    ).toEqual(breakpoints);
    expect(
      (
        await api()
          .post(testOf("dev", "runs"))
          .send({ workflow: "ship-order", input: { order: 7 } })
          .expect(201)
      ).body,
    ).toEqual({ id: RUN });
    await api()
      .post(testOf("dev", `runs/${RUN}/resume`))
      .send({ step: true })
      .expect(204);
    await api()
      .post(testOf("dev", `runs/${RUN}/advance`))
      .expect(204);
    expect((await api().get(testOf("dev", "events")).query({ after: 3 }).expect(200)).body).toEqual(
      emissions,
    );
    expect(
      (
        await api()
          .post(testOf("dev", "events"))
          .send({ event: "orders.paid", payload: { order: 7 } })
          .expect(201)
      ).body,
    ).toEqual({ id: EMISSION });
    await api().post(testOf("dev", "reset")).expect(204);
    expect(
      (
        await api()
          .post(testOf("dev", "request"))
          .send({ method: "POST", path: "/orders", body: { product: 1 } })
          .expect(200)
      ).body,
    ).toEqual(answer);

    const bearer = `Bearer ${DEV_KEY}`;
    expect(devReceived).toEqual([
      { method: "GET", path: "/admin/v1/test/breakpoints", authorization: bearer },
      {
        method: "PUT",
        path: "/admin/v1/test/breakpoints",
        authorization: bearer,
        body: breakpoints,
      },
      {
        method: "POST",
        path: "/admin/v1/test/runs",
        authorization: bearer,
        body: { workflow: "ship-order", input: { order: 7 } },
      },
      {
        method: "POST",
        path: `/admin/v1/test/runs/${RUN}/resume`,
        authorization: bearer,
        body: { step: true },
      },
      {
        method: "POST",
        path: `/admin/v1/test/runs/${RUN}/advance`,
        authorization: bearer,
        body: {},
      },
      { method: "GET", path: "/admin/v1/test/events?after=3", authorization: bearer },
      {
        method: "POST",
        path: "/admin/v1/test/events",
        authorization: bearer,
        body: { event: "orders.paid", payload: { order: 7 } },
      },
      { method: "POST", path: "/admin/v1/test/reset", authorization: bearer, body: {} },
      {
        method: "POST",
        path: "/admin/v1/test/request",
        authorization: bearer,
        body: { method: "POST", path: "/orders", body: { product: 1 } },
      },
    ]);
  });

  it("checks what it sends before Dev is asked: 400, nothing sent", async () => {
    await api().post(testOf("dev", "events")).send({ payload: {} }).expect(400);
    await api()
      .post(testOf("dev", "request"))
      .send({ method: "TRACE", path: "/orders" })
      .expect(400);
    await api()
      .post(testOf("dev", "request"))
      .send({ method: "GET", path: "//elsewhere" })
      .expect(400);
    await api().post(testOf("dev", "runs/not-a-run/advance")).expect(400);
    await api().get(testOf("dev", "events")).query({ limit: 101 }).expect(400);
    expect(devReceived).toEqual([]);
  });

  it("relays what Dev refuses with what it says: 400, 404, 409", async () => {
    devAnswers = {
      "POST /admin/v1/test/events": {
        status: 404,
        body: { statusCode: 404, message: "This app knows no event orders.lost" },
      },
      [`POST /admin/v1/test/runs/${RUN}/advance`]: {
        status: 409,
        body: { statusCode: 409, message: "The run neither sleeps nor waits" },
      },
      "POST /admin/v1/test/runs": {
        status: 400,
        body: { statusCode: 400, message: "Invalid input: expected number, received string" },
      },
    };

    const lost = await api()
      .post(testOf("dev", "events"))
      .send({ event: "orders.lost", payload: {} })
      .expect(404);
    expect(lost.body.message).toBe("This app knows no event orders.lost");
    const awake = await api()
      .post(testOf("dev", `runs/${RUN}/advance`))
      .expect(409);
    expect(awake.body.message).toBe("The run neither sleeps nor waits");
    const refused = await api()
      .post(testOf("dev", "runs"))
      .send({ workflow: "ship-order", input: { order: "seven" } })
      .expect(400);
    expect(refused.body.message).toBe("Invalid input: expected number, received string");
  });

  it("refuses a Dev whose test mode is not open, without calling its routes: 409", async () => {
    devTestOpen = false;
    devAnswers = { "POST /admin/v1/test/reset": { status: 204 } };

    const { body } = await api().post(testOf("dev", "reset")).expect(409);

    expect(body.message).toMatch(/ADMIN_TEST_MODE=on/);
    expect(devReceived).toEqual([]);
  });

  it("refuses Staging and Production, without asking them: 403", async () => {
    devAnswers = { "POST /admin/v1/test/reset": { status: 204 } };

    for (const environment of ["staging", "production"]) {
      const { body } = await api().post(testOf(environment, "reset")).expect(403);
      expect(body.message).toMatch(/Local and Dev only/);
    }
    expect(devReceived).toEqual([]);
  });

  it("refuses a Dev marked protected, as its data writes are, without asking it: 403", async () => {
    devAnswers = { "POST /admin/v1/test/reset": { status: 204 } };
    await db
      .update(environmentsTable)
      .set({ protected: true })
      .where(eq(environmentsTable.id, environments.dev!));
    onTestFinished(async () => {
      await db
        .update(environmentsTable)
        .set({ protected: false })
        .where(eq(environmentsTable.id, environments.dev!));
    });
    app.get(AdminClient).forget();
    devMetaAsked = 0;

    const { body } = await api().post(testOf("dev", "reset")).expect(403);
    await api()
      .post(testOf("dev", "runs"))
      .send({ workflow: "ship-order", input: { order: 7 } })
      .expect(403);

    expect(body.message).toMatch(/protected/);
    // Not even who it is: a protected Dev that is down, or another app, is refused as protected.
    expect(devReceived).toEqual([]);
    expect(devMetaAsked).toBe(0);
  });

  it("never calls Local, which the browser reads: 409", async () => {
    await api().post(testOf("local", "reset")).expect(409);
    await api().get(testOf("local", "events")).expect(409);
    expect(devReceived).toEqual([]);
  });

  it("refuses a web app, an application Dev does not deploy, a project or an environment that is not there: 404", async () => {
    await api()
      .get(testOf("dev", "events", siteId))
      .expect(404);
    await api()
      .get(testOf("dev", "events", randomUUID()))
      .expect(404);
    await api()
      .get(
        `/projects/${randomUUID()}/environments/${environments.dev}/applications/${applicationId}/test/events`,
      )
      .expect(404);
    expect(devReceived).toEqual([]);
  });

  it("says a Dev that does not answer, as for its other routes: 424", async () => {
    await deployDev(`http://${nowhere}`);

    const { body } = await api().get(testOf("dev", "events")).expect(424);

    expect(body).toMatchObject({ problem: "unreachable" });
  });

  it("gives a write the time of a route of the app, longer than a read's", async () => {
    // The 5 s of a read, made 200 ms: a write of the test mode keeps its own time.
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
      timeout(ms === ADMIN_TIMEOUT_MS ? 200 : ms),
    );
    try {
      const answer = { status: 200, contentType: null, body: "", truncated: false, ms: 400 };
      devAnswers = {
        "POST /admin/v1/test/request": { status: 200, body: answer, delayMs: 400 },
        "GET /admin/v1/test/events": {
          status: 200,
          body: { emissions: [], last: null },
          delayMs: 400,
        },
      };

      await api().post(testOf("dev", "request")).send({ method: "GET", path: "/slow" }).expect(200);
      const read = await api().get(testOf("dev", "events")).expect(424);
      expect(read.body).toMatchObject({ problem: "unreachable" });
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("the actions of the operator on the runs, relayed by the platform", () => {
  const KEY = "a-key-of-the-admin-api-for-the-actions";
  const RUN_ID = "0198f0b2-7f1c-7a3e-9b2d-4c5e6f708194";
  const NEW_RUN = "0198f0b2-7f1c-7a3e-9b2d-4c5e6f708195";

  /** The revision of the fake app: 10 has the actions. */
  let revision = 10;
  /** What the fake app answers its actions, by method and path. */
  let answers: Record<string, { status: number; body?: unknown }> = {};
  /** What the fake app was asked, its meta left out. */
  const asked: { method: string; path: string; authorization?: string; body?: unknown }[] = [];

  const appApi = createServer(async (incoming: IncomingMessage, response: ServerResponse) => {
    const url = new URL(incoming.url ?? "/", "http://localhost");
    const reply = (status: number, body: unknown) =>
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (incoming.headers.authorization !== `Bearer ${KEY}`) {
      reply(401, { statusCode: 401, message: "Unauthorized" });
      return;
    }
    if (url.pathname === "/admin/v1/meta") {
      const meta: AdminMeta = {
        api: "admin",
        version: 1,
        revision,
        features: revision >= 10 ? [...ADMIN_FEATURES] : ["meta"],
        limits: { runs: 100, steps: 2000 },
        now: "2026-12-12T10:00:00.000Z",
        app: { id: "api" },
        branch: null,
        test: false,
        startedAt: "2026-12-12T09:00:00.000Z",
      };
      reply(200, meta);
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) {
      chunks.push(chunk as Buffer);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    asked.push({
      method: incoming.method ?? "GET",
      path: url.pathname,
      authorization: incoming.headers.authorization,
      ...(text !== "" && { body: JSON.parse(text) as unknown }),
    });
    const answer = answers[`${incoming.method} ${url.pathname}`];
    if (!answer) {
      reply(404, { statusCode: 404, message: `Cannot ${incoming.method} ${url.pathname}` });
      return;
    }
    reply(answer.status, answer.body);
  });

  let app: INestApplication;
  let db: Db;
  let projectId: string;
  let applicationId: string;
  let siteId: string;
  const environments: Record<string, string> = {};
  const api = () => request(app.getHttpServer());
  const actionOf = (environment: string, path: string, application = applicationId) =>
    `/projects/${projectId}/environments/${environments[environment]}/applications/${application}/${path}`;

  beforeAll(async () => {
    appApi.listen(0, "127.0.0.1");
    await once(appApi, "listening");
    const url = `http://127.0.0.1:${(appApi.address() as AddressInfo).port}`;
    app = await startApp({
      env: { ENVIRONMENT_KEYS_SECRET: SECRET, ENVIRONMENT_ADDRESSES: "any" },
    });
    db = app.get<Db>(DB);
    await db.delete(projectsTable);
    const { body } = await api()
      .post("/projects")
      .send({
        name: "Boutique",
        applications: [
          { slug: "api", name: "API principale", type: "api" },
          { slug: "site", name: "Site", type: "web" },
        ],
      })
      .expect(201);
    projectId = body.id;
    applicationId = body.applications[0].id;
    siteId = body.applications[1].id;
    for (const environment of body.environments as { slug: string; id: string }[]) {
      environments[environment.slug] = environment.id;
    }
    // Production deploys the API with its key: the actions go there too, confirmed in the console.
    await api()
      .put(`/projects/${projectId}/environments/${environments.production}`)
      .send({
        name: "Production",
        key: KEY,
        deployments: [
          { application: applicationId, deployed: true, url },
          { application: siteId, deployed: false },
        ],
      })
      .expect(200);
  });

  beforeEach(() => {
    revision = 10;
    answers = {};
    asked.length = 0;
    app.get(AdminClient).forget();
  });

  afterAll(async () => {
    await db.delete(projectsTable);
    await app.close();
    appApi.closeAllConnections();
    appApi.close();
  });

  it("relays each action to the API, with its key, its method and its body, and answers as it did", async () => {
    const acted = (status: string, stopping = false) => ({ id: RUN_ID, status, stopping });
    answers = {
      [`POST /admin/v1/runs/${RUN_ID}/cancel`]: { status: 200, body: acted("cancelled", true) },
      [`POST /admin/v1/runs/${RUN_ID}/pause`]: { status: 200, body: acted("paused") },
      [`POST /admin/v1/runs/${RUN_ID}/resume`]: { status: 200, body: acted("pending") },
      [`POST /admin/v1/runs/${RUN_ID}/retry`]: { status: 200, body: acted("pending") },
      [`POST /admin/v1/runs/${RUN_ID}/relaunch`]: { status: 201, body: { id: NEW_RUN } },
      "PUT /admin/v1/workflows/ship-order/enabled": {
        status: 200,
        body: { slug: "ship-order", enabled: false },
      },
    };

    const answered = [];
    for (const action of ["cancel", "pause", "resume", "retry"]) {
      answered.push(
        (
          await api()
            .post(actionOf("production", `runs/${RUN_ID}/${action}`))
            .expect(200)
        ).body,
      );
    }
    const relaunched = await api()
      .post(actionOf("production", `runs/${RUN_ID}/relaunch`))
      .expect(201);
    const cut = await api()
      .put(actionOf("production", "workflows/ship-order/enabled"))
      .send({ enabled: false })
      .expect(200);

    expect(answered).toEqual([
      acted("cancelled", true),
      acted("paused"),
      acted("pending"),
      acted("pending"),
    ]);
    expect(relaunched.body).toEqual({ id: NEW_RUN });
    expect(cut.body).toEqual({ slug: "ship-order", enabled: false });
    const bearer = `Bearer ${KEY}`;
    expect(asked).toEqual([
      ...["cancel", "pause", "resume", "retry", "relaunch"].map((action) => ({
        method: "POST",
        path: `/admin/v1/runs/${RUN_ID}/${action}`,
        authorization: bearer,
        body: {},
      })),
      {
        method: "PUT",
        path: "/admin/v1/workflows/ship-order/enabled",
        authorization: bearer,
        body: { enabled: false },
      },
    ]);
  });

  it("checks what it sends before the API is asked: 400, nothing sent", async () => {
    await api().post(actionOf("production", "runs/not-a-run/cancel")).expect(400);
    await api().put(actionOf("production", "workflows/ship-order/enabled")).send({}).expect(400);
    await api()
      .put(actionOf("production", "workflows/ship-order/enabled"))
      .send({ enabled: "no" })
      .expect(400);
    expect(asked).toEqual([]);
  });

  it.each([
    [404, "No run of a workflow of this app with this id"],
    [409, "The run is completed: it cannot be paused"],
  ])("relays a %i of the API with what it says", async (status, message) => {
    answers = {
      [`POST /admin/v1/runs/${RUN_ID}/pause`]: { status, body: { statusCode: status, message } },
    };

    const { body } = await api()
      .post(actionOf("production", `runs/${RUN_ID}/pause`))
      .expect(status);

    expect(body.message).toBe(message);
  });

  it("says to regenerate a project older than revision 10, without sending the action: 424", async () => {
    revision = 9;

    const { body } = await api()
      .post(actionOf("production", `runs/${RUN_ID}/cancel`))
      .expect(424);

    expect(body).toMatchObject({ problem: "outdated" });
    expect(asked).toEqual([]);
  });

  it("never calls Local, which the browser reads: 409", async () => {
    await api()
      .post(actionOf("local", `runs/${RUN_ID}/cancel`))
      .expect(409);
    expect(asked).toEqual([]);
  });

  it("refuses a web app, an application not deployed there, a project that is not there: 404", async () => {
    await api()
      .post(actionOf("production", `runs/${RUN_ID}/cancel`, siteId))
      .expect(404);
    await api()
      .post(actionOf("production", `runs/${RUN_ID}/cancel`, randomUUID()))
      .expect(404);
    await api()
      .post(
        `/projects/${randomUUID()}/environments/${environments.production}/applications/${applicationId}/runs/${RUN_ID}/cancel`,
      )
      .expect(404);
    expect(asked).toEqual([]);
  });
});

describe("the host of the remote of a project (ADR 0029)", () => {
  const HOST_TOKEN = "a-token-of-the-tests-5678";

  /** An answer of a host: JSON, with its headers. */
  const json = (body: unknown, headers: Record<string, string> = {}): HostAnswer => ({
    status: 200,
    headers: new Headers({ "content-type": "application/json", ...headers }),
    text: JSON.stringify(body),
  });

  const status = (code: number, text = ""): HostAnswer => ({
    status: code,
    headers: new Headers(),
    text,
  });

  /** What a route of a host answers to the headers it gets; an error, as a host out of reach. */
  type Route = HostAnswer | Error | ((headers: Record<string, string>) => HostAnswer);

  /** A host that cannot be reached, as undici says it. */
  const unreachable = () =>
    new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED 203.0.113.7:443") });

  const executor = new FakeExecutor();
  /** What each origin answers, by path: 404 for any other path, unreachable for another origin. */
  const hosts = new Map<string, Record<string, Route>>();
  const asked: { url: string; headers: Record<string, string> }[] = [];
  const client: Pick<HostClient, "get"> = {
    async get(url, headers) {
      asked.push({ url: url.href, headers });
      const routes = hosts.get(url.origin);
      if (routes === undefined) throw unreachable();
      const route = routes[url.pathname];
      if (route === undefined) return status(404, "Not Found");
      if (route instanceof Error) throw route;
      return typeof route === "function" ? route(headers) : route;
    },
  };
  let app: INestApplication;
  let db: Db;
  const api = () => request(app.getHttpServer());

  /** A project whose repository was made empty, then linked to a remote at `url`. */
  async function linked(url: string, token: string | null = HOST_TOKEN) {
    const { body } = await api()
      .post("/projects")
      .send({ name: "Boutique", applications: [{ slug: "shop", name: "Boutique", type: "api" }] })
      .expect(201);
    const id = body.id as string;
    await api()
      .put(`/projects/${id}/repository`)
      .send({ start: "empty", defaultBranch: "main" })
      .expect(201);
    executor.remotes.set(url, {
      defaultBranch: "main",
      branches: new Map(),
      token: token ?? undefined,
    });
    const remote = await api()
      .put(`/projects/${id}/repository/remote`)
      .send(token === null ? { url } : { url, token })
      .expect(200);
    return { id, host: remote.body.remote.host };
  }

  const choose = (id: string, host: string) =>
    api().put(`/projects/${id}/repository/host`).send({ host });

  beforeAll(async () => {
    app = await startApp({
      env: { ENVIRONMENT_KEYS_SECRET: SECRET },
      override: (builder) =>
        builder
          .overrideProvider(ExecutorClient)
          .useValue(executor)
          .overrideProvider(HostClient)
          .useValue(client),
    });
    db = app.get<Db>(DB);
  });

  beforeEach(async () => {
    executor.reset();
    hosts.clear();
    asked.length = 0;
    await db.delete(projectsTable);
  });

  afterAll(async () => {
    await db.delete(projectsTable);
    await app.close();
  });

  it("tells GitHub and GitLab by their address, without asking them", async () => {
    expect((await linked("https://github.com/team/shop.git")).host).toEqual({
      kind: "github",
      chosen: false,
    });
    expect((await linked("https://gitlab.com/team/shop.git")).host).toEqual({
      kind: "gitlab",
      chosen: false,
    });
    expect(asked).toEqual([]);
  });

  it("asks a server of its own what serves it, with the token as its API takes it", async () => {
    hosts.set("https://github.example.com", {
      "/api/v3/meta": json(
        { verifiable_password_authentication: true },
        {
          "x-github-enterprise-version": "3.17.0",
        },
      ),
    });
    hosts.set("https://gitlab.example.com", {
      "/api/v4/version": (headers) =>
        headers["private-token"] === HOST_TOKEN
          ? json({ version: "18.6.0", revision: "a1b2c3d4" })
          : status(401, '{"message":"401 Unauthorized"}'),
    });
    // Forgejo answers the version route of Gitea too.
    hosts.set("https://forgejo.example.com", {
      "/api/forgejo/v1/version": json({ version: "13.0.2+gitea-1.22.0" }),
      "/api/v1/version": json({ version: "1.22.0" }),
    });
    hosts.set("https://gitea.example.com", { "/api/v1/version": json({ version: "1.25.1" }) });

    const kinds = [];
    for (const name of ["github", "gitlab", "forgejo", "gitea"]) {
      kinds.push((await linked(`https://${name}.example.com/team/shop.git`)).host);
    }

    expect(kinds).toEqual(
      ["github", "gitlab", "forgejo", "gitea"].map((kind) => ({ kind, chosen: false })),
    );
    // Each route got the token as its own host takes it, from the server of the remote alone.
    for (const { url, headers } of asked) {
      const { origin, pathname } = new URL(url);
      expect(origin).toMatch(/^https:\/\/(github|gitlab|forgejo|gitea)\.example\.com$/);
      expect(headers).toEqual(
        pathname === "/api/v3/meta"
          ? { authorization: `Bearer ${HOST_TOKEN}` }
          : pathname === "/api/v4/version"
            ? { "private-token": HOST_TOKEN }
            : { authorization: `token ${HOST_TOKEN}` },
      );
    }
  });

  it("takes a server that answers none of them for a git server with no interface", async () => {
    // Every route 404, a page instead of JSON, a redirect to sign in: none says what it is.
    hosts.set("https://git.example.com", {});
    hosts.set("https://pages.example.com", {
      "/api/v1/version": { status: 200, headers: new Headers(), text: "<html>Bienvenue</html>" },
      "/api/v4/version": {
        status: 302,
        headers: new Headers({ location: "https://pages.example.com/login" }),
        text: "",
      },
      "/api/forgejo/v1/version": { status: 200, headers: new Headers(), text: null },
    });

    expect((await linked("https://git.example.com/team/shop.git")).host).toEqual({
      kind: "git",
      chosen: false,
    });
    expect((await linked("https://pages.example.com/team/shop.git")).host).toEqual({
      kind: "git",
      chosen: false,
    });
  });

  it("leaves a host it cannot reach not recognized, and tells why when asked again", async () => {
    const { id, host } = await linked("https://far.example.com/team/shop.git");
    expect(host).toBeNull();

    const refused = await choose(id, "auto").expect(424);
    expect(refused.body.problem).toBe("remote_unreachable");
    expect(refused.body.message).toContain("https://far.example.com");
    expect(refused.body.message).toContain("ECONNREFUSED");

    // One route out of reach and the others 404: not taken for a git server either.
    hosts.set("https://far.example.com", { "/api/v4/version": unreachable() });
    await choose(id, "auto").expect(424);
    const still = await api().get(`/projects/${id}/repository`).expect(200);
    expect(still.body.remote.host).toBeNull();

    hosts.set("https://far.example.com", { "/api/v1/version": json({ version: "1.25.1" }) });
    const { body } = await choose(id, "auto").expect(200);
    expect(body.remote.host).toEqual({ kind: "gitea", chosen: false });
  });

  it("keeps a host chosen by hand, which a new token does not change, until it is recognized again", async () => {
    hosts.set("https://code.example.com", {
      "/api/v4/version": (headers) =>
        headers["private-token"] === undefined
          ? status(401, '{"message":"401 Unauthorized"}')
          : json({ version: "18.6.0", revision: "a1b2c3d4" }),
    });
    // GitLab tells what it is to a token only: without one, a git server.
    const { id, host } = await linked("https://code.example.com/team/shop.git", null);
    expect(host).toEqual({ kind: "git", chosen: false });
    executor.remotes.get("https://code.example.com/team/shop.git")!.token = HOST_TOKEN;
    const replaced = await api()
      .put(`/projects/${id}/repository/token`)
      .send({ token: HOST_TOKEN })
      .expect(200);
    expect(replaced.body.remote.host).toEqual({ kind: "gitlab", chosen: false });

    const chosen = await choose(id, "forgejo").expect(200);
    expect(chosen.body.remote.host).toEqual({ kind: "forgejo", chosen: true });
    asked.length = 0;
    const again = await api()
      .put(`/projects/${id}/repository/token`)
      .send({ token: HOST_TOKEN })
      .expect(200);
    expect(again.body.remote.host).toEqual({ kind: "forgejo", chosen: true });
    expect(asked).toEqual([]);

    // A recognition that fails leaves the choice as it was.
    hosts.delete("https://code.example.com");
    await choose(id, "auto").expect(424);
    const kept = await api().get(`/projects/${id}/repository`).expect(200);
    expect(kept.body.remote.host).toEqual({ kind: "forgejo", chosen: true });

    hosts.set("https://code.example.com", {
      "/api/v4/version": json({ version: "18.6.0", revision: "a1b2c3d4" }),
    });
    const recognized = await choose(id, "auto").expect(200);
    expect(recognized.body.remote.host).toEqual({ kind: "gitlab", chosen: false });
  });

  it("refuses a host for a project without a remote or a repository, and a host it does not know", async () => {
    const { body } = await api()
      .post("/projects")
      .send({ name: "Boutique", applications: [{ slug: "shop", name: "Boutique", type: "api" }] })
      .expect(201);
    const id = body.id as string;
    expect((await choose(id, "gitlab").expect(404)).body.problem).toBe("not_found");
    await api()
      .put(`/projects/${id}/repository`)
      .send({ start: "empty", defaultBranch: "main" })
      .expect(201);
    expect((await choose(id, "gitlab").expect(409)).body.problem).toBe("no_remote");
    const local = await api().get(`/projects/${id}/repository`).expect(200);
    expect(local.body.remote).toBeNull();

    const remote = await linked("https://github.com/team/shop.git");
    await choose(remote.id, "bitbucket").expect(400);
    await choose(remote.id, "").expect(400);
    await api().put(`/projects/${remote.id}/repository/host`).send({}).expect(400);
  });
});

describe("the merge requests a project keeps (ADR 0029)", () => {
  const executor = new FakeExecutor();
  /** Its servers answer none of the routes of a host (a git server), or none at all. */
  let reachable = true;
  /** What is asked of a host chosen by hand, which has no pull request. */
  const sent: string[] = [];
  const hosts: Pick<HostClient, "get" | "send"> = {
    async get(url) {
      if (!reachable) {
        throw new TypeError("fetch failed", {
          cause: new Error(`connect ECONNREFUSED ${url.host}`),
        });
      }
      return { status: 404, headers: new Headers(), text: "Not Found" };
    },
    async send(method, url) {
      sent.push(`${method} ${url.href}`);
      const list = url.pathname.endsWith("/pulls");
      return { status: list ? 200 : 404, headers: new Headers(), text: list ? "[]" : "{}" };
    },
  };
  let app: INestApplication;
  let db: Db;
  const api = () => request(app.getHttpServer());
  const ada = { name: "Ada", email: "ada@example.com" };
  const grace = { name: "Grace", email: "grace@example.com" };

  /** A project whose repository starts on `main`, with `dev` at its head; linked to `remote` if given. */
  async function project(remote?: string) {
    const { body } = await api()
      .post("/projects")
      .send({ name: "Boutique", applications: [{ slug: "shop", name: "Boutique", type: "api" }] })
      .expect(201);
    const id = body.id as string;
    await api()
      .put(`/projects/${id}/repository`)
      .send({ start: "empty", defaultBranch: "main" })
      .expect(201);
    if (remote !== undefined) {
      executor.remotes.set(remote, { defaultBranch: "main", branches: new Map() });
      await api().put(`/projects/${id}/repository/remote`).send({ url: remote }).expect(200);
    }
    // Dev runs `dev`: the tool makes it with the repository, at the head of `main`.
    expect(head(id, "dev")).toBe(head(id, "main"));
    return id;
  }

  const head = (id: string, branch: string) =>
    executor.workspaces.get(id)!.branches.get(branch) ?? null;

  /** A commit of `files` on `branch`, as a commit of the console makes it. */
  async function change(
    id: string,
    branch: string,
    files: Record<string, string>,
    message: string,
  ) {
    return executor.commit(id, {
      branch,
      parent: head(id, branch),
      message,
      author: ada,
      changes: Object.entries(files).map(([path, content]) => ({ path, content })),
    });
  }

  const open = (id: string, source: string, target: string, title = `${source} vers ${target}`) =>
    api().post(`/projects/${id}/merge-requests`).send({ title, source, target, author: ada });

  /** Merges request `number` on the heads its branches have now, or on those given. */
  async function merge(
    id: string,
    number: number,
    expected?: { source: string | null; target: string | null },
  ) {
    const { body } = await api().get(`/projects/${id}/merge-requests/${number}`).expect(200);
    const heads = expected ?? { source: head(id, body.source), target: head(id, body.target) };
    return api()
      .post(`/projects/${id}/merge-requests/${number}/merge`)
      .send({ expected: heads, author: grace });
  }

  /** The body of an answer, once its status is the one expected. */
  function answered(response: Awaited<ReturnType<typeof merge>>, status: number) {
    expect(response.status, JSON.stringify(response.body)).toBe(status);
    // oxlint-disable-next-line typescript/no-explicit-any -- a body as the tests read it
    return response.body as Record<string, any>;
  }

  beforeAll(async () => {
    app = await startApp({
      env: { ENVIRONMENT_KEYS_SECRET: SECRET },
      override: (builder) =>
        builder
          .overrideProvider(ExecutorClient)
          .useValue(executor)
          .overrideProvider(HostClient)
          .useValue(hosts),
    });
    db = app.get<Db>(DB);
  });

  beforeEach(async () => {
    executor.reset();
    reachable = true;
    await db.delete(projectsTable);
  });

  afterAll(async () => {
    await db.delete(projectsTable);
    await app.close();
  });

  it("opens requests numbered in their project, and lists the open ones first", async () => {
    const id = await project();
    const first = await open(id, "dev", "main", "Livrer la boutique").expect(201);
    expect(first.body).toEqual({
      number: 1,
      title: "Livrer la boutique",
      source: "dev",
      target: "main",
      state: "open",
      author: ada,
      createdAt: expect.any(String),
      mergedAt: null,
      closedAt: null,
      merge: null,
    });
    await open(id, "dev", "staging").expect(201);
    const closed = await api().post(`/projects/${id}/merge-requests/1/close`).expect(200);
    expect(closed.body).toMatchObject({ number: 1, state: "closed", closedAt: expect.any(String) });
    await executor.createBranch(id, { name: "panier", from: "dev" });
    await open(id, "panier", "dev").expect(201);

    const { body } = await api().get(`/projects/${id}/merge-requests`).expect(200);
    expect(
      body.requests.map((one: { number: number; state: string }) => [one.number, one.state]),
    ).toEqual([
      [3, "open"],
      [2, "open"],
      [1, "closed"],
    ]);
    // A second request on the same two branches, once the first is closed.
    expect((await open(id, "dev", "main").expect(201)).body.number).toBe(4);
    // Each project counts its own.
    const other = await project();
    expect((await open(other, "dev", "main").expect(201)).body.number).toBe(1);
  });

  it("compares its two branches as they are now", async () => {
    const id = await project();
    await change(
      id,
      "dev",
      { "apps/shop/src/cart.ts": "export const cart = [];\n" },
      "feat: panier",
    );
    await open(id, "dev", "main").expect(201);

    const { body } = await api().get(`/projects/${id}/merge-requests/1/comparison`).expect(200);
    expect(body).toMatchObject({
      source: { name: "dev", head: head(id, "dev") },
      target: { name: "main", head: head(id, "main") },
      base: head(id, "main"),
      state: "fast_forward",
      conflicts: [],
      commits: { total: 1, items: [{ subject: "feat: panier", author: ada }] },
      files: { total: 1, items: [{ path: "apps/shop/src/cart.ts", status: "added" }] },
      migrations: [],
    });
    await change(
      id,
      "dev",
      { "apps/shop/src/order.ts": "export const order = 1;\n" },
      "feat: commande",
    );
    const again = await api().get(`/projects/${id}/merge-requests/1/comparison`).expect(200);
    expect(again.body.commits.total).toBe(2);
  });

  // Merged into staging, the code read a column no migration made (test of 2026-12-16, N1).
  describe("of a branch whose tables changed without their migration (N1)", () => {
    const ON_DEV = { "packages/db/src/tables/orders.ts": "export const orders = 1;\n" };
    /** A project, the first migration of its repository asked already. */
    const ready = async () => {
      const id = await project();
      executor.migrations.length = 0;
      return id;
    };
    const started = () => executor.migrations.map(({ branch }) => branch);

    it("says it, and refuses the merge into the branch of a protected environment", async () => {
      const id = await ready();
      await change(id, "dev", ON_DEV, "feat: commandes");
      await open(id, "dev", "main").expect(201);
      executor.unwritten.set("dev", "failed");
      const { body } = await api().get(`/projects/${id}/merge-requests/1/comparison`).expect(200);
      expect(body.unwritten).toBe("failed");

      const before = head(id, "main");
      const refused = answered(await merge(id, 1), 409);
      expect(refused).toMatchObject({ problem: "migration_unwritten" });
      expect(refused.message).toMatch(/Production is protected/);
      expect(head(id, "main")).toBe(before);
      const still = await api().get(`/projects/${id}/merge-requests/1`).expect(200);
      expect(still.body.state).toBe("open");

      // The answer given, its migration is on the branch: nothing is in the way any more.
      executor.unwritten.clear();
      expect(answered(await merge(id, 1), 200).state).toBe("merged");
      expect(started()).toEqual([]);
    });

    it("merges it elsewhere, and has the migration written there before its checks and Dev", async () => {
      const id = await ready();
      await executor.createBranch(id, { name: "feature", from: "dev" });
      await change(id, "feature", ON_DEV, "feat: commandes");
      await open(id, "feature", "dev").expect(201);
      executor.unwritten.set("feature", "failed");
      executor.calls.length = 0;

      expect(answered(await merge(id, 1), 200).state).toBe("merged");
      expect(started()).toEqual(["dev"]);
      await vi.waitFor(() => {
        const asked = executor.calls.map(({ action }) => action);
        expect(asked).toContain("startChecks");
        expect(asked.indexOf("startMigrations")).toBeLessThan(asked.indexOf("startChecks"));
      });
    });

    it("waits while the migration is being written, wherever it goes", async () => {
      const id = await project();
      await executor.createBranch(id, { name: "feature", from: "dev" });
      await change(id, "feature", ON_DEV, "feat: commandes");
      await open(id, "feature", "dev").expect(201);
      executor.unwritten.set("feature", "writing");
      const before = head(id, "dev");
      expect(answered(await merge(id, 1), 409)).toMatchObject({ problem: "migration_writing" });
      expect(head(id, "dev")).toBe(before);
    });

    it("does not make the branch of a protected environment from it, as a first promotion would", async () => {
      const id = await project();
      await change(id, "dev", ON_DEV, "feat: commandes");
      executor.unwritten.set("dev", "failed");
      const make = (name: string) =>
        api().post(`/projects/${id}/repository/branches`).send({ name, from: "dev" });
      expect(head(id, "staging")).toBeNull();
      expect((await make("staging").expect(409)).body.problem).toBe("migration_unwritten");
      expect(head(id, "staging")).toBeNull();
      await make("feature").expect(201);
      executor.unwritten.clear();
      await make("staging").expect(201);
    });
  });

  // A merged request compared its branches as they are: both have it all (test of 2026-12-15, K28).
  it("keeps what a merged request brought, whatever its branches became (K28)", async () => {
    const id = await project();
    await change(id, "dev", { "a.ts": "a\n" }, "feat: a");
    const before = { source: head(id, "dev"), target: head(id, "main") };
    await open(id, "dev", "main").expect(201);
    answered(await merge(id, 1), 200);
    await change(id, "dev", { "b.ts": "b\n" }, "feat: b");

    const compared = () => api().get(`/projects/${id}/merge-requests/1/comparison`);
    expect((await compared().expect(200)).body).toMatchObject({
      source: { name: "dev", head: before.source },
      target: { name: "main", head: before.target },
      state: "fast_forward",
      commits: { total: 1, items: [{ subject: "feat: a" }] },
      files: { total: 1, items: [{ path: "a.ts", status: "added" }] },
    });

    // Into a branch it made: from nothing.
    await open(id, "dev", "staging").expect(201);
    answered(await merge(id, 2), 200);
    const created = await api().get(`/projects/${id}/merge-requests/2/comparison`).expect(200);
    expect(created.body).toMatchObject({
      target: { name: "staging", head: null },
      state: "absent",
    });

    // Merged before the commits were kept: said, never guessed.
    await db
      .update(mergeRequestsTable)
      .set({ mergedSource: null, mergedTarget: null })
      .where(and(eq(mergeRequestsTable.projectId, id), eq(mergeRequestsTable.number, 1)));
    expect((await compared().expect(409)).body).toMatchObject({ problem: "merge_not_kept" });
  });

  it("fast-forwards the target, then checks it", async () => {
    const id = await project();
    await change(id, "dev", { "a.ts": "a\n" }, "feat: a");
    await open(id, "dev", "main").expect(201);
    const devHead = head(id, "dev");

    const body = answered(await merge(id, 1), 200);

    expect(body).toMatchObject({
      number: 1,
      state: "merged",
      mergedAt: expect.any(String),
      merge: { by: grace, commit: devHead, method: "fast_forward" },
    });
    expect(head(id, "main")).toBe(devHead);
    await vi.waitFor(() =>
      expect(executor.checks).toContainEqual({ projectId: id, branch: "main" }),
    );
    const listed = await api().get(`/projects/${id}/merge-requests/1`).expect(200);
    expect(listed.body).toEqual(body);
  });

  it("deploys Dev again when a merge moves the branch it runs, as a commit does", async () => {
    const deploys = (id: string) =>
      executor.calls.filter((call) => call.action === "deployDev" && call.projectId === id).length;
    const id = await project();
    // The repository made, Dev deploys `dev` a first time.
    await vi.waitFor(() => expect(deploys(id)).toBe(1));
    await open(id, "dev", "main").expect(201);
    await change(id, "dev", { "a.ts": "a\n" }, "feat: a");
    answered(await merge(id, 1), 200);
    await executor.createBranch(id, { name: "panier", from: "dev" });
    await change(id, "panier", { "b.ts": "b\n" }, "feat: panier");
    await open(id, "panier", "dev").expect(201);

    answered(await merge(id, 2), 200);

    // Only the merge into `dev` deployed it: `main` is not the branch of Dev.
    await vi.waitFor(() => expect(deploys(id)).toBe(2));
    await vi.waitFor(() =>
      expect(executor.checks.map((check) => check.branch)).toEqual(["main", "dev"]),
    );
  });

  it("makes a merge commit by the person who merges when the target moved, with both changes", async () => {
    const id = await project();
    await change(id, "dev", { "a.ts": "a on dev\n" }, "feat: a");
    await change(id, "main", { "b.ts": "b on main\n" }, "fix: b");
    await open(id, "dev", "main", "Livrer a").expect(201);
    const before = { dev: head(id, "dev"), main: head(id, "main") };

    const body = answered(await merge(id, 1), 200);

    expect(body.merge).toMatchObject({ by: grace, method: "merge_commit" });
    expect(body.merge.commit).not.toBe(before.dev);
    expect(head(id, "main")).toBe(body.merge.commit);
    expect(head(id, "dev")).toBe(before.dev);
    expect(executor.merges).toEqual([
      expect.objectContaining({
        source: "dev",
        target: "main",
        expected: { source: before.dev, target: before.main },
        // As git names a merge, which the conventions of commit titles leave alone.
        message: "Merge branch 'dev' into main\n\nLivrer a\n",
        author: grace,
      }),
    ]);
    const files = await executor.fileList(id, "main");
    expect(files.paths).toEqual(expect.arrayContaining(["a.ts", "b.ts"]));
  });

  it("creates an absent target at the source's commit", async () => {
    const id = await project();
    await change(id, "dev", { "a.ts": "a\n" }, "feat: a");
    await open(id, "dev", "staging").expect(201);
    const compared = await api().get(`/projects/${id}/merge-requests/1/comparison`).expect(200);
    expect(compared.body).toMatchObject({
      state: "absent",
      target: { name: "staging", head: null },
    });

    const body = answered(await merge(id, 1), 200);

    expect(body.merge).toMatchObject({ method: "created", commit: head(id, "dev") });
    expect(head(id, "staging")).toBe(head(id, "dev"));
  });

  it("refuses a conflict, a merge with nothing to bring, and branches that moved, and writes nothing", async () => {
    const id = await project();
    await change(id, "dev", { "a.ts": "a on dev\n" }, "feat: a");
    await change(id, "main", { "a.ts": "a on main\n" }, "fix: a");
    await open(id, "dev", "main").expect(201);
    const main = head(id, "main");

    const conflict = answered(await merge(id, 1), 409);
    expect(conflict).toMatchObject({ problem: "merge_conflict", paths: ["a.ts"] });
    expect(head(id, "main")).toBe(main);
    const still = await api().get(`/projects/${id}/merge-requests/1`).expect(200);
    expect(still.body).toMatchObject({ state: "open", merge: null });

    // The page read the heads before a commit: refused, and read again.
    await open(id, "main", "dev").expect(201);
    const stale = { source: head(id, "main"), target: head(id, "dev") };
    await change(id, "dev", { "c.ts": "c\n" }, "feat: c");
    expect(answered(await merge(id, 2, stale), 409).problem).toBe("branch_moved");

    // A target that has every commit of its source.
    await executor.createBranch(id, { name: "copie", from: "dev" });
    await open(id, "copie", "dev").expect(201);
    expect(answered(await merge(id, 3), 409).problem).toBe("up_to_date");
  });

  it("refuses what is not a request, a branch or an open one", async () => {
    const id = await project();
    await open(id, "dev", "dev").expect(400);
    await open(id, "dev", "-main").expect(400);
    await open(id, "dev", "main", "  ").expect(400);
    await api()
      .post(`/projects/${id}/merge-requests`)
      .send({ title: "Sans auteur", source: "dev", target: "main" })
      .expect(400);
    expect((await open(id, "nope", "main").expect(404)).body.problem).toBe("not_found");

    await open(id, "dev", "main").expect(201);
    const twice = await open(id, "dev", "main").expect(409);
    expect(twice.body).toMatchObject({ problem: "merge_request_exists" });
    expect(twice.body.message).toContain("#1");

    await api().get(`/projects/${id}/merge-requests/2`).expect(404);
    await api().get(`/projects/${id}/merge-requests/0`).expect(400);
    await api().get(`/projects/${id}/merge-requests/un`).expect(400);
    await api().post(`/projects/${id}/merge-requests/2/merge`).send({}).expect(400);

    await change(id, "dev", { "a.ts": "a\n" }, "feat: a");
    answered(await merge(id, 1), 200);
    expect(answered(await merge(id, 1), 409).problem).toBe("merge_request_closed");
    const closing = await api().post(`/projects/${id}/merge-requests/1/close`).expect(409);
    expect(closing.body).toMatchObject({ problem: "merge_request_closed" });
    expect(closing.body.message).toContain("merged");

    // A project without a repository, and one that is not there.
    const { body } = await api()
      .post("/projects")
      .send({ name: "Vide", applications: [{ slug: "shop", name: "Boutique", type: "api" }] })
      .expect(201);
    await api().get(`/projects/${body.id}/merge-requests`).expect(404);
    await api().get(`/projects/${randomUUID()}/merge-requests`).expect(404);
  });

  it("says whether the migrations of an open request apply once merged (K29)", async () => {
    const id = await project();
    await change(id, "dev", { "a.ts": "a\n" }, "feat: a");
    await open(id, "dev", "main").expect(201);
    const check = () => api().get(`/projects/${id}/merge-requests/1/migration-check`);

    const failed: MigrationCheck = {
      state: "failed",
      on: "target",
      path: "packages/db/migrations/20261203080000_b/migration.sql",
      message: 'column "note" of relation "customers" already exists',
    };
    executor.migrationCheck = failed;
    expect((await check().expect(200)).body).toEqual(failed);
    expect(executor.replayed).toEqual([{ source: "dev", target: "main" }]);

    // An executor with no Postgres for Dev: said, and the merge still goes.
    executor.devUnavailable = true;
    expect((await check().expect(503)).body.problem).toBe("dev_unavailable");
    answered(await merge(id, 1), 200);
    expect((await check().expect(409)).body.problem).toBe("merge_request_closed");
    await api().get(`/projects/${id}/merge-requests/2/migration-check`).expect(404);
  });

  describe("settling the conflicts of a request (K27)", () => {
    const conflicts = (id: string) => `/projects/${id}/merge-requests/1/conflicts`;

    /** `dev` and `main`, which changed `a.ts` and a table each on its side, and their request. */
    async function apart() {
      const id = await project();
      await change(id, "dev", { "a.ts": "a on dev\n", [TABLE]: "dev\n" }, "feat: a");
      await change(id, "main", { "a.ts": "a on main\n", [TABLE]: "main\n" }, "fix: a");
      await open(id, "dev", "main").expect(201);
      return id;
    }
    const TABLE = "packages/db/src/tables/orders.ts";
    const heads = (id: string) => ({ source: head(id, "dev"), target: head(id, "main") });

    it("gives the files and both texts, then commits the choices on the source, checked as any commit", async () => {
      const id = await apart();
      const { body } = await api().get(conflicts(id)).expect(200);
      expect(body).toEqual({
        source: { name: "dev", head: head(id, "dev") },
        target: { name: "main", head: head(id, "main") },
        files: ["a.ts", TABLE].map((path) => ({
          path,
          base: "absent",
          source: "text",
          target: "text",
          settles: true,
          revision: expect.any(String),
        })),
      });
      const file = await api()
        .get(`${conflicts(id)}/file`)
        .query({ path: "a.ts" })
        .expect(200);
      expect(file.body).toMatchObject({ source: "a on dev\n", target: "a on main\n", base: null });
      await api()
        .get(`${conflicts(id)}/file`)
        .query({ path: "b.ts" })
        .expect(404);
      await api()
        .get(`${conflicts(id)}/file`)
        .expect(400);

      const before = heads(id);
      const files = [
        { path: "a.ts", content: "a on both\n" },
        { path: TABLE, keep: "target" },
      ];
      const resolved = await api()
        .post(conflicts(id))
        .send({ expected: before, author: grace, files })
        .expect(201);
      expect(resolved.body).toEqual({ branch: "dev", commit: head(id, "dev") });
      expect(head(id, "main")).toBe(before.target);
      expect((await executor.file(id, "dev", "a.ts")).content).toBe("a on both\n");

      const compared = await api().get(`/projects/${id}/merge-requests/1/comparison`).expect(200);
      expect(compared.body).toMatchObject({ state: "fast_forward", conflicts: [] });
      expect(compared.body.commits.items[0]).toMatchObject({
        subject: "Merge branch 'main' into dev",
        author: grace,
      });
      // A table among them: its migration, then the checks of the commit.
      const written = executor.migrations.filter((migration) => migration.branch === "dev");
      expect(written).toMatchObject([{ projectId: id, branch: "dev" }]);
      await vi.waitFor(() => {
        expect(executor.checks).toContainEqual({ projectId: id, branch: "dev" });
      });
      answered(await merge(id, 1), 200);
      expect(head(id, "main")).toBe(resolved.body.commit);
      await api().get(conflicts(id)).expect(409);
    });

    it("refuses a file left out, git's marks left in a text, a branch that moved, and a body that says both", async () => {
      const id = await apart();
      const send = (files: unknown[], expected = heads(id)) =>
        api().post(conflicts(id)).send({ expected, author: grace, files });
      const table = { path: TABLE, keep: "source" };
      const left = await send([table]).expect(409);
      expect(left.body).toMatchObject({ problem: "merge_conflict", paths: ["a.ts"] });
      const { body } = await api()
        .get(`${conflicts(id)}/file`)
        .query({ path: "a.ts" })
        .expect(200);
      const marked = await send([table, { path: "a.ts", content: body.merged }]).expect(409);
      expect(marked.body).toMatchObject({ problem: "merge_conflict", paths: ["a.ts"] });
      await send([]).expect(400);
      await send([table, { path: "a.ts", keep: "source", content: "a\n" }]).expect(400);
      await send([table, { path: "../a.ts", keep: "source" }]).expect(400);

      const before = heads(id);
      const revisions = async () =>
        (await api().get(conflicts(id)).expect(200)).body.files.map(
          (one: { revision: string }) => one.revision,
        );
      const read = await revisions();
      const dev = await change(id, "dev", { "b.ts": "b\n" }, "feat: b");
      // Another file: what is in conflict is as it was read.
      expect(await revisions()).toEqual(read);
      const all = [table, { path: "a.ts", keep: "source" }];
      expect((await send(all, before).expect(409)).body.problem).toBe("branch_moved");
      expect(head(id, "dev")).toBe(dev.commit);
      expect(executor.migrations.filter((migration) => migration.branch === "dev")).toEqual([]);
    });

    it("refuses the branch of a protected environment, which takes a request only", async () => {
      const id = await apart();
      await db
        .update(environmentsTable)
        .set({ protected: true })
        .where(and(eq(environmentsTable.projectId, id), eq(environmentsTable.branch, "dev")));
      // Read all the same: what is in conflict, and why it is settled elsewhere.
      await api().get(conflicts(id)).expect(200);
      const { body } = await api()
        .post(conflicts(id))
        .send({
          expected: heads(id),
          author: grace,
          files: [
            { path: "a.ts", keep: "source" },
            { path: TABLE, keep: "source" },
          ],
        })
        .expect(409);
      expect(body.problem).toBe("branch_protected");
    });
  });

  describe("deleting a branch (K32)", () => {
    const preview = (id: string, branch: string) =>
      api().get(`/projects/${id}/repository/branches/deletion`).query({ branch });

    const remove = (id: string, name: string, more: object = {}) =>
      api()
        .post(`/projects/${id}/repository/branches/delete`)
        .send({ name, expected: head(id, name), ...more });

    it("deletes a merged branch, after saying it loses nothing", async () => {
      const id = await project();
      await executor.createBranch(id, { name: "panier", from: "dev" });
      await change(id, "panier", { "a.ts": "a\n" }, "feat: panier");
      await open(id, "panier", "dev").expect(201);
      answered(await merge(id, 1), 200);
      const at = head(id, "panier");

      expect((await preview(id, "panier").expect(200)).body).toEqual({
        branch: "panier",
        head: at,
        commits: { total: 0, items: [] },
        drafts: 0,
        requests: [],
      });
      expect((await remove(id, "panier").expect(200)).body).toEqual({
        name: "panier",
        head: at,
        pushed: false,
      });
      expect(head(id, "panier")).toBeNull();
      // What the request brought is still read, at the commits it kept.
      await api().get(`/projects/${id}/merge-requests/1/comparison`).expect(200);
    });

    it("says the commits and the drafts a branch alone has, and deletes it only when told so", async () => {
      const id = await project();
      await executor.createBranch(id, { name: "essai", from: "dev" });
      await change(id, "essai", { "a.ts": "a\n" }, "feat: essai");
      await api()
        .put(`/projects/${id}/repository/drafts`)
        .send({
          branch: "essai",
          path: "notes.md",
          content: "notes\n",
          base: head(id, "essai"),
          baseSha: null,
        })
        .expect(200);

      expect((await preview(id, "essai").expect(200)).body).toMatchObject({
        commits: { total: 1, items: [{ subject: "feat: essai", author: ada }] },
        drafts: 1,
      });
      expect((await remove(id, "essai").expect(409)).body.problem).toBe("branch_not_merged");
      expect(head(id, "essai")).not.toBeNull();
      await remove(id, "essai", { unmerged: true }).expect(200);
      // Its drafts wait for another branch, as those of any branch that is gone.
      const gone = await api().get(`/projects/${id}/repository/drafts/gone`).expect(200);
      expect(gone.body.branches).toMatchObject([{ branch: "essai", files: 1 }]);
    });

    it("keeps the branch of an environment, the default one, and one an open request uses", async () => {
      const id = await project();
      // Dev follows `dev`, protected or not.
      expect((await remove(id, "dev").expect(409)).body).toMatchObject({
        problem: "branch_of_environment",
      });
      await saveFixed(api, id, { name: "Production", branch: null, protected: false });
      expect((await remove(id, "main").expect(409)).body.problem).toBe("default_branch");
      await executor.createBranch(id, { name: "panier", from: "dev" });
      await change(id, "panier", { "a.ts": "a\n" }, "feat: panier");
      await executor.createBranch(id, { name: "lot", from: "dev" });
      await open(id, "panier", "lot").expect(201);

      expect((await preview(id, "panier").expect(200)).body.requests).toEqual([1]);
      expect((await preview(id, "lot").expect(200)).body.requests).toEqual([1]);
      for (const name of ["panier", "lot"]) {
        const { body } = await remove(id, name, { unmerged: true }).expect(409);
        expect(body.problem).toBe("branch_in_request");
        expect(body.message).toContain("#1");
      }
      await api().post(`/projects/${id}/merge-requests/1/close`).expect(200);
      await remove(id, "panier", { unmerged: true }).expect(200);
      expect([...executor.workspaces.get(id)!.branches.keys()]).not.toContain("panier");
    });

    it("refuses a branch that moved or is not there, and a name git would read otherwise", async () => {
      const id = await project();
      await executor.createBranch(id, { name: "essai", from: "dev" });
      const before = head(id, "essai");
      await change(id, "essai", { "a.ts": "a\n" }, "feat: essai");

      const stale = await remove(id, "essai", { expected: before, unmerged: true }).expect(409);
      expect(stale.body.problem).toBe("branch_moved");
      await remove(id, "absente", { expected: before }).expect(404);
      await preview(id, "absente").expect(404);
      await remove(id, "-x", { expected: before }).expect(400);
      await preview(id, "-x").expect(400);
      await api()
        .post(`/projects/${id}/repository/branches/delete`)
        .send({ name: "essai" })
        .expect(400);
    });

    it("deletes it on the remote too, and takes the remote's branches when it refuses", async () => {
      const url = "https://git.example.com/team/branches.git";
      const id = await project(url);
      const remote = executor.remotes.get(url)!;
      for (const name of ["fini", "bouge"]) {
        await api()
          .post(`/projects/${id}/repository/branches`)
          .send({ name, from: "dev" })
          .expect(201);
      }

      expect((await remove(id, "fini").expect(200)).body.pushed).toBe(true);
      expect(remote.branches.has("fini")).toBe(false);

      // Deleted there meanwhile, by someone else.
      remote.branches.delete("bouge");
      expect((await remove(id, "bouge").expect(409)).body.problem).toBe("remote_moved");
      expect(head(id, "bouge")).toBeNull();
    });
  });

  it("lets one of two merges at once through, and numbers requests opened at once apart", async () => {
    const id = await project();
    await change(id, "dev", { "a.ts": "a\n" }, "feat: a");
    await change(id, "main", { "b.ts": "b\n" }, "fix: b");
    await open(id, "dev", "main").expect(201);

    const answers = await Promise.all([merge(id, 1), merge(id, 1)]);
    expect(answers.map((answer) => answer.status).sort((a, b) => a - b)).toEqual([200, 409]);
    expect(executor.merges).toHaveLength(1);

    await executor.createBranch(id, { name: "panier", from: "dev" });
    await executor.createBranch(id, { name: "compte", from: "dev" });
    const opened = await Promise.all([
      open(id, "panier", "dev"),
      open(id, "compte", "dev"),
      open(id, "panier", "dev"),
    ]);
    const statuses = opened.map((answer) => answer.status).sort((a, b) => a - b);
    expect(statuses).toEqual([201, 201, 409]);
    const numbers = opened.flatMap((answer) => (answer.status === 201 ? [answer.body.number] : []));
    expect(numbers.toSorted((a, b) => a - b)).toEqual([2, 3]);
  });

  describe("the code of the tool in a project, brought up to date (K2)", () => {
    const ENGINE = "packages/workflow/src/engine.ts";
    const TABLE = "packages/workflow/src/tables/runs.ts";
    const README = "README.md";

    const read = async (id: string, branch = "main") => {
      const { body } = await api()
        .get(`/projects/${id}/repository/tool-code`)
        .query({ branch })
        .expect(200);
      return body as ToolCode;
    };
    const update = (id: string, code: ToolCode, files: object[] = []) =>
      api()
        .post(`/projects/${id}/repository/tool-code`)
        .send({ branch: code.branch, head: code.head, ...code.merge, files, author: grace });

    /** What an older tool wrote in the starter of a project, where it differs from today's. */
    function older(id: string, files: Record<string, string | null>) {
      const tree = executor.workspaces.get(id)!.trees.get(head(id, "main")!)!;
      for (const [path, content] of Object.entries(files)) {
        if (content === null) tree.delete(path);
        else tree.set(path, content);
      }
    }
    const textOf = async (id: string, branch: string, path: string) =>
      (await executor.file(id, branch, path)).content;

    it("knows the code of the tool in a project made when it wrote its commits in French", async () => {
      const id = await project();
      const starter = executor.history.get(head(id, "main")!)!;
      expect(starter.subject).toBe("chore: starter monorepo");
      starter.subject = "chore: monorepo de départ";
      expect(await read(id)).toMatchObject({ state: "up_to_date" });
    });

    it("finds nothing to take in a project the tool just made, nor in an application it just added", async () => {
      const id = await project();
      expect(await read(id)).toEqual({
        state: "up_to_date",
        branch: "main",
        head: head(id, "main"),
        merge: null,
        files: { total: 0, items: [] },
        conflicts: [],
        request: null,
      });

      const { body } = await api()
        .post(`/projects/${id}/applications`)
        .send({ slug: "compta", name: "Comptabilité", type: "api", port: 3007, branch: "dev" })
        .expect(201);
      const drafts = await Promise.all(
        (body.files as string[]).map(async (path) => {
          const draft = await api()
            .get(`/projects/${id}/repository/drafts/file`)
            .query({ branch: "dev", path });
          return [path, draft.body.content as string] as const;
        }),
      );
      // A folder a developer made, which the tool does not write.
      const own = { "apps/site/package.json": '{ "name": "site" }\n' };
      await change(id, "dev", { ...Object.fromEntries(drafts), ...own }, "feat: compta");
      expect(await read(id, "dev")).toMatchObject({ state: "up_to_date", conflicts: [] });
    });

    it("opens a request of what the tool writes today, the changes of the project kept", async () => {
      const id = await project();
      const [engine, table] = [await textOf(id, "main", ENGINE), await textOf(id, "main", TABLE)];
      older(id, { [ENGINE]: "old engine\n", [TABLE]: "old table\n", "old.ts": "old\n" });
      await change(id, "main", { [README]: "# À nous\n", "pnpm-lock.yaml": "lock\n" }, "docs: a");
      // Renamed since: the name of its package, and of its volumes, stays.
      await api().patch(`/projects/${id}`).send({ name: "Jardinerie" }).expect(200);

      const code = await read(id);
      expect(code).toMatchObject({
        state: "outdated",
        head: head(id, "main"),
        files: {
          total: 3,
          items: [
            { path: "old.ts", status: "deleted" },
            { path: ENGINE, status: "modified" },
            { path: TABLE, status: "modified" },
          ],
        },
        conflicts: [],
        request: null,
      });
      executor.calls.length = 0;
      const { body } = await update(id, code).expect(201);
      expect(body).toEqual({
        branch: "tool-update",
        commit: head(id, "tool-update"),
        request: 1,
        refusal: null,
      });
      expect(await textOf(id, body.branch, ENGINE)).toBe(engine);
      expect(await textOf(id, body.branch, TABLE)).toBe(table);
      expect(await textOf(id, body.branch, README)).toBe("# À nous\n");
      // Those of the engine are tables too: their migration is written.
      expect(executor.migrations.at(-1)).toMatchObject({ branch: body.branch });
      await expect
        .poll(() => executor.calls.map((call) => call.action))
        .toEqual(expect.arrayContaining(["startMigrations", "startChecks"]));
      const { body: opened } = await api().get(`/projects/${id}/merge-requests/1`).expect(200);
      expect(opened).toMatchObject({
        title: "Update the code of the tool",
        source: "tool-update",
        target: "main",
        state: "open",
        author: grace,
      });
      expect((await read(id)).request).toBe(1);

      // Merged, there is nothing left to take.
      answered(await merge(id, 1), 200);
      expect(await read(id)).toMatchObject({ state: "up_to_date", request: null });
    });

    it("gives what both changed, and refuses the update while a file is left or has marks", async () => {
      const id = await project();
      const engine = (await textOf(id, "main", ENGINE))!;
      older(id, { [ENGINE]: "old engine\n" });
      await change(id, "main", { [ENGINE]: "our engine\n" }, "fix: engine");
      const code = await read(id);
      expect(code).toMatchObject({
        state: "outdated",
        files: { total: 0 },
        conflicts: [{ path: ENGINE, base: "text", source: "text", target: "text", settles: true }],
      });
      const query = { branch: "main", head: code.head, ...code.merge, path: ENGINE };
      const { body: texts } = await api()
        .get(`/projects/${id}/repository/tool-code/conflict`)
        .query(query)
        .expect(200);
      expect(texts).toMatchObject({
        base: "old engine\n",
        source: "our engine\n",
        target: engine,
      });
      expect(texts.merged).toContain("<<<<<<< main\n");
      expect(texts.merged).toContain(">>>>>>> tool\n");

      const left = await update(id, code).expect(409);
      expect(left.body).toMatchObject({ problem: "merge_conflict", paths: [ENGINE] });
      const marked = await update(id, code, [{ path: ENGINE, content: texts.merged }]).expect(409);
      expect(marked.body).toMatchObject({ problem: "merge_conflict", paths: [ENGINE] });
      expect(head(id, "tool-update")).toBeNull();

      const { body } = await update(id, code, [{ path: ENGINE, keep: "target" }]).expect(201);
      expect(await textOf(id, body.branch, ENGINE)).toBe(engine);
    });

    it("makes another branch beside one already there, and none from a branch that moved", async () => {
      const id = await project();
      older(id, { [ENGINE]: "old engine\n" });
      const code = await read(id);
      await executor.createBranch(id, { name: "tool-update", from: "main" });
      const { body } = await update(id, code).expect(201);
      expect(body.branch).toBe("tool-update-2");

      await change(id, "main", { "a.ts": "a\n" }, "feat: a");
      expect((await update(id, code).expect(409)).body.problem).toBe("branch_moved");
    });

    it("says a repository the tool did not write, and refuses what is not there", async () => {
      const id = await project();
      const starter = head(id, "main")!;
      const { body: other } = await api()
        .post("/projects")
        .send({ name: "Reprise", applications: [] })
        .expect(201);
      const url = "https://git.example.com/equipe/reprise.git";
      executor.remotes.set(url, { defaultBranch: "main", branches: new Map([["main", starter]]) });
      await api()
        .put(`/projects/${other.id}/repository`)
        .send({ start: "remote", remote: { url } })
        .expect(201);
      executor.workspaces.get(other.id)!.branches.set("main", "f".repeat(40));
      expect(await read(other.id)).toMatchObject({ state: "foreign", merge: null, conflicts: [] });

      const code = { branch: "nulle-part" };
      const gone = await api().get(`/projects/${id}/repository/tool-code`).query(code).expect(404);
      expect(gone.body.problem).toBe("not_found");
      await api().get(`/projects/${randomUUID()}/repository/tool-code`).query(code).expect(404);
      await api().get(`/projects/${id}/repository/tool-code`).expect(400);
      executor.down = true;
      const down = await api()
        .get(`/projects/${id}/repository/tool-code`)
        .query({ branch: "main" })
        .expect(503);
      expect(down.body.problem).toBe("executor_unavailable");
    });

    it("writes the lockfile of the update when it changes the packages (L13)", async () => {
      const id = await project();
      const manifest = await textOf(id, "main", "package.json");
      older(id, {
        "package.json": manifest!.replace(
          /"packageManager": "pnpm@[^"]+"/,
          '"packageManager": "pnpm@1.0.0"',
        ),
      });
      const asked = vi.spyOn(executor, "startLockfile");
      onTestFinished(() => asked.mockRestore());

      const { body } = await update(id, await read(id)).expect(201);

      expect(asked).toHaveBeenCalledExactlyOnceWith(
        id,
        expect.objectContaining({ branch: body.branch }),
      );
    });
  });

  it("asks a host it does not know yet, and reads none of its own once the host has them", async () => {
    // Not recognized at the link, and out of reach still: not taken for a git server.
    reachable = false;
    const far = await project("https://far.example.com/equipe/boutique.git");
    expect((await open(far, "dev", "main").expect(424)).body.problem).toBe("remote_unreachable");
    reachable = true;
    await open(far, "dev", "main").expect(201);
    const repository = await api().get(`/projects/${far}/repository`).expect(200);
    expect(repository.body.remote.host).toEqual({ kind: "git", chosen: false });

    // A host chosen by hand: the requests are its own now.
    await api().put(`/projects/${far}/repository/host`).send({ host: "forgejo" }).expect(200);
    const listed = await api().get(`/projects/${far}/merge-requests`).expect(200);
    expect(listed.body.requests).toEqual([]);
    const merged = await api()
      .post(`/projects/${far}/merge-requests/1/merge`)
      .send({ expected: { source: head(far, "dev"), target: head(far, "main") }, author: grace });
    // The tool's own number 1 is not the host's.
    expect(answered(merged, 404).problem).toBe("not_found");
    expect(sent).toEqual([
      "GET https://far.example.com/api/v1/repos/equipe/boutique/pulls?state=all&page=1&limit=50",
      "GET https://far.example.com/api/v1/repos/equipe/boutique/pulls/1",
    ]);
  });

  it("pushes the target to a git server, and takes its branches when it refuses or moved", async () => {
    const url = "https://git.example.com/equipe/boutique.git";
    const id = await project(url);
    const server = executor.remotes.get(url)!;
    await change(id, "dev", { "a.ts": "a\n" }, "feat: a");
    await open(id, "dev", "main").expect(201);
    const main = head(id, "main");

    // A protected branch on the server: refused, said, and nothing moved.
    server.refuses = ["main"];
    const refused = answered(await merge(id, 1), 424);
    expect(refused.problem).toBe("remote_refused");
    expect(refused.message).toContain("pre-receive hook declined");
    expect(head(id, "main")).toBe(main);
    expect(server.branches.get("main")).toBe(main);
    expect(executor.calls.at(-1)?.action).toBe("fetch");
    expect((await api().get(`/projects/${id}/merge-requests/1`).expect(200)).body.state).toBe(
      "open",
    );

    // Someone pushed to the server's main: refused, and the tool takes it.
    server.refuses = [];
    await executor.createBranch(id, { name: "hotfix", from: "main" });
    await change(id, "hotfix", { "b.ts": "b\n" }, "fix: b");
    server.branches.set("main", head(id, "hotfix")!);
    expect(answered(await merge(id, 1), 409).problem).toBe("remote_moved");
    expect(head(id, "main")).toBe(head(id, "hotfix"));

    // Read again, the request merges with a merge commit, pushed.
    const body = answered(await merge(id, 1), 200);
    expect(body.merge.method).toBe("merge_commit");
    expect(server.branches.get("main")).toBe(body.merge.commit);
    expect(head(id, "main")).toBe(body.merge.commit);
  });
});

describe("the pull requests of GitHub, mirrored (ADR 0029)", () => {
  const executor = new FakeExecutor();
  const REMOTE = "https://github.com/equipe/boutique.git";
  const TOKEN = "jeton-de-test";
  const API = "https://api.github.com/repos/equipe/boutique/";

  /** A pull request of the GitHub of the tests, on the branches of the fake remote. */
  interface FakePull {
    number: number;
    title: string;
    head: string;
    base: string;
    state: "open" | "closed";
    user: string;
    created: string;
    closed: string | null;
    merged: string | null;
    mergeCommit: string | null;
    mergedBy: string | null;
    /** The owner of the repository its branch is in, when it is not `equipe`. */
    fork?: string;
  }
  let pulls: FakePull[] = [];
  /** Whether the repository takes merge commits (GitHub's settings may refuse them). */
  let mergeCommits = true;
  /** An answer GitHub gives to any call: a refused token, a limit. */
  let forced: { status: number; text: string } | undefined;
  let reachable = true;
  const asked: { method: string; path: string; authorization?: string; body?: unknown }[] = [];
  let projectId = "";
  let app: INestApplication;
  let db: Db;
  const api = () => request(app.getHttpServer());
  const ada = { name: "Ada", email: "ada@example.com" };
  const grace = { name: "Grace", email: "grace@example.com" };
  const now = () => new Date().toISOString();
  const remote = () => executor.remotes.get(REMOTE)!;

  const owner = (pull: FakePull) => pull.fork ?? "equipe";
  const json = (pull: FakePull) => ({
    number: pull.number,
    title: pull.title,
    state: pull.state,
    html_url: `https://github.com/equipe/boutique/pull/${pull.number}`,
    user: { login: pull.user },
    created_at: pull.created,
    closed_at: pull.closed,
    merged_at: pull.merged,
    merge_commit_sha: pull.mergeCommit,
    merged_by: pull.mergedBy === null ? null : { login: pull.mergedBy },
    head: {
      ref: pull.head,
      label: `${owner(pull)}:${pull.head}`,
      sha: remote().branches.get(pull.head) ?? "0".repeat(40),
      repo: { full_name: `${owner(pull)}/boutique` },
    },
    base: {
      ref: pull.base,
      sha: remote().branches.get(pull.base) ?? "0".repeat(40),
      repo: { full_name: "equipe/boutique" },
    },
  });

  /** As GitHub sees a pull request merged once its base holds its head: after a push. */
  function settle() {
    for (const pull of pulls) {
      const base = remote().branches.get(pull.base);
      const head = remote().branches.get(pull.head);
      if (pull.state !== "open" || pull.fork || !base || !head) continue;
      if (executor.reaches(base, head)) {
        Object.assign(pull, {
          state: "closed",
          merged: now(),
          mergeCommit: head,
          mergedBy: "jeton",
        });
      }
    }
  }

  const reply = (status: number, value: unknown): HostAnswer => ({
    status,
    headers: new Headers(),
    text: JSON.stringify(value),
  });

  /** GitHub, in memory: the routes of its pull requests the tool calls. */
  const hosts: Pick<HostClient, "get" | "send"> = {
    async get() {
      return { status: 404, headers: new Headers(), text: "" };
    },
    async send(method, url, headers, body) {
      if (!reachable) {
        throw new TypeError("fetch failed", {
          cause: new Error(`connect ECONNREFUSED ${url.host}`),
        });
      }
      expect(url.href.startsWith(API), url.href).toBe(true);
      const path = url.href.slice(API.length);
      asked.push({ method, path, authorization: headers["authorization"], body });
      if (forced) return { status: forced.status, headers: new Headers(), text: forced.text };
      settle();
      const [route, query] = path.split("?") as [string, string | undefined];
      const params = new URLSearchParams(query);
      if (method === "GET" && route === "pulls") {
        let listed = pulls.toReversed();
        if (params.get("state") === "open") listed = listed.filter((pull) => pull.state === "open");
        const head = params.get("head");
        if (head) listed = listed.filter((pull) => `${owner(pull)}:${pull.head}` === head);
        const base = params.get("base");
        if (base) listed = listed.filter((pull) => pull.base === base);
        return reply(200, listed.map(json));
      }
      if (method === "POST" && route === "pulls") {
        const { title, head, base } = body as { title: string; head: string; base: string };
        const invalid = (field: string) =>
          reply(422, {
            message: "Validation Failed",
            errors: [{ resource: "PullRequest", field, code: "invalid" }],
          });
        if (!remote().branches.has(base)) return invalid("base");
        if (!remote().branches.has(head)) return invalid("head");
        if (
          pulls.some((pull) => pull.state === "open" && pull.head === head && pull.base === base)
        ) {
          return reply(422, {
            message: "Validation Failed",
            errors: [
              {
                resource: "PullRequest",
                code: "custom",
                message: `A pull request already exists for equipe:${head}.`,
              },
            ],
          });
        }
        const pull: FakePull = {
          number: 41 + pulls.length,
          title,
          head,
          base,
          state: "open",
          user: "jeton",
          created: now(),
          closed: null,
          merged: null,
          mergeCommit: null,
          mergedBy: null,
        };
        pulls.push(pull);
        return reply(201, json(pull));
      }
      const one = /^pulls\/(\d+)(\/merge)?$/.exec(route);
      const pull = one ? pulls.find((candidate) => candidate.number === Number(one[1])) : undefined;
      if (!one || !pull) return reply(404, { message: "Not Found" });
      if (method === "GET" && !one[2]) return reply(200, json(pull));
      if (method === "PATCH" && !one[2]) {
        Object.assign(pull, { state: "closed", closed: now() });
        return reply(200, json(pull));
      }
      if (method === "PUT" && one[2]) {
        const { merge_method: how, sha } = body as { merge_method: string; sha: string };
        expect(how).toBe("merge");
        if (pull.state !== "open") return reply(405, { message: "Pull Request is not mergeable" });
        if (sha !== remote().branches.get(pull.head)) {
          return reply(409, {
            message: "Head branch was modified. Review and try the merge again.",
          });
        }
        if (!mergeCommits) {
          return reply(405, { message: "Merge commits are not allowed on this repository." });
        }
        const commit = executor.hostMergeCommit(
          projectId,
          REMOTE,
          pull.head,
          pull.base,
          `Merge pull request #${pull.number} from equipe/${pull.head}`,
        );
        Object.assign(pull, {
          state: "closed",
          merged: now(),
          mergeCommit: commit,
          mergedBy: "jeton",
        });
        return reply(200, {
          sha: commit,
          merged: true,
          message: "Pull Request successfully merged",
        });
      }
      return reply(404, { message: "Not Found" });
    },
  };

  /** A project whose repository is on GitHub, `main` and `dev` at the same commit. */
  async function project() {
    const { body } = await api()
      .post("/projects")
      .send({ name: "Boutique", applications: [{ slug: "shop", name: "Boutique", type: "api" }] })
      .expect(201);
    projectId = body.id as string;
    await api()
      .put(`/projects/${projectId}/repository`)
      .send({ start: "empty", defaultBranch: "main" })
      .expect(201);
    executor.remotes.set(REMOTE, { defaultBranch: "main", branches: new Map(), token: TOKEN });
    await api()
      .put(`/projects/${projectId}/repository/remote`)
      .send({ url: REMOTE, token: TOKEN })
      .expect(200);
    return projectId;
  }

  const head = (branch: string) => executor.workspaces.get(projectId)!.branches.get(branch) ?? null;

  /** A commit of `files` on `branch`, pushed to GitHub as a commit of the console is. */
  const change = (branch: string, files: Record<string, string>, message: string) =>
    executor.commit(projectId, {
      branch,
      parent: head(branch),
      message,
      author: ada,
      token: TOKEN,
      changes: Object.entries(files).map(([path, content]) => ({ path, content })),
    });

  const open = (source: string, target: string, title = `${source} vers ${target}`) =>
    api()
      .post(`/projects/${projectId}/merge-requests`)
      .send({ title, source, target, author: ada });

  /** Merges pull request `number` on the heads given, or on GitHub's now. */
  function merge(number: number, expected?: { source: string | null; target: string | null }) {
    const pull = pulls.find((candidate) => candidate.number === number)!;
    const heads = expected ?? {
      source: remote().branches.get(pull.head) ?? null,
      target: remote().branches.get(pull.base) ?? null,
    };
    return api()
      .post(`/projects/${projectId}/merge-requests/${number}/merge`)
      .send({ expected: heads, author: grace });
  }

  function answered(response: { status: number; body: unknown }, status: number) {
    expect(response.status, JSON.stringify(response.body)).toBe(status);
    // oxlint-disable-next-line typescript/no-explicit-any -- a body as the tests read it
    return response.body as Record<string, any>;
  }

  beforeAll(async () => {
    app = await startApp({
      env: { ENVIRONMENT_KEYS_SECRET: SECRET },
      override: (builder) =>
        builder
          .overrideProvider(ExecutorClient)
          .useValue(executor)
          .overrideProvider(HostClient)
          .useValue(hosts),
    });
    db = app.get<Db>(DB);
  });

  beforeEach(async () => {
    executor.reset();
    pulls = [];
    mergeCommits = true;
    forced = undefined;
    reachable = true;
    asked.length = 0;
    await db.delete(projectsTable);
  });

  afterAll(async () => {
    await db.delete(projectsTable);
    await app.close();
  });

  it("settles the conflicts of a pull request on its branch, pushed, so that the host merges it (K27)", async () => {
    await project();
    await change("dev", { "a.ts": "a on dev\n" }, "feat: a");
    await change("main", { "a.ts": "a on main\n" }, "fix: a");
    const { body: pull } = await open("dev", "main").expect(201);
    const url = `/projects/${projectId}/merge-requests/${pull.number}/conflicts`;
    const { body } = await api().get(url).expect(200);
    expect(body.files).toMatchObject([{ path: "a.ts" }]);
    const resolved = await api()
      .post(url)
      .send({
        expected: { source: body.source.head, target: body.target.head },
        author: grace,
        files: [{ path: "a.ts", keep: "source" }],
      })
      .expect(201);
    expect(remote().branches.get("dev")).toBe(resolved.body.commit);
    expect(answered(await merge(pull.number), 200).merge.method).toBe("fast_forward");
    expect(remote().branches.get("main")).toBe(resolved.body.commit);
  });

  it("keeps the branch of an update of the tool's code when the host does not open its request (K2)", async () => {
    const id = await project();
    const tree = executor.workspaces.get(id)!.trees.get(head("main")!)!;
    tree.set("packages/workflow/src/engine.ts", "old engine\n");
    const url = `/projects/${id}/repository/tool-code`;
    const { body: code } = await api().get(url).query({ branch: "main" }).expect(200);
    const send = () =>
      api()
        .post(url)
        .send({ branch: "main", head: code.head, ...code.merge, files: [], author: grace });
    forced = { status: 403, text: '{"message":"Resource not accessible"}' };
    const { body: refused } = await send().expect(201);
    expect(refused).toMatchObject({
      branch: "tool-update",
      request: null,
      refusal: { problem: "host_forbidden", said: "Resource not accessible" },
    });
    expect(remote().branches.get("tool-update")).toBe(refused.commit);
    // Nor does a host that says no more hide what there is to take.
    const { body: again } = await api().get(url).query({ branch: "main" }).expect(200);
    expect(again).toMatchObject({ state: "outdated", request: null });

    forced = undefined;
    const { body: opened } = await send().expect(201);
    expect(opened).toMatchObject({ branch: "tool-update-2", request: 41, refusal: null });
    expect(pulls).toMatchObject([{ head: "tool-update-2", base: "main" }]);
  });

  it("lists the pull requests of GitHub as its merge requests, the open ones first, and keeps none", async () => {
    await project();
    // `dev` ahead of `main`: GitHub sees the open ones unmerged.
    await change("dev", { "a.ts": "a\n" }, "feat: a");
    const base = {
      title: "",
      user: "ada",
      created: "2026-12-15T07:00:00Z",
      closed: null,
      merged: null,
      mergeCommit: null,
      mergedBy: null,
    };
    pulls = [
      {
        ...base,
        number: 41,
        title: "Abandonnée",
        head: "dev",
        base: "main",
        state: "closed",
        closed: "2026-12-15T08:00:00Z",
      },
      { ...base, number: 42, title: "Les commandes", head: "dev", base: "main", state: "open" },
      {
        ...base,
        number: 43,
        title: "Depuis un fork",
        head: "panier",
        base: "main",
        state: "open",
        fork: "ada",
      },
      {
        ...base,
        number: 44,
        title: "Fusionnée",
        head: "dev",
        base: "main",
        state: "closed",
        closed: "2026-12-15T09:00:00Z",
        merged: "2026-12-15T09:00:00Z",
        mergeCommit: "c".repeat(40),
        mergedBy: "grace",
      },
    ];
    const { body } = await api().get(`/projects/${projectId}/merge-requests`).expect(200);
    expect(body.requests.map((request: { number: number }) => request.number)).toEqual([
      43, 42, 44, 41,
    ]);
    expect(body.requests[1]).toEqual({
      number: 42,
      title: "Les commandes",
      source: "dev",
      target: "main",
      state: "open",
      author: { name: "ada", email: "" },
      createdAt: "2026-12-15T07:00:00.000Z",
      mergedAt: null,
      closedAt: null,
      merge: null,
      url: "https://github.com/equipe/boutique/pull/42",
    });
    // From a fork: its branch is not one of the repository.
    expect(body.requests[0].source).toBe("ada:panier");
    expect(body.requests[2]).toMatchObject({
      state: "merged",
      closedAt: null,
      merge: { by: { name: "grace", email: "" }, commit: "c".repeat(40), method: "host" },
    });
    expect(body.requests[3]).toMatchObject({
      state: "closed",
      closedAt: "2026-12-15T08:00:00.000Z",
    });
    expect(asked[0]).toEqual({
      method: "GET",
      path: "pulls?state=all&sort=created&direction=desc&per_page=100",
      authorization: `Bearer ${TOKEN}`,
      body: undefined,
    });

    await api()
      .get(`/projects/${projectId}/merge-requests/42`)
      .expect(200)
      .then(({ body: one }) => expect(one).toEqual(body.requests[1]));
    const missing = await api().get(`/projects/${projectId}/merge-requests/99`).expect(404);
    expect(missing.body.problem).toBe("not_found");
    // GitHub is their reference: the tool keeps none of them.
    expect(await db.select().from(mergeRequestsTable)).toEqual([]);
  });

  it("opens a pull request on GitHub, by the token's account, and says why GitHub refuses one", async () => {
    await project();
    await change("dev", { "a.ts": "a\n" }, "feat: a");
    const opened = answered(await open("dev", "main", "Les commandes"), 201);
    expect(opened).toMatchObject({
      number: 41,
      title: "Les commandes",
      source: "dev",
      target: "main",
      state: "open",
      author: { name: "jeton", email: "" },
      url: "https://github.com/equipe/boutique/pull/41",
    });
    expect(asked.at(-1)).toMatchObject({
      method: "POST",
      path: "pulls",
      body: { title: "Les commandes", head: "dev", base: "main" },
    });

    const again = answered(await open("dev", "main"), 409);
    expect(again.problem).toBe("merge_request_exists");
    expect(again.message).toContain("#41");
    // `staging` before its first promotion: GitHub opens no pull request into it.
    expect(answered(await open("dev", "staging"), 409).problem).toBe("target_absent");
    expect(answered(await open("ailleurs", "main"), 404).problem).toBe("not_found");
    expect(await db.select().from(mergeRequestsTable)).toEqual([]);
  });

  it("compares a pull request after taking the branches of GitHub; a fork's is not the tool's", async () => {
    await project();
    await change("dev", { "a.ts": "a\n" }, "feat: a");
    answered(await open("dev", "main"), 201);
    // Pushed to GitHub from elsewhere: the comparison takes it.
    await executor.createBranch(projectId, { name: "ailleurs", from: "dev", token: TOKEN });
    await change("ailleurs", { "b.ts": "b\n" }, "fix: b");
    remote().branches.set("dev", head("ailleurs")!);
    executor.workspaces.get(projectId)!.branches.set("dev", head("main")!);

    const { body } = await api()
      .get(`/projects/${projectId}/merge-requests/41/comparison`)
      .expect(200);
    expect(body.state).toBe("fast_forward");
    expect(body.source.head).toBe(remote().branches.get("dev"));
    expect(body.commits.items.map((commit: { subject: string }) => commit.subject)).toEqual([
      "fix: b",
      "feat: a",
    ]);
    expect(head("dev")).toBe(remote().branches.get("dev"));

    pulls.push({ ...pulls[0]!, number: 42, head: "panier", fork: "ada" });
    const fork = await api().get(`/projects/${projectId}/merge-requests/42/comparison`).expect(409);
    expect(fork.body.problem).toBe("fork_request");
    expect(answered(await merge(42, { source: "a".repeat(40), target: null }), 409).problem).toBe(
      "fork_request",
    );
  });

  it("merges by moving the target on GitHub when it can, which GitHub then sees merged", async () => {
    await project();
    await change("dev", { "a.ts": "a\n" }, "feat: a");
    answered(await open("dev", "main"), 201);
    const dev = head("dev");

    const merged = answered(await merge(41), 200);
    expect(merged).toMatchObject({
      number: 41,
      state: "merged",
      merge: { by: grace, commit: dev, method: "fast_forward" },
    });
    expect(remote().branches.get("main")).toBe(dev);
    expect(head("main")).toBe(dev);
    // Pushed, never asked of GitHub's merge button.
    expect(asked.some((call) => call.method === "PUT")).toBe(false);
    await vi.waitFor(() => expect(executor.checks).toContainEqual({ projectId, branch: "main" }));
    const read = await api().get(`/projects/${projectId}/merge-requests/41`).expect(200);
    expect(read.body).toMatchObject({ state: "merged", merge: { commit: dev, method: "host" } });
  });

  it("merges by a merge commit of GitHub when its protections refuse the push, or when the target moved on", async () => {
    await project();
    await change("dev", { "a.ts": "a\n" }, "feat: a");
    answered(await open("dev", "main"), 201);
    const dev = head("dev")!;
    remote().refuses = ["main"];

    const merged = answered(await merge(41), 200);
    expect(merged.merge.method).toBe("merge_commit");
    expect(merged.merge.commit).toBe(remote().branches.get("main"));
    expect(executor.reaches(merged.merge.commit, dev)).toBe(true);
    expect(asked.filter((call) => call.method === "PUT")).toEqual([
      expect.objectContaining({
        path: "pulls/41/merge",
        body: { merge_method: "merge", sha: dev },
      }),
    ]);
    // The tool takes GitHub's commit.
    expect(head("main")).toBe(merged.merge.commit);

    // `main` moved on since `dev` left it: no push is tried, GitHub merges.
    remote().refuses = [];
    await change("main", { "b.ts": "b\n" }, "fix: b");
    await change("dev", { "c.ts": "c\n" }, "feat: c");
    answered(await open("dev", "main"), 201);
    const pushes = executor.merges.length;
    const second = answered(await merge(42), 200);
    expect(second.merge.method).toBe("merge_commit");
    expect(executor.merges.length).toBe(pushes);
  });

  it("says GitHub's refusals as it gives them, and moves nothing", async () => {
    await project();
    await change("main", { "b.ts": "b\n" }, "fix: b");
    await change("dev", { "a.ts": "a\n" }, "feat: a");
    answered(await open("dev", "main"), 201);
    const main = remote().branches.get("main");

    mergeCommits = false;
    const refused = answered(await merge(41), 409);
    expect(refused.problem).toBe("host_refused");
    expect(refused.message).toContain("Merge commits are not allowed on this repository.");
    // GitHub's own words, apart, for the console to show as they are.
    expect(refused.said).toBe("Merge commits are not allowed on this repository.");
    expect(remote().branches.get("main")).toBe(main);
    expect(pulls[0]!.state).toBe("open");

    // Heads read before a push: said moved, nothing asked of GitHub's merge.
    mergeCommits = true;
    const before = asked.length;
    const moved = answered(await merge(41, { source: "a".repeat(40), target: main ?? null }), 409);
    expect(moved.problem).toBe("branch_moved");
    expect(asked.slice(before).some((call) => call.method === "PUT")).toBe(false);

    const closed = answered(
      await api().post(`/projects/${projectId}/merge-requests/41/close`),
      200,
    );
    expect(closed).toMatchObject({ state: "closed" });
    expect(asked.at(-1)).toMatchObject({
      method: "PATCH",
      path: "pulls/41",
      body: { state: "closed" },
    });
    expect(
      answered(await api().post(`/projects/${projectId}/merge-requests/41/close`), 409).problem,
    ).toBe("merge_request_closed");
    expect(answered(await merge(41), 409).problem).toBe("merge_request_closed");

    forced = { status: 401, text: '{"message":"Bad credentials"}' };
    const auth = await api().get(`/projects/${projectId}/merge-requests`).expect(424);
    expect(auth.body.problem).toBe("remote_auth");
    forced = {
      status: 403,
      text: '{"message":"Resource not accessible by personal access token"}',
    };
    const forbidden = await api().get(`/projects/${projectId}/merge-requests`).expect(424);
    expect(forbidden.body).toMatchObject({
      problem: "host_forbidden",
      message: "GitHub refused the request: Resource not accessible by personal access token",
      said: "Resource not accessible by personal access token",
    });
    // A limit of calls reached, which GitHub says by a 403 or a 429.
    forced = { status: 429, text: '{"message":"You have exceeded a secondary rate limit"}' };
    const limit = await api().get(`/projects/${projectId}/merge-requests`).expect(424);
    expect(limit.body).toMatchObject({
      problem: "host_forbidden",
      said: "You have exceeded a secondary rate limit",
    });
    forced = undefined;
    reachable = false;
    const far = await api().get(`/projects/${projectId}/merge-requests`).expect(424);
    expect(far.body.problem).toBe("remote_unreachable");
  });
});

describe("the merge requests of GitLab, mirrored (ADR 0029)", () => {
  const executor = new FakeExecutor();
  const REMOTE = "https://gitlab.com/equipe/boutique.git";
  const TOKEN = "jeton-de-test";
  const API = "https://gitlab.com/api/v4/projects/equipe%2Fboutique/";
  /** The project of the repository, and the one a fork's branch is in. */
  const PROJECT = 7;
  const FORK = 9;

  /** A merge request of the GitLab of the tests, on the branches of the fake remote. */
  interface FakeRequest {
    iid: number;
    title: string;
    source: string;
    target: string;
    state: "opened" | "closed" | "locked" | "merged";
    author: string;
    created: string;
    closed: string | null;
    merged: string | null;
    mergeCommit: string | null;
    mergeUser: string | null;
    sourceProject?: number;
  }
  let requests: FakeRequest[] = [];
  /** The project's merge method: `ff` refuses to merge two branches that went apart. */
  let method: "merge" | "ff" = "merge";
  /** An answer GitLab gives to any call: a refused token, a scope it lacks, a limit. */
  let forced: { status: number; text: string } | undefined;
  /** An answer GitLab gives to the merge alone: a role that may not merge. */
  let mergeForced: { status: number; text: string } | undefined;
  let reachable = true;
  const asked: { method: string; path: string; token?: string; body?: unknown }[] = [];
  let projectId = "";
  let app: INestApplication;
  let db: Db;
  const api = () => request(app.getHttpServer());
  const ada = { name: "Ada", email: "ada@example.com" };
  const grace = { name: "Grace", email: "grace@example.com" };
  const now = () => new Date().toISOString();
  const remote = () => executor.remotes.get(REMOTE)!;

  const json = (one: FakeRequest) => ({
    iid: one.iid,
    title: one.title,
    state: one.state,
    web_url: `https://gitlab.com/equipe/boutique/-/merge_requests/${one.iid}`,
    author: { username: one.author },
    created_at: one.created,
    closed_at: one.closed,
    merged_at: one.merged,
    merge_user: one.mergeUser === null ? null : { username: one.mergeUser },
    merge_commit_sha: one.mergeCommit,
    squash_commit_sha: null,
    sha: remote().branches.get(one.source) ?? "0".repeat(40),
    source_branch: one.source,
    target_branch: one.target,
    source_project_id: one.sourceProject ?? PROJECT,
    target_project_id: PROJECT,
  });

  /** As GitLab sees a merge request merged once its target holds its source: after a push. */
  function settle() {
    for (const one of requests) {
      const target = remote().branches.get(one.target);
      const source = remote().branches.get(one.source);
      if (one.state !== "opened" || one.sourceProject || !target || !source) continue;
      if (executor.reaches(target, source)) {
        // A fast-forward makes no merge commit.
        Object.assign(one, {
          state: "merged",
          merged: now(),
          mergeCommit: null,
          mergeUser: "jeton",
        });
      }
    }
  }

  const reply = (status: number, value: unknown): HostAnswer => ({
    status,
    headers: new Headers(),
    text: JSON.stringify(value),
  });

  /** GitLab, in memory: the routes of its merge requests the tool calls. */
  const hosts: Pick<HostClient, "get" | "send"> = {
    async get() {
      return { status: 404, headers: new Headers(), text: "" };
    },
    async send(verb, url, headers, body) {
      if (!reachable) {
        throw new TypeError("fetch failed", {
          cause: new Error(`connect ECONNREFUSED ${url.host}`),
        });
      }
      expect(url.href.startsWith(API), url.href).toBe(true);
      const path = url.href.slice(API.length);
      asked.push({ method: verb, path, token: headers["private-token"], body });
      if (forced) return { status: forced.status, headers: new Headers(), text: forced.text };
      settle();
      const [route, query] = path.split("?") as [string, string | undefined];
      const params = new URLSearchParams(query);
      if (verb === "GET" && route === "merge_requests") {
        let listed = requests.toReversed();
        const state = params.get("state");
        if (state && state !== "all") listed = listed.filter((one) => one.state === state);
        const source = params.get("source_branch");
        if (source) listed = listed.filter((one) => one.source === source);
        const target = params.get("target_branch");
        if (target) listed = listed.filter((one) => one.target === target);
        return reply(200, listed.map(json));
      }
      if (verb === "POST" && route === "merge_requests") {
        const input = body as { title: string; source_branch: string; target_branch: string };
        if (!remote().branches.has(input.source_branch)) {
          return reply(400, {
            message: [`Source branch "${input.source_branch}" does not exist`],
          });
        }
        if (!remote().branches.has(input.target_branch)) {
          return reply(400, {
            message: [`Target branch "${input.target_branch}" does not exist`],
          });
        }
        const open = requests.find(
          (one) =>
            one.state === "opened" &&
            one.source === input.source_branch &&
            one.target === input.target_branch,
        );
        if (open) {
          return reply(409, {
            message: [
              `Another open merge request already exists for this source branch: !${open.iid}`,
            ],
          });
        }
        const one: FakeRequest = {
          iid: requests.length + 1,
          title: input.title,
          source: input.source_branch,
          target: input.target_branch,
          state: "opened",
          author: "jeton",
          created: now(),
          closed: null,
          merged: null,
          mergeCommit: null,
          mergeUser: null,
        };
        requests.push(one);
        return reply(201, json(one));
      }
      const single = /^merge_requests\/(\d+)(\/merge)?$/.exec(route);
      const one = single
        ? requests.find((candidate) => candidate.iid === Number(single[1]))
        : undefined;
      if (!single || !one) return reply(404, { message: "404 Not found" });
      if (verb === "GET" && !single[2]) return reply(200, json(one));
      if (verb === "PUT" && !single[2]) {
        expect(body).toEqual({ state_event: "close" });
        Object.assign(one, { state: "closed", closed: now() });
        return reply(200, json(one));
      }
      if (verb === "PUT" && single[2]) {
        if (mergeForced) {
          return { status: mergeForced.status, headers: new Headers(), text: mergeForced.text };
        }
        const { sha, squash } = body as { sha: string; squash: boolean };
        expect(squash).toBe(false);
        if (one.state !== "opened") return reply(405, { message: "405 Method Not Allowed" });
        if (sha !== remote().branches.get(one.source)) {
          return reply(409, { message: "SHA does not match HEAD of source branch" });
        }
        const target = remote().branches.get(one.target)!;
        if (method === "ff" && !executor.reaches(remote().branches.get(one.source)!, target)) {
          return reply(422, { message: "Branch cannot be merged" });
        }
        const commit = executor.hostMergeCommit(
          projectId,
          REMOTE,
          one.source,
          one.target,
          `Merge branch '${one.source}' into '${one.target}'`,
        );
        Object.assign(one, {
          state: "merged",
          merged: now(),
          mergeCommit: commit,
          mergeUser: "jeton",
        });
        return reply(200, json(one));
      }
      return reply(404, { message: "404 Not found" });
    },
  };

  /** A project whose repository is on GitLab, `main` and `dev` at the same commit. */
  async function project() {
    const { body } = await api()
      .post("/projects")
      .send({ name: "Boutique", applications: [{ slug: "shop", name: "Boutique", type: "api" }] })
      .expect(201);
    projectId = body.id as string;
    await api()
      .put(`/projects/${projectId}/repository`)
      .send({ start: "empty", defaultBranch: "main" })
      .expect(201);
    executor.remotes.set(REMOTE, { defaultBranch: "main", branches: new Map(), token: TOKEN });
    await api()
      .put(`/projects/${projectId}/repository/remote`)
      .send({ url: REMOTE, token: TOKEN })
      .expect(200);
    return projectId;
  }

  const head = (branch: string) => executor.workspaces.get(projectId)!.branches.get(branch) ?? null;

  /** A commit of `files` on `branch`, pushed to GitLab as a commit of the console is. */
  const change = (branch: string, files: Record<string, string>, message: string) =>
    executor.commit(projectId, {
      branch,
      parent: head(branch),
      message,
      author: ada,
      token: TOKEN,
      changes: Object.entries(files).map(([path, content]) => ({ path, content })),
    });

  const open = (source: string, target: string, title = `${source} vers ${target}`) =>
    api()
      .post(`/projects/${projectId}/merge-requests`)
      .send({ title, source, target, author: ada });

  /** Merges request `iid` on the heads given, or on GitLab's now. */
  function merge(iid: number, expected?: { source: string | null; target: string | null }) {
    const one = requests.find((candidate) => candidate.iid === iid)!;
    const heads = expected ?? {
      source: remote().branches.get(one.source) ?? null,
      target: remote().branches.get(one.target) ?? null,
    };
    return api()
      .post(`/projects/${projectId}/merge-requests/${iid}/merge`)
      .send({ expected: heads, author: grace });
  }

  function answered(response: { status: number; body: unknown }, status: number) {
    expect(response.status, JSON.stringify(response.body)).toBe(status);
    // oxlint-disable-next-line typescript/no-explicit-any -- a body as the tests read it
    return response.body as Record<string, any>;
  }

  beforeAll(async () => {
    app = await startApp({
      env: { ENVIRONMENT_KEYS_SECRET: SECRET },
      override: (builder) =>
        builder
          .overrideProvider(ExecutorClient)
          .useValue(executor)
          .overrideProvider(HostClient)
          .useValue(hosts),
    });
    db = app.get<Db>(DB);
  });

  beforeEach(async () => {
    executor.reset();
    requests = [];
    method = "merge";
    forced = undefined;
    mergeForced = undefined;
    reachable = true;
    asked.length = 0;
    await db.delete(projectsTable);
  });

  afterAll(async () => {
    await db.delete(projectsTable);
    await app.close();
  });

  it("lists the merge requests of GitLab as the project's, the open ones first, and keeps none", async () => {
    await project();
    await change("dev", { "a.ts": "a\n" }, "feat: a");
    const base = {
      title: "",
      author: "ada",
      created: "2026-12-15T07:00:00Z",
      closed: null,
      merged: null,
      mergeCommit: null,
      mergeUser: null,
    };
    requests = [
      {
        ...base,
        iid: 1,
        title: "Abandonnée",
        source: "dev",
        target: "main",
        state: "closed",
        closed: "2026-12-15T08:00:00Z",
      },
      { ...base, iid: 2, title: "Les commandes", source: "dev", target: "main", state: "opened" },
      {
        ...base,
        iid: 3,
        title: "Depuis un fork",
        source: "panier",
        target: "main",
        state: "opened",
        sourceProject: FORK,
      },
      {
        ...base,
        iid: 4,
        title: "Fusionnée",
        source: "dev",
        target: "main",
        state: "merged",
        merged: "2026-12-15T09:00:00Z",
        mergeCommit: "c".repeat(40),
        mergeUser: "grace",
      },
      // A merge under way, for a moment: still open.
      { ...base, iid: 5, title: "En cours", source: "dev", target: "main", state: "locked" },
    ];
    const { body } = await api().get(`/projects/${projectId}/merge-requests`).expect(200);
    expect(body.requests.map((one: { number: number }) => one.number)).toEqual([5, 3, 2, 4, 1]);
    expect(body.requests[2]).toEqual({
      number: 2,
      title: "Les commandes",
      source: "dev",
      target: "main",
      state: "open",
      author: { name: "ada", email: "" },
      createdAt: "2026-12-15T07:00:00.000Z",
      mergedAt: null,
      closedAt: null,
      merge: null,
      url: "https://gitlab.com/equipe/boutique/-/merge_requests/2",
    });
    // From a fork: its project's number, and a colon no branch of the repository has.
    expect(body.requests[1].source).toBe(`${FORK}:panier`);
    expect(body.requests[3]).toMatchObject({
      state: "merged",
      mergedAt: "2026-12-15T09:00:00.000Z",
      closedAt: null,
      merge: { by: { name: "grace", email: "" }, commit: "c".repeat(40), method: "host" },
    });
    expect(body.requests[4]).toMatchObject({
      state: "closed",
      closedAt: "2026-12-15T08:00:00.000Z",
    });
    expect(asked[0]).toEqual({
      method: "GET",
      path: "merge_requests?state=all&order_by=created_at&sort=desc&per_page=100",
      token: TOKEN,
      body: undefined,
    });

    await api()
      .get(`/projects/${projectId}/merge-requests/2`)
      .expect(200)
      .then(({ body: one }) => expect(one).toEqual(body.requests[2]));
    const missing = await api().get(`/projects/${projectId}/merge-requests/99`).expect(404);
    expect(missing.body.problem).toBe("not_found");
    // GitLab is their reference: the tool keeps none of them.
    expect(await db.select().from(mergeRequestsTable)).toEqual([]);
  });

  it("opens and closes a merge request on GitLab, and says why GitLab refuses one", async () => {
    await project();
    await change("dev", { "a.ts": "a\n" }, "feat: a");
    const opened = answered(await open("dev", "main", "Les commandes"), 201);
    expect(opened).toMatchObject({
      number: 1,
      title: "Les commandes",
      source: "dev",
      target: "main",
      state: "open",
      author: { name: "jeton", email: "" },
      url: "https://gitlab.com/equipe/boutique/-/merge_requests/1",
    });
    expect(asked.at(-1)).toMatchObject({
      method: "POST",
      path: "merge_requests",
      body: { title: "Les commandes", source_branch: "dev", target_branch: "main" },
    });

    const again = answered(await open("dev", "main"), 409);
    expect(again.problem).toBe("merge_request_exists");
    expect(again.message).toContain("#1");
    // `staging` before its first promotion: GitLab opens no merge request into it.
    expect(answered(await open("dev", "staging"), 409).problem).toBe("target_absent");
    expect(answered(await open("ailleurs", "main"), 404).problem).toBe("not_found");

    const closed = answered(await api().post(`/projects/${projectId}/merge-requests/1/close`), 200);
    expect(closed).toMatchObject({ state: "closed" });
    expect(asked.at(-1)).toMatchObject({ method: "PUT", path: "merge_requests/1" });
    expect(
      answered(await api().post(`/projects/${projectId}/merge-requests/1/close`), 409).problem,
    ).toBe("merge_request_closed");
    expect(await db.select().from(mergeRequestsTable)).toEqual([]);
  });

  it("merges by moving the target on GitLab when it can, else by GitLab's merge, and compares after taking its branches", async () => {
    await project();
    await change("dev", { "a.ts": "a\n" }, "feat: a");
    answered(await open("dev", "main"), 201);
    const dev = head("dev");
    const compared = await api()
      .get(`/projects/${projectId}/merge-requests/1/comparison`)
      .expect(200);
    expect(compared.body.state).toBe("fast_forward");

    const pushed = answered(await merge(1), 200);
    expect(pushed).toMatchObject({
      number: 1,
      state: "merged",
      merge: { by: grace, commit: dev, method: "fast_forward" },
    });
    expect(remote().branches.get("main")).toBe(dev);
    // Pushed, never asked of GitLab's merge.
    expect(asked.some((call) => call.path.endsWith("/merge"))).toBe(false);
    const read = await api().get(`/projects/${projectId}/merge-requests/1`).expect(200);
    expect(read.body).toMatchObject({ state: "merged", merge: { commit: dev, method: "host" } });

    // A protected `main` refuses the push: GitLab's merge, on the head read.
    await change("dev", { "b.ts": "b\n" }, "feat: b");
    answered(await open("dev", "main"), 201);
    remote().refuses = ["main"];
    const source = head("dev")!;
    const merged = answered(await merge(2), 200);
    expect(merged.merge.method).toBe("merge_commit");
    expect(merged.merge.commit).toBe(remote().branches.get("main"));
    expect(executor.reaches(merged.merge.commit, source)).toBe(true);
    expect(asked.filter((call) => call.path.endsWith("/merge"))).toEqual([
      expect.objectContaining({
        method: "PUT",
        path: "merge_requests/2/merge",
        body: { sha: source, squash: false, should_remove_source_branch: false },
      }),
    ]);
    expect(head("main")).toBe(merged.merge.commit);

    // From a fork: neither compared nor merged.
    requests.push({
      ...requests[0]!,
      iid: 3,
      state: "opened",
      source: "panier",
      sourceProject: FORK,
    });
    const fork = await api().get(`/projects/${projectId}/merge-requests/3/comparison`).expect(409);
    expect(fork.body.problem).toBe("fork_request");
    expect(fork.body.message).toContain(`${FORK}:panier`);
  });

  it("says GitLab's refusals as it gives them, and moves nothing", async () => {
    await project();
    await change("main", { "b.ts": "b\n" }, "fix: b");
    await change("dev", { "a.ts": "a\n" }, "feat: a");
    answered(await open("dev", "main"), 201);
    const main = remote().branches.get("main");

    // A project that fast-forwards only: two branches that went apart are not merged.
    method = "ff";
    const refused = answered(await merge(1), 409);
    expect(refused).toMatchObject({ problem: "host_refused", said: "Branch cannot be merged" });
    expect(remote().branches.get("main")).toBe(main);
    expect(requests[0]!.state).toBe("opened");

    // A role that may not merge: its token serves the rest.
    method = "merge";
    mergeForced = { status: 401, text: '{"message":"401 Unauthorized"}' };
    const role = answered(await merge(1), 424);
    expect(role).toMatchObject({ problem: "host_forbidden", said: "401 Unauthorized" });
    mergeForced = undefined;

    forced = { status: 401, text: '{"message":"401 Unauthorized"}' };
    const auth = await api().get(`/projects/${projectId}/merge-requests`).expect(424);
    expect(auth.body.problem).toBe("remote_auth");
    forced = {
      status: 403,
      text: JSON.stringify({
        error: "insufficient_scope",
        error_description:
          "The request requires higher privileges than provided by the access token.",
        scope: "api read_api",
      }),
    };
    const scope = await api().get(`/projects/${projectId}/merge-requests`).expect(424);
    expect(scope.body).toMatchObject({
      problem: "host_forbidden",
      said: "The request requires higher privileges than provided by the access token.",
    });
    forced = { status: 429, text: '{"message":"Retry later"}' };
    const limit = await api().get(`/projects/${projectId}/merge-requests`).expect(424);
    expect(limit.body).toMatchObject({ problem: "host_forbidden", said: "Retry later" });
    forced = undefined;
    reachable = false;
    const far = await api().get(`/projects/${projectId}/merge-requests`).expect(424);
    expect(far.body.problem).toBe("remote_unreachable");
  });
});

describe.each([
  { name: "Gitea", origin: "https://gitea.example.com" },
  { name: "Forgejo", origin: "https://codeberg.example.org" },
])("the pull requests of $name, mirrored (ADR 0029)", ({ name, origin }) => {
  const executor = new FakeExecutor();
  const REMOTE = `${origin}/equipe/boutique.git`;
  const TOKEN = "jeton-de-test";
  const API = `${origin}/api/v1/repos/equipe/boutique/`;

  /** A pull request of the host of the tests, on the branches of the fake remote. */
  interface FakePull {
    number: number;
    title: string;
    head: string;
    base: string;
    state: "open" | "closed";
    user: string;
    created: string;
    closed: string | null;
    merged: string | null;
    mergeCommit: string | null;
    mergedBy: string | null;
    /** The owner of the repository its branch is in, when it is not `equipe`. */
    fork?: string;
  }
  let pulls: FakePull[] = [];
  /** The merge styles the repository takes (its settings may refuse some). */
  let styles = new Set(["merge", "fast-forward-only"]);
  /** What a protected branch answers to any merge. */
  let notReady: string | undefined;
  /** An answer the host gives to any call: a refused token, a scope it lacks. */
  let forced: { status: number; text: string } | undefined;
  let reachable = true;
  const asked: { method: string; path: string; authorization?: string; body?: unknown }[] = [];
  let projectId = "";
  let app: INestApplication;
  let db: Db;
  const api = () => request(app.getHttpServer());
  const ada = { name: "Ada", email: "ada@example.com" };
  const grace = { name: "Grace", email: "grace@example.com" };
  const now = () => new Date().toISOString();
  const remote = () => executor.remotes.get(REMOTE)!;

  const json = (pull: FakePull) => ({
    number: pull.number,
    title: pull.title,
    state: pull.state,
    html_url: `${origin}/equipe/boutique/pulls/${pull.number}`,
    user: { login: pull.user },
    created_at: pull.created,
    closed_at: pull.closed,
    merged: pull.merged !== null,
    merged_at: pull.merged,
    merge_commit_sha: pull.mergeCommit,
    merged_by: pull.mergedBy === null ? null : { login: pull.mergedBy },
    head: {
      label: pull.head,
      // Its branch gone, the host names its own ref of the pull request.
      ref: remote().branches.has(pull.head) ? pull.head : `refs/pull/${pull.number}/head`,
      sha: remote().branches.get(pull.head) ?? "0".repeat(40),
      repo_id: pull.fork ? 9 : 7,
      repo: { full_name: `${pull.fork ?? "equipe"}/boutique` },
    },
    base: {
      label: pull.base,
      ref: pull.base,
      sha: remote().branches.get(pull.base) ?? "0".repeat(40),
      repo_id: 7,
      repo: { full_name: "equipe/boutique" },
    },
  });

  const reply = (status: number, value: unknown): HostAnswer => ({
    status,
    headers: new Headers(),
    text: value === undefined ? "" : JSON.stringify(value),
  });
  const refusal = (status: number, message: string) =>
    reply(status, { message, url: `${origin}/api/swagger` });

  /** The host, in memory: its version routes, and those of its pull requests the tool calls. */
  const hosts: Pick<HostClient, "get" | "send"> = {
    async get(url) {
      const path = url.pathname;
      // Forgejo answers Gitea's version route too.
      if (path === "/api/v1/version") return reply(200, { version: "1.26.0" });
      if (path === "/api/forgejo/v1/version" && name === "Forgejo") {
        return reply(200, { version: "14.0.0" });
      }
      return { status: 404, headers: new Headers(), text: "" };
    },
    async send(method, url, headers, body) {
      if (!reachable) {
        throw new TypeError("fetch failed", {
          cause: new Error(`connect ECONNREFUSED ${url.host}`),
        });
      }
      expect(url.href.startsWith(API), url.href).toBe(true);
      const path = url.href.slice(API.length);
      asked.push({ method, path, authorization: headers["authorization"], body });
      if (forced) return { status: forced.status, headers: new Headers(), text: forced.text };
      const [route, query] = path.split("?") as [string, string | undefined];
      const params = new URLSearchParams(query);
      if (method === "GET" && route === "pulls") {
        const state = params.get("state");
        const listed = pulls
          .filter((pull) => state === "all" || pull.state === state)
          .toSorted((one, other) => other.number - one.number);
        const limit = Math.min(Number(params.get("limit")), 50);
        const from = (Number(params.get("page")) - 1) * limit;
        return reply(200, listed.slice(from, from + limit).map(json));
      }
      const branch = /^branches\/(.+)$/.exec(route);
      if (method === "GET" && branch) {
        return remote().branches.has(decodeURIComponent(branch[1]!))
          ? reply(200, { name: branch[1] })
          : refusal(404, "The target couldn't be found.");
      }
      if (method === "POST" && route === "pulls") {
        const { title, head, base } = body as { title: string; head: string; base: string };
        // Which of the two is absent, its words do not say.
        if (!remote().branches.has(base) || !remote().branches.has(head)) {
          return refusal(404, "The target couldn't be found.");
        }
        const open = pulls.find(
          (pull) => pull.state === "open" && pull.head === head && pull.base === base,
        );
        if (open) {
          // Ids of its database, never the number.
          return refusal(
            409,
            `pull request already exists for these targets [id: 901, issue_id: 902, head_repo_id: 7, base_repo_id: 7, head_branch: ${head}, base_branch: ${base}]`,
          );
        }
        const pull: FakePull = {
          number: 41 + pulls.length,
          title,
          head,
          base,
          state: "open",
          user: "jeton",
          created: now(),
          closed: null,
          merged: null,
          mergeCommit: null,
          mergedBy: null,
        };
        pulls.push(pull);
        return reply(201, json(pull));
      }
      const one = /^pulls\/(\d+)(\/merge)?$/.exec(route);
      const pull = one ? pulls.find((candidate) => candidate.number === Number(one[1])) : undefined;
      if (!one || !pull) return refusal(404, "The target couldn't be found.");
      if (method === "GET" && !one[2]) return reply(200, json(pull));
      if (method === "PATCH" && !one[2]) {
        expect(body).toEqual({ state: "closed" });
        Object.assign(pull, { state: "closed", closed: now() });
        return reply(201, json(pull));
      }
      if (method === "POST" && one[2]) {
        const { Do: style, head_commit_id: sha } = body as { Do: string; head_commit_id: string };
        if (pull.state !== "open") return refusal(404, "The target couldn't be found.");
        if (notReady) return refusal(405, notReady);
        if (!styles.has(style)) {
          return refusal(405, `${style} is not an allowed merge style for this repository`);
        }
        const source = remote().branches.get(pull.head)!;
        if (sha !== source) return refusal(409, "head out of date");
        let commit = source;
        if (style === "fast-forward-only") {
          expect(executor.reaches(source, remote().branches.get(pull.base)!)).toBe(true);
          remote().branches.set(pull.base, source);
        } else {
          commit = executor.hostMergeCommit(
            projectId,
            REMOTE,
            pull.head,
            pull.base,
            `Merge pull request '${pull.title}' (#${pull.number}) from ${pull.head} into ${pull.base}`,
          );
        }
        const at = now();
        Object.assign(pull, {
          state: "closed",
          closed: at,
          merged: at,
          mergeCommit: commit,
          mergedBy: "jeton",
        });
        return reply(200, undefined);
      }
      return refusal(404, "The target couldn't be found.");
    },
  };

  /** A project whose repository is on the host, recognized by its API, `main` and `dev` alike. */
  async function project() {
    const { body } = await api()
      .post("/projects")
      .send({ name: "Boutique", applications: [{ slug: "shop", name: "Boutique", type: "api" }] })
      .expect(201);
    projectId = body.id as string;
    await api()
      .put(`/projects/${projectId}/repository`)
      .send({ start: "empty", defaultBranch: "main" })
      .expect(201);
    executor.remotes.set(REMOTE, { defaultBranch: "main", branches: new Map(), token: TOKEN });
    const linked = await api()
      .put(`/projects/${projectId}/repository/remote`)
      .send({ url: REMOTE, token: TOKEN })
      .expect(200);
    expect(linked.body.remote.host).toEqual({ kind: name.toLowerCase(), chosen: false });
    return projectId;
  }

  const head = (branch: string) => executor.workspaces.get(projectId)!.branches.get(branch) ?? null;

  /** A commit of `files` on `branch`, pushed to the host as a commit of the console is. */
  const change = (branch: string, files: Record<string, string>, message: string) =>
    executor.commit(projectId, {
      branch,
      parent: head(branch),
      message,
      author: ada,
      token: TOKEN,
      changes: Object.entries(files).map(([path, content]) => ({ path, content })),
    });

  const open = (source: string, target: string, title = `${source} vers ${target}`) =>
    api()
      .post(`/projects/${projectId}/merge-requests`)
      .send({ title, source, target, author: ada });

  /** Merges pull request `number` on the heads given, or on the host's now. */
  function merge(number: number, expected?: { source: string | null; target: string | null }) {
    const pull = pulls.find((candidate) => candidate.number === number)!;
    const heads = expected ?? {
      source: remote().branches.get(pull.head) ?? null,
      target: remote().branches.get(pull.base) ?? null,
    };
    return api()
      .post(`/projects/${projectId}/merge-requests/${number}/merge`)
      .send({ expected: heads, author: grace });
  }

  function answered(response: { status: number; body: unknown }, status: number) {
    expect(response.status, JSON.stringify(response.body)).toBe(status);
    // oxlint-disable-next-line typescript/no-explicit-any -- a body as the tests read it
    return response.body as Record<string, any>;
  }

  /** The merges asked of the host, by their style. */
  const styled = () =>
    asked
      .filter((call) => call.path.endsWith("/merge"))
      .map((call) => (call.body as { Do: string }).Do);

  beforeAll(async () => {
    app = await startApp({
      env: { ENVIRONMENT_KEYS_SECRET: SECRET },
      override: (builder) =>
        builder
          .overrideProvider(ExecutorClient)
          .useValue(executor)
          .overrideProvider(HostClient)
          .useValue(hosts),
    });
    db = app.get<Db>(DB);
  });

  beforeEach(async () => {
    executor.reset();
    pulls = [];
    styles = new Set(["merge", "fast-forward-only"]);
    notReady = undefined;
    forced = undefined;
    reachable = true;
    asked.length = 0;
    await db.delete(projectsTable);
  });

  afterAll(async () => {
    await db.delete(projectsTable);
    await app.close();
  });

  it("lists the pull requests of the host as the project's, the open ones first, over two pages, and keeps none", async () => {
    await project();
    await change("dev", { "a.ts": "a\n" }, "feat: a");
    const base = {
      title: "",
      head: "dev",
      base: "main",
      user: "ada",
      created: "2026-12-15T07:00:00Z",
      closed: null,
      merged: null,
      mergeCommit: null,
      mergedBy: null,
    };
    const at = "2026-12-15T09:00:00Z";
    pulls = [
      ...Array.from({ length: 60 }, (_, index) => ({
        ...base,
        number: index + 1,
        state: "closed" as const,
        closed: "2026-12-15T08:00:00Z",
      })),
      { ...base, number: 61, title: "Les commandes", state: "open" },
      { ...base, number: 62, title: "Un fork", head: "panier", state: "open", fork: "ada" },
      {
        ...base,
        number: 63,
        title: "Fusionnée",
        state: "closed",
        closed: at,
        merged: at,
        mergeCommit: "c".repeat(40),
        mergedBy: "grace",
      },
    ];
    const { body } = await api().get(`/projects/${projectId}/merge-requests`).expect(200);
    const numbers = body.requests.map((one: { number: number }) => one.number);
    expect(numbers.slice(0, 4)).toEqual([62, 61, 63, 60]);
    expect(numbers).toHaveLength(63);
    expect(body.requests[1]).toEqual({
      number: 61,
      title: "Les commandes",
      source: "dev",
      target: "main",
      state: "open",
      author: { name: "ada", email: "" },
      createdAt: "2026-12-15T07:00:00.000Z",
      mergedAt: null,
      closedAt: null,
      merge: null,
      url: `${origin}/equipe/boutique/pulls/61`,
    });
    // From a fork: its branch is not one of the repository.
    expect(body.requests[0].source).toBe("ada:panier");
    expect(body.requests[2]).toMatchObject({
      state: "merged",
      mergedAt: "2026-12-15T09:00:00.000Z",
      closedAt: null,
      merge: { by: { name: "grace", email: "" }, commit: "c".repeat(40), method: "host" },
    });
    expect(body.requests[3]).toMatchObject({
      state: "closed",
      closedAt: "2026-12-15T08:00:00.000Z",
    });
    expect(asked.map((call) => call.path)).toEqual([
      "pulls?state=all&page=1&limit=50",
      "pulls?state=all&page=2&limit=50",
    ]);
    expect(asked[0]!.authorization).toBe(`token ${TOKEN}`);

    const missing = await api().get(`/projects/${projectId}/merge-requests/99`).expect(404);
    expect(missing.body.problem).toBe("not_found");
    // The host is their reference: the tool keeps none of them.
    expect(await db.select().from(mergeRequestsTable)).toEqual([]);
  });

  it("opens and closes a pull request on the host, and says why it refuses one", async () => {
    await project();
    await change("dev", { "a.ts": "a\n" }, "feat: a");
    const opened = answered(await open("dev", "main", "Les commandes"), 201);
    expect(opened).toMatchObject({
      number: 41,
      title: "Les commandes",
      source: "dev",
      target: "main",
      state: "open",
      author: { name: "jeton", email: "" },
      url: `${origin}/equipe/boutique/pulls/41`,
    });
    expect(asked.at(-1)).toMatchObject({
      method: "POST",
      path: "pulls",
      body: { title: "Les commandes", head: "dev", base: "main" },
    });

    const again = answered(await open("dev", "main"), 409);
    expect(again.problem).toBe("merge_request_exists");
    // The number of the pull request, not the ids of the host's words.
    expect(again.message).toContain("#41");
    // `staging` before its first promotion: the host opens no pull request into it.
    expect(answered(await open("dev", "staging"), 409).problem).toBe("target_absent");
    expect(answered(await open("ailleurs", "main"), 404).problem).toBe("not_found");

    const closed = answered(
      await api().post(`/projects/${projectId}/merge-requests/41/close`),
      200,
    );
    expect(closed).toMatchObject({ state: "closed" });
    expect(await db.select().from(mergeRequestsTable)).toEqual([]);
  });

  it("merges by the host's own fast-forward when it can, else by its merge commit, and never by a push", async () => {
    await project();
    await change("dev", { "a.ts": "a\n" }, "feat: a");
    answered(await open("dev", "main"), 201);
    const dev = head("dev")!;
    const pushes = executor.merges.length;

    const forwarded = answered(await merge(41), 200);
    expect(forwarded).toMatchObject({
      number: 41,
      state: "merged",
      merge: { by: grace, commit: dev, method: "fast_forward" },
    });
    expect(asked.find((call) => call.path.endsWith("/merge"))?.body).toEqual({
      Do: "fast-forward-only",
      head_commit_id: dev,
      delete_branch_after_merge: false,
    });
    expect(remote().branches.get("main")).toBe(dev);
    expect(head("main")).toBe(dev);
    // The host sees it merged: a push would have left it open.
    const read = await api().get(`/projects/${projectId}/merge-requests/41`).expect(200);
    expect(read.body).toMatchObject({ state: "merged", merge: { commit: dev, method: "host" } });

    // A repository whose settings refuse the style: the host's merge commit.
    styles = new Set(["merge"]);
    asked.length = 0;
    await change("dev", { "b.ts": "b\n" }, "feat: b");
    answered(await open("dev", "main"), 201);
    const merged = answered(await merge(42), 200);
    expect(styled()).toEqual(["fast-forward-only", "merge"]);
    expect(merged.merge.method).toBe("merge_commit");
    expect(merged.merge.commit).toBe(remote().branches.get("main"));
    expect(executor.reaches(merged.merge.commit, head("dev")!)).toBe(true);
    expect(head("main")).toBe(merged.merge.commit);

    // Two branches that went apart: the merge commit at once.
    styles = new Set(["merge", "fast-forward-only"]);
    asked.length = 0;
    await change("dev", { "c.ts": "c\n" }, "feat: c");
    answered(await open("dev", "main"), 201);
    expect(answered(await merge(43), 200).merge.method).toBe("merge_commit");
    expect(styled()).toEqual(["merge"]);
    expect(executor.merges.length).toBe(pushes);

    // From a fork: neither compared nor merged.
    pulls.push({ ...pulls[0]!, number: 50, state: "open", merged: null, head: "x", fork: "ada" });
    const fork = await api().get(`/projects/${projectId}/merge-requests/50/comparison`).expect(409);
    expect(fork.body.problem).toBe("fork_request");
    expect(fork.body.message).toContain("ada:x");
  });

  it("says the host's refusals as it gives them, and moves nothing", async () => {
    await project();
    await change("dev", { "a.ts": "a\n" }, "feat: a");
    answered(await open("dev", "main"), 201);
    const main = remote().branches.get("main");

    notReady = "Does not have enough approvals";
    const refused = answered(await merge(41), 409);
    expect(refused).toMatchObject({
      problem: "host_refused",
      said: "Does not have enough approvals",
    });
    expect(remote().branches.get("main")).toBe(main);
    expect(pulls[0]!.state).toBe("open");
    notReady = undefined;

    const refusals: [number, string, string, string | undefined][] = [
      [401, "invalid username, password or token", "remote_auth", undefined],
      [
        403,
        "token does not have at least one of required scope(s)",
        "host_forbidden",
        "token does not have at least one of required scope(s)",
      ],
      [404, "The target couldn't be found.", "host_forbidden", undefined],
      [500, "", "remote_failed", undefined],
    ];
    for (const [status, message, problem, said] of refusals) {
      forced = { status, text: JSON.stringify({ message }) };
      const answer = await api().get(`/projects/${projectId}/merge-requests`).expect(424);
      expect(answer.body.problem).toBe(problem);
      expect(answer.body.said).toBe(said);
    }
    forced = undefined;
    reachable = false;
    const far = await api().get(`/projects/${projectId}/merge-requests`).expect(424);
    expect(far.body.problem).toBe("remote_unreachable");
    expect(far.body.message).toContain(name);
  });
});
