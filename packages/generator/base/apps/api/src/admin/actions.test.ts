import { randomUUID } from "node:crypto";

import type { INestApplication } from "@nestjs/common";
import { Module } from "@nestjs/common";
import type { Db } from "@repo/db";
import { defineEvent, type Engine, sleep, Step } from "@repo/workflow";
import { sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { RUN_ACTIONS } from "#src/admin/actions.controller";
import { createOpenApiDocument } from "#src/app.setup";
import { DB } from "#src/database";
import { ADMIN_TEST_KEY, asAdmin, startApp } from "#src/testing";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { ENGINE, WorkflowsModule } from "#src/workflows/workflows.module";

const ordered = defineEvent("actions-probe.ordered", z.object({ order: z.int() }));

/** A label, then a long sleep: what the actions stop, resume and cancel. */
@Workflow({
  slug: "actions-probe-ship",
  trigger: { type: "event", event: ordered.name },
  input: ordered.schema,
})
class ShipWorkflow implements WorkflowRun<{ order: number }> {
  async run(input: { order: number }) {
    const label = await this.label(input.order);
    await sleep("1h", { key: "cool_down" });
    return { label };
  }

  @Step()
  async label(order: number) {
    return `label-${order}`;
  }
}

/** Fails as long as the test says, at its second step. */
const charging = { declined: true };

@Workflow({
  slug: "actions-probe-charge",
  trigger: { type: "event", event: ordered.name },
  input: ordered.schema,
})
class ChargeWorkflow implements WorkflowRun<{ order: number }> {
  async run(input: { order: number }) {
    await this.reserve(input.order);
    return this.charge(input.order);
  }

  @Step()
  async reserve(order: number) {
    return order;
  }

  @Step()
  async charge(order: number) {
    if (charging.declined) {
      throw new Error("card declined");
    }
    return `charged-${order}`;
  }
}

@Workflow({ slug: "actions-probe-lookup", trigger: { type: "http" }, input: z.object({}) })
class LookupWorkflow implements WorkflowRun {
  async run() {
    return 1;
  }
}

@Module({
  imports: [WorkflowsModule.forFeature({ events: [ordered] })],
  providers: [ShipWorkflow, ChargeWorkflow, LookupWorkflow],
})
class ProbeModule {}

describe("the actions of the admin API on the runs", () => {
  let app: INestApplication;
  let engine: Engine;
  const call = (method: "get" | "put" | "post", path: string) => asAdmin(app, method, path);
  const runOf = async (id: string) => {
    const { body } = await call("get", `/admin/v1/runs/${id}`).expect(200);
    return body as { status: string; input: unknown; steps: { key: string; status: string }[] };
  };
  const trigger = (slug: string, order: number) => engine.trigger(slug, { order });

  beforeAll(async () => {
    app = await startApp({ env: { ADMIN_API_KEY: ADMIN_TEST_KEY }, imports: [ProbeModule] });
    const db = app.get<Db>(DB);
    await db.execute(
      sql`delete from wf.runs where workflow_id in (select id from wf.workflows where slug like 'actions-probe-%')`,
    );
    engine = app.get<Engine>(ENGINE);
    await engine.sync();
    await db.execute(sql`update wf.workflows set enabled = true where slug like 'actions-probe-%'`);
  });

  afterAll(async () => {
    await app.close();
  });

  it("says it serves them", async () => {
    const { body } = await call("get", "/admin/v1/meta").expect(200);
    expect(body.features).toContain("actions");
  });

  it("pauses a run that sleeps, resumes it, then cancels it", async () => {
    const id = await trigger("actions-probe-ship", 7);
    expect(await engine.execute(id)).toBe("suspended");

    const { body: paused } = await call("post", `/admin/v1/runs/${id}/pause`).expect(200);
    expect(paused).toEqual({ id, status: "paused", stopping: false });
    // Already paused: nothing changes.
    await call("post", `/admin/v1/runs/${id}/pause`).expect(200);
    expect((await runOf(id)).status).toBe("paused");

    const { body: resumed } = await call("post", `/admin/v1/runs/${id}/resume`).expect(200);
    expect(resumed).toEqual({ id, status: "pending", stopping: false });
    expect(await engine.execute(id)).toBe("suspended");
    expect((await runOf(id)).status).toBe("sleeping");
    const { body: notPaused } = await call("post", `/admin/v1/runs/${id}/resume`).expect(409);
    expect(notPaused.message).toBe("The run is sleeping, not paused");

    const { body: cancelled } = await call("post", `/admin/v1/runs/${id}/cancel`).expect(200);
    expect(cancelled).toEqual({ id, status: "cancelled", stopping: false });
    const { body: over } = await call("post", `/admin/v1/runs/${id}/pause`).expect(409);
    expect(over.message).toBe("The run is cancelled: it cannot be paused");
  });

  it("retries a failed run from its step that failed, and relaunches it with the same input", async () => {
    charging.declined = true;
    const id = await trigger("actions-probe-charge", 9);
    expect(await engine.execute(id)).toBe("failed");

    charging.declined = false;
    const { body: retried } = await call("post", `/admin/v1/runs/${id}/retry`).expect(200);
    expect(retried).toEqual({ id, status: "pending", stopping: false });
    expect(await engine.execute(id)).toBe("completed");
    const { body: done } = await call("post", `/admin/v1/runs/${id}/retry`).expect(409);
    expect(done.message).toBe("The run is completed: only a failed run is retried");

    const { body: relaunched } = await call("post", `/admin/v1/runs/${id}/relaunch`).expect(201);
    expect(relaunched.id).not.toBe(id);
    expect((await runOf(relaunched.id)).input).toEqual({ order: 9 });
    expect(await engine.execute(relaunched.id)).toBe("completed");
  });

  it("refuses to relaunch an input the current version of its workflow refuses: 400, no run", async () => {
    const id = await trigger("actions-probe-ship", 11);
    // Kept by an older version that took a text: the current one takes a number.
    await app
      .get<Db>(DB)
      .execute(sql`update wf.runs set input = '{"order":"eleven"}'::jsonb where id = ${id}`);
    // Of its workflow only, the one a relaunch would start: the other files of tests start runs of
    // theirs in this database meanwhile.
    const count = async () => {
      const { rows } = await app.get<Db>(DB).execute<{ count: number }>(sql`
        select count(*)::int as count from wf.runs
        where workflow_id = (select workflow_id from wf.runs where id = ${id})
      `);
      return rows[0]?.count;
    };
    const before = await count();
    expect(before).toBeGreaterThan(0);

    await call("post", `/admin/v1/runs/${id}/relaunch`).expect(400);
    expect(await count()).toBe(before);
  });

  it("cuts a workflow and lets it go on again; never one of a route", async () => {
    const id = await trigger("actions-probe-ship", 3);

    const { body: cut } = await call("put", "/admin/v1/workflows/actions-probe-ship/enabled")
      .send({ enabled: false })
      .expect(200);
    expect(cut).toEqual({ slug: "actions-probe-ship", enabled: false });
    const { body: workflows } = await call("get", "/admin/v1/workflows").expect(200);
    expect(
      workflows.workflows.find((workflow: { slug: string }) => workflow.slug === cut.slug),
    ).toMatchObject({ enabled: false });
    const { body: refused } = await call("post", `/admin/v1/runs/${id}/relaunch`).expect(409);
    expect(refused.message).toBe("The workflow actions-probe-ship is disabled");

    await call("put", "/admin/v1/workflows/actions-probe-ship/enabled")
      .send({ enabled: true })
      .expect(200);
    await call("post", `/admin/v1/runs/${id}/relaunch`).expect(201);

    const { body: route } = await call("put", "/admin/v1/workflows/actions-probe-lookup/enabled")
      .send({ enabled: false })
      .expect(409);
    expect(route.message).toMatch(/^actions-probe-lookup runs in the requests of its route/);
    await call("put", "/admin/v1/workflows/actions-probe-ship/enabled").send({}).expect(400);
    await call("put", "/admin/v1/workflows/no-such-workflow/enabled")
      .send({ enabled: false })
      .expect(404);
  });

  it("is a 404 for a run of no workflow of this app, a 400 for an id that is not one", async () => {
    for (const action of ["cancel", "pause", "resume", "retry", "relaunch"]) {
      await call("post", `/admin/v1/runs/${randomUUID()}/${action}`).expect(404);
    }
    await call("post", "/admin/v1/runs/not-an-id/cancel").expect(400);
  });

  it("lets every action through from another site in development, to the key: 401, never 403", async () => {
    // From the OpenAPI document: an action added to the controller and not to RUN_ACTIONS fails.
    const { paths } = createOpenApiDocument(app);
    const writes = Object.entries(paths)
      .filter(
        ([path]) =>
          /^\/admin\/v1\/runs\/\{id\}\/[a-z]+$/.test(path) ||
          /^\/admin\/v1\/workflows\/\{slug\}\/enabled$/.test(path),
      )
      .flatMap(([path, operations]) =>
        (["post", "put", "patch", "delete"] as const)
          .filter((method) => operations[method] !== undefined)
          .map((method) => ({ method, path: path.replaceAll(/\{[^}]+\}/g, randomUUID()) })),
      );

    expect(writes).toHaveLength(RUN_ACTIONS.length);
    for (const { method, path } of writes) {
      await request(app.getHttpServer())
        [method](path)
        .set("Origin", "https://outil.example.fr")
        .set("Sec-Fetch-Site", "cross-site")
        .expect(401);
    }
  });

  it("needs the key", async () => {
    await request(app.getHttpServer()).post(`/admin/v1/runs/${randomUUID()}/cancel`).expect(401);
  });
});

describe("the actions of the admin API, in production", () => {
  it("are there, behind the key, their writes from another site refused", async () => {
    const app = await startApp({
      env: { ADMIN_API_KEY: ADMIN_TEST_KEY, NODE_ENV: "production" },
      imports: [ProbeModule],
    });
    try {
      const engine = app.get<Engine>(ENGINE);
      await engine.sync();
      const id = await engine.trigger("actions-probe-ship", { order: 1 });
      await asAdmin(app, "post", `/admin/v1/runs/${id}/cancel`).expect(200);
      // The console reaches it through the server of the tool, never from a page of its own.
      await asAdmin(app, "post", `/admin/v1/runs/${id}/pause`)
        .set("Origin", "https://outil.example.fr")
        .set("Sec-Fetch-Site", "cross-site")
        .expect(403);
    } finally {
      await app.close();
    }
  });
});
