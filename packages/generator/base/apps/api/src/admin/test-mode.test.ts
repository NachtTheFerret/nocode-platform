import { type INestApplication, Module } from "@nestjs/common";
import type { Db } from "@repo/db";
import { defineEvent, type Engine, type WorkflowContext } from "@repo/workflow";
import { sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { DB } from "#src/database";
import { startApp } from "#src/testing";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { ENGINE, WorkflowsModule } from "#src/workflows/workflows.module";

const KEY = "a-key-of-the-admin-api-for-the-tests-only";

const paid = defineEvent("test-mode-probe.paid", z.object({ order: z.int() }));

/** A label, then a long sleep: what the test mode stops and moves on in time. */
@Workflow({
  slug: "test-mode-probe-ship",
  trigger: { type: "event", event: paid.name },
  input: paid.schema,
})
class ShipWorkflow implements WorkflowRun<{ order: number }> {
  async run(ctx: WorkflowContext, input: { order: number }) {
    const label = await ctx.step("label", async () => `label-${input.order}`, {
      input: () => ({ carrier: "https://carrier.example/labels", order: input.order }),
    });
    await ctx.sleep("cool_down", "1h");
    return { label };
  }
}

@Module({
  imports: [WorkflowsModule.forFeature({ events: [paid] })],
  providers: [ShipWorkflow],
})
class ProbeModule {}

describe("the test mode of the admin API, in development", () => {
  let app: INestApplication;
  let engine: Engine;
  let db: Db;
  const call = (method: "get" | "put" | "post", path: string) =>
    request(app.getHttpServer())[method](path).set("authorization", `Bearer ${KEY}`);
  const runOf = async (id: string) => {
    const { body } = await call("get", `/admin/v1/runs/${id}`).expect(200);
    return body as { status: string; steps: { key: string; status: string }[] };
  };

  beforeAll(async () => {
    app = await startApp({ env: { ADMIN_API_KEY: KEY }, imports: [ProbeModule] });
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

    await call("post", `/admin/v1/test/runs/${started.id}/resume`).send({}).expect(204);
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

  it("refuses a workflow it does not run, an input its workflow refuses, and a run of no workflow of its", async () => {
    await call("post", "/admin/v1/test/runs")
      .send({ workflow: "no-such-workflow", input: {} })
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

    await call("post", "/admin/v1/test/request")
      .send({ method: "GET", path: "/admin/v1/meta" })
      .expect(400);
    await call("post", "/admin/v1/test/request")
      .send({ method: "GET", path: "//elsewhere.example/" })
      .expect(400);
  });

  it("takes the writes of the console from another site, but not the other writes", async () => {
    await call("put", "/admin/v1/test/breakpoints")
      .set("Origin", "https://outil.example.fr")
      .set("Sec-Fetch-Site", "cross-site")
      .send({ breakpoints: [] })
      .expect(200);
    await request(app.getHttpServer())
      .post("/admin/v1/test/reset")
      .set("Origin", "https://outil.example.fr")
      .set("Sec-Fetch-Site", "cross-site")
      .expect(401);
    await request(app.getHttpServer())
      .post("/health")
      .set("Origin", "https://outil.example.fr")
      .set("Sec-Fetch-Site", "cross-site")
      .expect(403);
  });

  it("needs the key, as the rest of the admin API", async () => {
    await request(app.getHttpServer()).get("/admin/v1/test/breakpoints").expect(401);
  });
});

describe("the test mode of the admin API, in production", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await startApp({ env: { ADMIN_API_KEY: KEY, NODE_ENV: "production" } });
  });

  afterAll(async () => {
    await app.close();
  });

  it("is not there", async () => {
    const server = app.getHttpServer();
    const meta = await request(server)
      .get("/admin/v1/meta")
      .set("authorization", `Bearer ${KEY}`)
      .expect(200);
    expect(meta.body.test).toBe(false);
    for (const [method, path] of [
      ["get", "/admin/v1/test/breakpoints"],
      ["post", "/admin/v1/test/reset"],
      ["post", "/admin/v1/test/events"],
    ] as const) {
      await request(server)[method](path).set("authorization", `Bearer ${KEY}`).expect(404);
    }
  });
});
