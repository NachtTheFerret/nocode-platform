// Copied into the API of the project that check-project creates, next to contract.ts, a copy of
// packages/schemas/src/admin.ts of the platform: the real answers of the admin API must pass the
// schemas the platform reads them with.
import { type INestApplication, Module } from "@nestjs/common";
import type { Db } from "@repo/db";
import { defineEvent, type Engine, type WorkflowContext } from "@repo/workflow";
import { sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  ADMIN_FEATURES,
  adminEngineSchema,
  adminMetaSchema,
  adminRunSchema,
  adminRunsSchema,
  adminStepSchema,
  adminWorkflowsSchema,
} from "#src/admin/contract";
import { DB } from "#src/database";
import { startApp } from "#src/testing";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { ENGINE, WorkflowsModule } from "#src/workflows/workflows.module";

const KEY = "a-key-of-the-admin-api-for-the-contract";
const paid = defineEvent("contract-probe.paid", z.object({ order: z.int() }));

/** A step that gives a date and a bigint, a failure skipped, then a wait: every kind of row. */
@Workflow({
  slug: "contract-probe",
  trigger: { type: "event", event: paid.name },
  input: paid.schema,
})
class ProbeWorkflow implements WorkflowRun<{ order: number }> {
  async run(ctx: WorkflowContext, input: { order: number }) {
    await ctx.step("label", async () => ({ at: new Date("2026-01-02T03:04:05.000Z"), id: 10n }), {
      input: () => input,
    });
    await ctx.step(
      "flaky",
      async () => {
        throw new Error("the carrier answered 500");
      },
      { onFailure: { action: "skip", value: null } },
    );
    await ctx.waitFor("paid", paid.name, { match: { order: input.order }, timeout: "1h" });
  }
}

@Module({ imports: [WorkflowsModule.forFeature({ events: [paid] })], providers: [ProbeWorkflow] })
class ProbeModule {}

describe("the admin API, as the platform reads it", () => {
  let app: INestApplication;
  let runId: string;
  const get = (path: string) =>
    request(app.getHttpServer()).get(path).set("authorization", `Bearer ${KEY}`).expect(200);

  beforeAll(async () => {
    app = await startApp({ env: { ADMIN_API_KEY: KEY }, imports: [ProbeModule] });
    // What an earlier pass on this database left of the probe: the counts start from nothing.
    await app
      .get<Db>(DB)
      .execute(
        sql`delete from wf.runs where workflow_id in (select id from wf.workflows where slug = 'contract-probe')`,
      );
    const engine = app.get<Engine>(ENGINE);
    await engine.sync();
    runId = await engine.trigger("contract-probe", { order: 3 });
    await engine.execute(runId);
  });

  afterAll(async () => {
    await app.close();
  });

  it("gives workflows, runs, a run and its steps in the shape the platform expects", async () => {
    const workflows = adminWorkflowsSchema.parse((await get("/admin/v1/workflows")).body);
    const runs = adminRunsSchema.parse((await get("/admin/v1/runs?workflow=contract-probe")).body);
    const run = adminRunSchema.parse((await get(`/admin/v1/runs/${runId}`)).body);

    expect(workflows.workflows.map((workflow) => workflow.slug)).toContain("contract-probe");
    expect(runs.runs.map((item) => item.id)).toContain(runId);
    expect(run.steps.map((step) => [step.key, step.kind])).toEqual([
      ["label", "step"],
      ["flaky", "step"],
      ["paid", "wait"],
    ]);
    for (const key of ["label", "flaky", "paid"]) {
      adminStepSchema.parse((await get(`/admin/v1/runs/${runId}/steps/${key}`)).body);
    }
  });

  it("serves the revision the platform knows, with every feature it reads", async () => {
    const meta = adminMetaSchema.parse((await get("/admin/v1/meta")).body);
    const active = adminWorkflowsSchema.parse(
      (await get("/admin/v1/workflows?counts=active")).body,
    );
    const engine = adminEngineSchema.parse((await get("/admin/v1/engine")).body);
    const run = adminRunSchema.parse((await get(`/admin/v1/runs/${runId}`)).body);

    expect(meta.revision).toBe(1);
    expect(meta.features).toEqual([...ADMIN_FEATURES]);
    const probe = active.workflows.find((workflow) => workflow.slug === "contract-probe");
    expect(probe).toMatchObject({ counts: "active", runs: { waiting: 1 } });
    expect(probe?.recent?.runs).toBeGreaterThanOrEqual(1);
    expect(engine.openWaits).toBeGreaterThanOrEqual(1);
    expect(run.now).toEqual(expect.any(String));
    expect(run.steps.map((step) => [step.key, step.role, step.error?.message ?? null])).toEqual([
      ["label", "step", null],
      ["flaky", "step", "the carrier answered 500"],
      ["paid", "wait", null],
    ]);
  });
});
