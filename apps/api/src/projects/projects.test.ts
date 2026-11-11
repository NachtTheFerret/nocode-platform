import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import type { INestApplication } from "@nestjs/common";
import { type Db, environmentsTable, projectsTable } from "@repo/db";
import type {
  AdminEngine,
  AdminMeta,
  AdminRun,
  AdminRuns,
  AdminStep,
  AdminWorkflows,
} from "@repo/schemas";
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { DB } from "#src/database";
import { AdminClient } from "#src/projects/admin-client";
import { nowhere, startApp } from "#src/testing";

const SECRET = "ab".repeat(32);
const KEY = "a-key-of-the-admin-api-for-the-tests-only";
const RUN = "0198f0b2-7f1c-7a3e-9b2d-4c5e6f708192";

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

/**
 * How the admin API of the test answers: as it should, as a project of revision 0 (no `meta`),
 * as one that refuses what it is sent (400), or as each failure of a real one.
 */
let mode: "ok" | "old" | "refuses" | "refuses-all" | "closed" | "garbage" | "redirect" | "silent" =
  "ok";
const received: { path: string; query: string; authorization: string | undefined }[] = [];
const adminApi = createServer((incoming, response) => {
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
  if (mode === "redirect") {
    return response.writeHead(302, { location: "/elsewhere" }).end();
  }
  if (mode === "closed") {
    return answer(404, { statusCode: 404, message: "Not Found" });
  }
  if (incoming.headers.authorization !== `Bearer ${KEY}`) {
    return answer(401, { statusCode: 401, message: "A key of the admin API is expected" });
  }
  if (mode === "garbage") {
    return answer(200, { something: "else" });
  }
  if (mode === "refuses-all" || (mode === "refuses" && url.pathname === "/admin/v1/runs")) {
    return answer(400, { statusCode: 400, message: "status: Invalid option" });
  }
  const old = mode === "old";
  if (old && ["/admin/v1/meta", "/admin/v1/engine"].includes(url.pathname)) {
    return answer(404, { statusCode: 404, message: `Cannot GET ${url.pathname}` });
  }
  const active = !old && url.searchParams.get("counts") === "active";
  const routes: Record<string, unknown> = {
    "/admin/v1/meta": meta,
    "/admin/v1/engine": engine,
    "/admin/v1/workflows": active ? activeWorkflows : workflows,
    "/admin/v1/runs": runs,
    [`/admin/v1/runs/${RUN}`]: run,
    [`/admin/v1/runs/${RUN}/steps/label`]: step,
    [`/admin/v1/runs/${RUN}/steps/notify.3.send:mail#1`]: { ...step, key: "notify.3.send:mail#1" },
  };
  const body = routes[decodeURIComponent(url.pathname)];
  return body === undefined
    ? answer(404, { statusCode: 404, message: "No such run" })
    : answer(200, body);
});

describe("the projects of the platform and their environments", () => {
  let app: INestApplication;
  let db: Db;
  let adminUrl: string;

  const api = () => request(app.getHttpServer());

  async function project(name = "Boutique") {
    const { body } = await api().post("/projects").send({ name }).expect(201);
    return body.id as string;
  }

  async function environment(
    projectId: string,
    { url = adminUrl, key = KEY, name = "Local" } = {},
  ) {
    const { body } = await api()
      .post(`/projects/${projectId}/environments`)
      .send({ name, url, key })
      .expect(201);
    return body.id as string;
  }

  beforeAll(async () => {
    adminApi.listen(0, "127.0.0.1");
    await once(adminApi, "listening");
    adminUrl = `http://127.0.0.1:${(adminApi.address() as AddressInfo).port}`;
    app = await startApp({ env: { ENVIRONMENT_KEYS_SECRET: SECRET } });
    db = app.get<Db>(DB);
  });

  beforeEach(async () => {
    mode = "ok";
    received.length = 0;
    app.get(AdminClient).forget();
    await db.delete(projectsTable);
  });

  afterAll(async () => {
    await app.close();
    adminApi.closeAllConnections();
    adminApi.close();
  });

  it("creates a project and its environments, and never gives back a key", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId, { url: `${adminUrl}/admin/v1/` });

    const { body } = await api().get("/projects").expect(200);

    expect(body.projects).toEqual([
      expect.objectContaining({
        id: projectId,
        name: "Boutique",
        environments: [
          { id: environmentId, name: "Local", url: adminUrl, createdAt: expect.any(String) },
        ],
      }),
    ]);
    expect(JSON.stringify(body)).not.toContain(KEY);
    const [row] = await db
      .select({ adminKey: environmentsTable.adminKey })
      .from(environmentsTable)
      .where(eq(environmentsTable.id, environmentId));
    // Sealed: a copy of the database gives no key.
    expect(row?.adminKey).not.toContain(KEY);
    expect(row?.adminKey.startsWith("v1.")).toBe(true);
  });

  it.each([
    ["a project without a name", "/projects", { name: "  " }],
    [
      "an environment whose key is too short",
      "environments",
      { name: "Local", url: "http://localhost:3000", key: "short" },
    ],
    [
      "an environment at an address that is no http",
      "environments",
      { name: "Local", url: "ftp://host", key: KEY },
    ],
    [
      "an environment without a name",
      "environments",
      { name: "", url: "http://localhost:3000", key: KEY },
    ],
  ])("refuses %s", async (_name, path, payload) => {
    const target = path === "/projects" ? path : `/projects/${await project()}/environments`;

    await api().post(target).send(payload).expect(400);
  });

  it("refuses two environments of one name in a project", async () => {
    const projectId = await project();
    await environment(projectId);

    await api()
      .post(`/projects/${projectId}/environments`)
      .send({ name: "Local", url: adminUrl, key: KEY })
      .expect(409);
  });

  it("says an environment is up, with all its runs by status, and calls it with its key", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);

    const { body } = await api()
      .get(`/projects/${projectId}/environments/${environmentId}/state`)
      .expect(200);

    expect(body).toEqual({
      state: "up",
      runs: { running: 1, waiting: 1 },
      counts: "active",
      recent: { hours: 24, runs: 9, failed: 1 },
      workflows: 2,
      revision: 1,
    });
    expect(received).toEqual([
      { path: "/admin/v1/meta", query: "", authorization: `Bearer ${KEY}` },
      { path: "/admin/v1/workflows", query: "?counts=active", authorization: `Bearer ${KEY}` },
    ]);
  });

  it("reads a project of revision 0, which has no meta, with all its counts", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    const base = `/projects/${projectId}/environments/${environmentId}`;
    mode = "old";

    const state = await api().get(`${base}/state`).expect(200);
    const read = await api().get(`${base}/meta`).expect(200);
    const engineOf = await api().get(`${base}/engine`).expect(502);

    expect(state.body).toEqual({
      state: "up",
      runs: { completed: 5, failed: 1, waiting: 1 },
      counts: "all",
      recent: null,
      workflows: 2,
      revision: 0,
    });
    expect(read.body).toMatchObject({ revision: 0, features: [] });
    expect(engineOf.body).toMatchObject({ statusCode: 502, problem: "outdated" });
    // What it said of its revision is kept: the meta is asked once.
    expect(received.filter((call) => call.path === "/admin/v1/meta")).toHaveLength(1);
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

  it("answers 400 when the project refuses what the platform sends", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    mode = "refuses";

    const { body } = await api()
      .get(`/projects/${projectId}/environments/${environmentId}/runs?status=failed`)
      .expect(400);

    expect(body.message).toMatch(/refuses this request: status: Invalid option/);
  });

  it("keeps a 400 of the project a problem of the environment where the platform made the request", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    mode = "refuses-all";

    const { body } = await api()
      .get(`/projects/${projectId}/environments/${environmentId}/state`)
      .expect(200);

    expect(body).toEqual({ state: "failed", message: "The admin API answered 400" });
  });

  it.each([
    ["refuses the key", { key: "another-key-of-the-admin-api-entirely" }, "ok", "refused"],
    ["has its admin API closed", {}, "closed", "closed"],
    ["answers out of the contract", {}, "garbage", "incompatible"],
    ["is not there", { url: `http://${nowhere}` }, "ok", "unreachable"],
  ] as const)(
    "says what is wrong with an environment that %s",
    async (_name, options, answers, state) => {
      const projectId = await project();
      const environmentId = await environment(projectId, options);
      mode = answers;

      const { body } = await api()
        .get(`/projects/${projectId}/environments/${environmentId}/state`)
        .expect(200);

      expect(body).toEqual({ state, message: expect.any(String) });
    },
  );

  it("does not follow a redirect, which could carry the key elsewhere", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    mode = "redirect";

    const { body } = await api()
      .get(`/projects/${projectId}/environments/${environmentId}/state`)
      .expect(200);

    expect(body).toEqual({ state: "failed", message: expect.stringMatching(/redirect/) });
    expect(received.map((item) => item.path)).toEqual(["/admin/v1/meta"]);
  });

  it(
    "gives up on an environment that does not answer within 5 s",
    { timeout: 10_000 },
    async () => {
      const projectId = await project();
      const environmentId = await environment(projectId);
      mode = "silent";
      const started = Date.now();

      const { body } = await api()
        .get(`/projects/${projectId}/environments/${environmentId}/state`)
        .expect(200);

      expect(body).toEqual({ state: "unreachable", message: expect.stringMatching(/within 5 s/) });
      expect(Date.now() - started).toBeLessThan(7000);
    },
  );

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

  it("answers 502 with the problem when the environment cannot be read", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId, {
      key: "another-key-of-the-admin-api-entirely",
    });

    const { body } = await api()
      .get(`/projects/${projectId}/environments/${environmentId}/runs`)
      .expect(502);

    expect(body).toEqual({ statusCode: 502, problem: "refused", message: expect.any(String) });
  });

  it("answers 404 for a run the environment does not have, a project or an environment that does not exist", async () => {
    const projectId = await project();
    const environmentId = await environment(projectId);
    const other = "0198f0b2-7f1c-7a3e-9b2d-000000000000";

    await api()
      .get(`/projects/${projectId}/environments/${environmentId}/runs/${other}`)
      .expect(404);
    await api().get(`/projects/${projectId}/environments/${other}/state`).expect(404);
    await api().get(`/projects/${other}/environments/${environmentId}/state`).expect(404);
    await api()
      .post(`/projects/${other}/environments`)
      .send({ name: "Local", url: adminUrl, key: KEY })
      .expect(404);
  });

  it("removes an environment, and a project with its environments", async () => {
    const projectId = await project();
    const kept = await environment(projectId, { name: "Production" });
    const removed = await environment(projectId);

    await api().delete(`/projects/${projectId}/environments/${removed}`).expect(204);
    await api().get(`/projects/${projectId}/environments/${removed}/state`).expect(404);
    await api().delete(`/projects/${projectId}`).expect(204);

    await api().get(`/projects/${projectId}/environments/${kept}/state`).expect(404);
    expect(await db.select().from(environmentsTable)).toEqual([]);
  });
});
