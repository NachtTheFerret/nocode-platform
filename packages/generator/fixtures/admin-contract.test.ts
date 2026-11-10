// Copied into the API of the project that check-project creates, next to contract.ts, a copy of
// packages/schemas/src/admin.ts of the platform: the real answers of the admin API must pass the
// schemas the platform reads them with.
import { type INestApplication, Module } from "@nestjs/common";
import { defineEvent, type Engine, type WorkflowContext } from "@repo/workflow";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  adminRunSchema,
  adminRunsSchema,
  adminStepSchema,
  adminWorkflowsSchema,
} from "#src/admin/contract";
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
});
