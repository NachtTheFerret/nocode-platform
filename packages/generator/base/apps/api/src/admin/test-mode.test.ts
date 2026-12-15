import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";

import { Controller, Get, type INestApplication, Module, Res } from "@nestjs/common";
import type { Db } from "@repo/db";
import { defineEvent, type Engine, sleep, Step } from "@repo/workflow";
import { sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { TEST_WRITES } from "#src/admin/test.controller";
import { createOpenApiDocument } from "#src/app.setup";
import { DB } from "#src/database";
import { testModeOpen } from "#src/env";
import { ADMIN_TEST_KEY, asAdmin, startApp } from "#src/testing";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { ENGINE, WorkflowsModule } from "#src/workflows/workflows.module";

const paid = defineEvent("test-mode-probe.paid", z.object({ order: z.int() }));
const moved = defineEvent("test-mode-probe.moved", z.object({}));

/** A label, then a long sleep: what the test mode stops and moves on in time. */
@Workflow({
  slug: "test-mode-probe-ship",
  trigger: { type: "event", event: paid.name },
  input: paid.schema,
})
class ShipWorkflow implements WorkflowRun<{ order: number }> {
  async run(input: { order: number }) {
    const label = await this.label(input.order);
    await sleep("1h", { key: "cool_down" });
    return { label };
  }

  @Step({ input: (order: number) => ({ carrier: "https://carrier.example/labels", order }) })
  async label(order: number) {
    return `label-${order}`;
  }
}

/** Durable in its first version, run in a request since: kept for the runs under way only. */
@Workflow({
  slug: "test-mode-probe-moved",
  version: 1,
  trigger: { type: "event", event: moved.name },
  input: moved.schema,
})
class MovedWorkflowV1 implements WorkflowRun {
  async run() {}
}

@Workflow({
  slug: "test-mode-probe-moved",
  version: 2,
  trigger: { type: "http" },
  input: z.object({}),
})
class MovedWorkflow implements WorkflowRun {
  async run() {}
}

/** Routes that close their connection: once the start of the answer is read, or before any. */
@Controller("test-mode-probe")
class BrokenRouteController {
  @Get("broken")
  probeBroken(@Res() response: ServerResponse) {
    response.writeHead(200, { "content-type": "text/plain" });
    response.write("the start of an answer");
    setTimeout(() => response.socket?.destroy(), 200);
  }

  @Get("closed")
  probeClosed(@Res() response: ServerResponse) {
    response.socket?.destroy();
  }
}

@Module({
  imports: [WorkflowsModule.forFeature({ events: [paid, moved] })],
  controllers: [BrokenRouteController],
  providers: [ShipWorkflow, MovedWorkflowV1, MovedWorkflow],
})
class ProbeModule {}

describe("the test mode of the admin API, in development", () => {
  let app: INestApplication;
  let engine: Engine;
  let db: Db;
  const call = (method: "get" | "put" | "post", path: string) => asAdmin(app, method, path);
  const runOf = async (id: string) => {
    const { body } = await call("get", `/admin/v1/runs/${id}`).expect(200);
    return body as { status: string; steps: { key: string; status: string }[] };
  };

  beforeAll(async () => {
    app = await startApp({ env: { ADMIN_API_KEY: ADMIN_TEST_KEY }, imports: [ProbeModule] });
    db = app.get<Db>(DB);
    await db.execute(
      sql`delete from wf.runs where workflow_id in (select id from wf.workflows where slug like 'test-mode-probe-%')`,
    );
    engine = app.get<Engine>(ENGINE);
    await engine.sync();
  });

  afterAll(async () => {
    await app.close();
  });

  it("opens the test mode, and says when the app started", async () => {
    const { body } = await call("get", "/admin/v1/meta").expect(200);
    expect(body).toMatchObject({ test: true, startedAt: expect.any(String) });
    expect(body.features).toContain("test");
  });

  it("stops a run at a breakpoint, with what its step is about to send, and lets it go on", async () => {
    const breakpoints = [{ workflow: "test-mode-probe-ship", step: "label" }];
    const { body: set } = await call("put", "/admin/v1/test/breakpoints")
      .send({ breakpoints })
      .expect(200);
    expect(set).toEqual({ breakpoints });
    expect((await call("get", "/admin/v1/test/breakpoints").expect(200)).body).toEqual({
      breakpoints,
    });

    const { body: started } = await call("post", "/admin/v1/test/runs")
      .send({ workflow: "test-mode-probe-ship", input: { order: 7 } })
      .expect(201);
    expect(await engine.execute(started.id)).toBe("suspended");
    const paused = await runOf(started.id);
    expect(paused.status).toBe("paused");
    expect(paused.steps).toEqual([expect.objectContaining({ key: "label", status: "pending" })]);
    const { body: step } = await call("get", `/admin/v1/runs/${started.id}/steps/label`).expect(
      200,
    );
    expect(step.input).toEqual({ carrier: "https://carrier.example/labels", order: 7 });

    // No body at all: to its end.
    await call("post", `/admin/v1/test/runs/${started.id}/resume`).expect(204);
    expect(await engine.execute(started.id)).toBe("suspended");
    expect((await runOf(started.id)).status).toBe("sleeping");
    // Not paused any more.
    await call("post", `/admin/v1/test/runs/${started.id}/resume`).send({}).expect(409);

    // « Avancer le temps »: the hour of sleep ends now.
    await call("post", `/admin/v1/test/runs/${started.id}/advance`).expect(204);
    expect(await engine.execute(started.id)).toBe("completed");
    await call("post", `/admin/v1/test/runs/${started.id}/advance`).expect(409);
    await call("put", "/admin/v1/test/breakpoints").send({ breakpoints: [] }).expect(200);
  });

  // It answered 500, which the console says « L'action a échoué. » of (test of 2026-12-15, L11).
  it("says a workflow is cut in place of starting it, and starts it once it is let go on", async () => {
    const start = () =>
      call("post", "/admin/v1/test/runs").send({
        workflow: "test-mode-probe-ship",
        input: { order: 7 },
      });
    await engine.actions.setEnabled("test-mode-probe-ship", false);
    try {
      const { body } = await start().expect(409);
      expect(body.message).toBe("The workflow test-mode-probe-ship is disabled");
    } finally {
      await engine.actions.setEnabled("test-mode-probe-ship", true);
    }
    await start().expect(201);
  });

  it("refuses a workflow it does not run, an input its workflow refuses, and a run of no workflow of its", async () => {
    await call("post", "/admin/v1/test/runs")
      .send({ workflow: "no-such-workflow", input: {} })
      .expect(404);
    // Its current version runs in a request: the one kept for the runs under way starts none.
    await call("post", "/admin/v1/test/runs")
      .send({ workflow: "test-mode-probe-moved", input: {} })
      .expect(404);
    await call("post", "/admin/v1/test/runs")
      .send({ workflow: "test-mode-probe-ship", input: { order: "seven" } })
      .expect(400);
    await call("post", "/admin/v1/test/runs/0198f0b2-0000-7000-8000-000000000999/resume")
      .send({})
      .expect(404);
    await call("put", "/admin/v1/test/breakpoints")
      .send({ breakpoints: Array.from({ length: 501 }, () => ({ workflow: "a", step: "b" })) })
      .expect(400);
  });

  it("emits an event it knows, and lists it with the emissions of the project", async () => {
    const { body: emitted } = await call("post", "/admin/v1/test/events")
      .send({ event: paid.name, payload: { order: 12 } })
      .expect(201);
    const { body } = await call("get", "/admin/v1/test/events?limit=100").expect(200);
    const mine = body.emissions.find((emission: { id: string }) => emission.id === emitted.id);
    expect(mine).toMatchObject({
      event: paid.name,
      payload: { order: 12 },
      sourceRunId: null,
      seq: expect.any(Number),
    });
    expect(body.last).toBeGreaterThanOrEqual(mine.seq);
    // Those after it: none of it.
    const after = await call("get", `/admin/v1/test/events?after=${mine.seq}`).expect(200);
    expect(after.body.emissions.map((emission: { id: string }) => emission.id)).not.toContain(
      emitted.id,
    );

    await call("post", "/admin/v1/test/events")
      .send({ event: "no-such.event", payload: {} })
      .expect(404);
    await call("post", "/admin/v1/test/events")
      .send({ event: paid.name, payload: { order: "twelve" } })
      .expect(400);
  });

  it("calls a route of the app as a client would, but never one of the admin API", async () => {
    const { body } = await call("post", "/admin/v1/test/request")
      .send({ method: "GET", path: "/health" })
      .expect(200);
    expect(body).toMatchObject({
      status: 200,
      contentType: expect.stringContaining("application/json"),
      truncated: false,
      ms: expect.any(Number),
    });
    expect(JSON.parse(body.body)).toMatchObject({ status: "ok" });

    // However the path writes it: its case, its dot segments, encoded or not, its backslashes.
    for (const path of [
      "/admin/v1/meta",
      "/Admin/v1/meta",
      "/x/../admin/v1/meta",
      "/%2e/admin/v1/meta",
      "/x\\..\\admin/v1/meta",
    ]) {
      await call("post", "/admin/v1/test/request").send({ method: "GET", path }).expect(400);
    }
    await call("post", "/admin/v1/test/request")
      .send({ method: "GET", path: "//elsewhere.example/" })
      .expect(400);
  });

  it("refuses a header fetch cannot send, and leaves out those of the transport", async () => {
    await call("post", "/admin/v1/test/request")
      .send({ method: "GET", path: "/health", headers: { "x-note": "€" } })
      .expect(400);
    const { body } = await call("post", "/admin/v1/test/request")
      .send({ method: "GET", path: "/health", headers: { expect: "100-continue" } })
      .expect(200);
    expect(body.status).toBe(200);
  });

  it("gives the start of an answer that breaks off, as far as it came", async () => {
    const { body } = await call("post", "/admin/v1/test/request")
      .send({ method: "GET", path: "/test-mode-probe/broken" })
      .expect(200);
    expect(body).toMatchObject({
      status: 200,
      body: "the start of an answer",
      truncated: true,
    });
  });

  it("says why a route closed its connection before it answered, not that it took too long", async () => {
    const { body } = await call("post", "/admin/v1/test/request")
      .send({ method: "GET", path: "/test-mode-probe/closed" })
      .expect(409);
    expect(body.message).toMatch(/^The route did not answer: /);
    expect(body.message).not.toContain("30 s");
  });

  it("takes the writes of the console from another site, but not the other writes", async () => {
    await call("put", "/admin/v1/test/breakpoints")
      .set("Origin", "https://outil.example.fr")
      .set("Sec-Fetch-Site", "cross-site")
      .send({ breakpoints: [] })
      .expect(200);
    await request(app.getHttpServer())
      .post("/health")
      .set("Origin", "https://outil.example.fr")
      .set("Sec-Fetch-Site", "cross-site")
      .expect(403);
  });

  it("lets every write of the test mode through from another site, to the key: 401, never 403", async () => {
    // From the OpenAPI document: a write added to the controller and not to TEST_WRITES fails.
    const { paths } = createOpenApiDocument(app);
    const writes = Object.entries(paths)
      .filter(([path]) => path.startsWith("/admin/v1/test/"))
      .flatMap(([path, operations]) =>
        (["post", "put", "patch", "delete"] as const)
          .filter((method) => operations[method] !== undefined)
          .map((method) => ({ method, path: path.replaceAll(/\{[^}]+\}/g, randomUUID()) })),
      );

    expect(writes).toHaveLength(TEST_WRITES.length);
    for (const { method, path } of writes) {
      await request(app.getHttpServer())
        [method](path)
        .set("Origin", "https://outil.example.fr")
        .set("Sec-Fetch-Site", "cross-site")
        .expect(401);
    }
  });

  it("needs the key, as the rest of the admin API", async () => {
    await request(app.getHttpServer()).get("/admin/v1/test/breakpoints").expect(401);
  });
});

/** Its routes answer 404, saying what opens them, and its meta says it is closed. */
async function expectClosed(app: INestApplication, message: RegExp) {
  const meta = await asAdmin(app, "get", "/admin/v1/meta").expect(200);
  expect(meta.body.test).toBe(false);
  for (const [method, path] of [
    ["get", "/admin/v1/test/breakpoints"],
    ["post", "/admin/v1/test/reset"],
    ["post", "/admin/v1/test/events"],
  ] as const) {
    const { body } = await asAdmin(app, method, path).expect(404);
    expect(body.message).toMatch(message);
  }
}

describe("the test mode of the admin API, in production", () => {
  it("is not there", async () => {
    const app = await startApp({ env: { ADMIN_API_KEY: ADMIN_TEST_KEY, NODE_ENV: "production" } });
    try {
      await expectClosed(app, /ADMIN_TEST_MODE=on/);
    } finally {
      await app.close();
    }
  });

  // The Dev of the platform: built and run in production, tested from the console.
  it("is there with ADMIN_TEST_MODE=on, its breakpoints in the engine, its writes cross-site refused", async () => {
    const app = await startApp({
      env: { ADMIN_API_KEY: ADMIN_TEST_KEY, NODE_ENV: "production", ADMIN_TEST_MODE: "on" },
      imports: [ProbeModule],
    });
    try {
      const meta = await asAdmin(app, "get", "/admin/v1/meta").expect(200);
      expect(meta.body).toMatchObject({ test: true, branch: null });
      expect(app.get<Engine>(ENGINE).test).toBeDefined();
      const breakpoints = [{ workflow: "test-mode-probe-ship", step: "label" }];
      await asAdmin(app, "put", "/admin/v1/test/breakpoints").send({ breakpoints }).expect(200);
      expect((await asAdmin(app, "get", "/admin/v1/test/breakpoints").expect(200)).body).toEqual({
        breakpoints,
      });
      // The console reaches it through the server of the tool, never from a page of its own:
      // in production, a write from another site stays refused.
      await asAdmin(app, "put", "/admin/v1/test/breakpoints")
        .set("Origin", "https://outil.example.fr")
        .set("Sec-Fetch-Site", "cross-site")
        .send({ breakpoints: [] })
        .expect(403);
    } finally {
      await app.close();
    }
  });
});

describe("the test mode of the admin API, in development with ADMIN_TEST_MODE=off", () => {
  it("is not there", async () => {
    const app = await startApp({ env: { ADMIN_API_KEY: ADMIN_TEST_KEY, ADMIN_TEST_MODE: "off" } });
    try {
      await expectClosed(app, /ADMIN_TEST_MODE=off/);
      expect(app.get<Engine>(ENGINE).test).toBeUndefined();
    } finally {
      await app.close();
    }
  });
});

describe("who opens the test mode", () => {
  it("opens it in development, and in production only when ADMIN_TEST_MODE says so", () => {
    expect(testModeOpen({ NODE_ENV: "development", ADMIN_TEST_MODE: undefined })).toBe(true);
    expect(testModeOpen({ NODE_ENV: "test", ADMIN_TEST_MODE: undefined })).toBe(true);
    expect(testModeOpen({ NODE_ENV: "production", ADMIN_TEST_MODE: undefined })).toBe(false);
    expect(testModeOpen({ NODE_ENV: "production", ADMIN_TEST_MODE: "on" })).toBe(true);
    expect(testModeOpen({ NODE_ENV: "development", ADMIN_TEST_MODE: "off" })).toBe(false);
  });
});
