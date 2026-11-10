import { randomUUID } from "node:crypto";

import { type INestApplication, Module } from "@nestjs/common";
import { defineEvent, type Engine, type WorkflowContext } from "@repo/workflow";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { startApp } from "#src/testing";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { ENGINE, WorkflowsModule } from "#src/workflows/workflows.module";

const KEY = "a-key-of-the-admin-api-for-the-tests-only";

const pinged = defineEvent("admin-probe.pinged", z.object({ order: z.int() }));

/** A step that gives a date and a bigint, then a long sleep: the run stays asleep. */
@Workflow({
  slug: "admin-probe-ship",
  trigger: { type: "event", event: pinged.name },
  input: pinged.schema,
})
class ShipWorkflow implements WorkflowRun<{ order: number }> {
  async run(ctx: WorkflowContext, input: { order: number }) {
    await ctx.step("label", async () => ({ at: new Date("2026-01-02T03:04:05.000Z"), id: 10n }), {
      input: () => input,
    });
    await ctx.sleep("nap", "1h");
  }
}

@Module({
  imports: [WorkflowsModule.forFeature({ events: [pinged] })],
  providers: [ShipWorkflow],
})
class ProbeModule {}

describe("the admin API", () => {
  let app: INestApplication;
  let runId: string;

  /** With the key of the tests, another one, or none (null). */
  const get = (path: string, key: string | null = KEY) => {
    const call = request(app.getHttpServer()).get(path);
    return key === null ? call : call.set("authorization", `Bearer ${key}`);
  };

  beforeAll(async () => {
    app = await startApp({ env: { ADMIN_API_KEY: KEY }, imports: [ProbeModule] });
    const engine = app.get<Engine>(ENGINE);
    await engine.sync();
    // Run by hand, so that no worker of the tests decides when it moves.
    runId = await engine.trigger("admin-probe-ship", { order: 7 });
    await engine.execute(runId);
  });

  afterAll(async () => {
    await app.close();
  });

  it("refuses a request without the key, or with another one", async () => {
    await get("/admin/v1/runs", null).expect(401);
    await get("/admin/v1/runs", "another-key-of-the-admin-api-entirely").expect(401);
    await get(`/admin/v1/runs/${runId}`, "").expect(401);
  });

  it("lists the workflows of the project, with their versions and their runs by status", async () => {
    const { body } = await get("/admin/v1/workflows").expect(200);
    const ship = body.workflows.find(
      (workflow: { slug: string }) => workflow.slug === "admin-probe-ship",
    );

    expect(ship).toMatchObject({
      enabled: true,
      currentVersion: 1,
      versions: [{ version: 1, status: "active", trigger: "event" }],
    });
    expect(ship.runs.sleeping).toBeGreaterThanOrEqual(1);
  });

  it("lists the runs of a workflow, the most recent first", async () => {
    const { body } = await get("/admin/v1/runs?workflow=admin-probe-ship&limit=1").expect(200);

    expect(body.runs).toEqual([expect.objectContaining({ id: runId, status: "sleeping" })]);
    expect(typeof body.runs[0].createdAt).toBe("string");
    expect(body).toHaveProperty("next");
  });

  it("reads a run and its timeline", async () => {
    const { body } = await get(`/admin/v1/runs/${runId}`).expect(200);

    expect(body).toMatchObject({ id: runId, workflow: "admin-probe-ship", input: { order: 7 } });
    expect(
      body.steps.map((step: { key: string; status: string }) => [step.key, step.status]),
    ).toEqual([
      ["label", "completed"],
      ["nap", "pending"],
    ]);
    expect(Number.isNaN(Date.parse(body.wakeAt))).toBe(false);
  });

  it("reads a step, with what it gave as plain JSON", async () => {
    const { body } = await get(`/admin/v1/runs/${runId}/steps/label`).expect(200);

    expect(body).toMatchObject({
      key: "label",
      input: { order: 7 },
      output: { at: "2026-01-02T03:04:05.000Z", id: "10" },
    });
  });

  it("answers 404 for what does not exist, and 400 for what is no id or no limit", async () => {
    await get(`/admin/v1/runs/${randomUUID()}`).expect(404);
    await get(`/admin/v1/runs/${runId}/steps/nothing`).expect(404);
    await get("/admin/v1/runs/not-an-id").expect(400);
    await get("/admin/v1/runs?limit=0").expect(400);
    await get("/admin/v1/runs?status=asleep").expect(400);
  });
});

describe("the admin API without ADMIN_API_KEY", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await startApp({ env: { ADMIN_API_KEY: "" } });
  });

  afterAll(async () => {
    await app.close();
  });

  it("is closed: it answers as a route that does not exist, key or not", async () => {
    await request(app.getHttpServer()).get("/admin/v1/runs").expect(404);
    await request(app.getHttpServer())
      .get("/admin/v1/workflows")
      .set("authorization", `Bearer ${KEY}`)
      .expect(404);
  });
});
