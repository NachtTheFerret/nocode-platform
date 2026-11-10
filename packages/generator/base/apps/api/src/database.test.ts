import type { INestApplication } from "@nestjs/common";
import { createDb, type Db } from "@repo/db";
import request from "supertest";
import { afterAll, beforeAll, describe, it } from "vitest";

import { DB } from "#src/database";
import { type ApiEnv, ENV } from "#src/env";
import { expectHealthDown, nowhere, startApp } from "#src/testing";

describe("with Postgres down", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await startApp({
      override: (builder) =>
        builder.overrideProvider(DB).useValue(createDb(`postgres://app_rw:x@${nowhere}/app`)),
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it("says so in /health with a 503, and keeps answering", async () => {
    await expectHealthDown(app, "postgres");
    await request(app.getHttpServer()).get("/unknown").expect(404);
  });
});

describe("with Postgres restarting", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await startApp();
  });

  afterAll(async () => {
    await app?.close();
  });

  it("keeps answering when Postgres closes one of its connections, as a restart does", async () => {
    const pool = app.get<Db>(DB).$client;
    // The connection of this query stays in the pool, idle.
    const { rows } = await pool.query<{ pid: number }>("select pg_backend_pid() as pid");
    const other = createDb(app.get<ApiEnv>(ENV).DATABASE_URL);
    // Not events.once, whose listener of "error" would stand in for that of the app.
    const removed = new Promise((resolve) => pool.once("remove", resolve));
    await other.$client.query("select pg_terminate_backend($1)", [rows[0]!.pid]);
    await other.$client.end();
    await removed;
    await request(app.getHttpServer()).get("/health").expect(200);
  });
});
