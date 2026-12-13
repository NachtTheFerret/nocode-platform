// What a route or a workflow run in a request answers when Postgres refuses what it writes (test
// of 2026-12-13, J21): a refusal of the caller's values, said in French, never a mute 500.
import { Controller, Get, Inject, type INestApplication, Logger, Query } from "@nestjs/common";
import type { Db } from "@repo/db";
import { defineWorkflow, type Engine } from "@repo/workflow";
import { eq, sql } from "drizzle-orm";
import { integer, snakeCase, text, uuid } from "drizzle-orm/pg-core";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { DB } from "#src/database";
import { startApp } from "#src/testing";
import { ENGINE } from "#src/workflows/workflows.module";

// Tables of these tests only, made and dropped here.
const sites = snakeCase.table("refusal_probe_sites", {
  id: uuid().primaryKey(),
  name: text().notNull().unique(),
  size: integer(),
});
const visits = snakeCase.table("refusal_probe_visits", {
  id: uuid()
    .primaryKey()
    .default(sql`uuidv7()`),
  siteId: uuid().notNull(),
});

const SITE = "01900000-0000-7000-8000-0000000000a1";
const NOWHERE = "01900000-0000-7000-8000-0000000000ff";

/** A visit added by a step of a workflow run in the request, as the generator writes one. */
const addVisit = defineWorkflow({
  slug: "add-visit",
  trigger: { type: "http" },
  input: z.object({ siteId: z.string() }),
  run: (ctx, input) =>
    ctx.step("insert", async () => {
      const db = probeDb!;
      await db.insert(visits).values({ siteId: input.siteId });
      return "added";
    }),
});

let probeDb: Db | undefined;

@Controller("refusal-probe")
class RefusalProbeController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENGINE) private readonly engine: Engine,
  ) {}

  @Get("site")
  async probeSite(
    @Query("name") name: string | undefined,
    @Query("size") size: string | undefined,
    @Query("id") id = SITE,
  ) {
    await this.db
      .insert(sites)
      .values({ id, name: name as string, size: size === undefined ? null : Number(size) });
    return "added";
  }

  @Get("visit")
  async probeVisit(@Query("site") site: string) {
    await this.db.insert(visits).values({ siteId: site });
    return "added";
  }

  @Get("visit-in-workflow")
  probeVisitInWorkflow(@Query("site") site: string) {
    return this.engine.runSync(addVisit, { siteId: site });
  }

  @Get("delete-site")
  async probeDeleteSite() {
    await this.db.delete(sites).where(eq(sites.id, SITE));
    return "deleted";
  }

  @Get("missing")
  async probeMissing() {
    await this.db.execute(sql`select * from refusal_probe_nowhere`);
    return "read";
  }
}

describe("a statement Postgres refuses in a request (test of 2026-12-13, J21)", () => {
  let app: INestApplication;
  const get = (path: string) => request(app.getHttpServer()).get(`/refusal-probe/${path}`);

  beforeAll(async () => {
    app = await startApp({ controllers: [RefusalProbeController] });
    const db = app.get<Db>(DB);
    probeDb = db;
    await db.execute(sql`drop table if exists refusal_probe_visits, refusal_probe_sites`);
    await db.execute(sql`
      create table refusal_probe_sites (
        id uuid primary key,
        name text not null unique,
        size integer check (size >= 0)
      )
    `);
    await db.execute(sql`
      create table refusal_probe_visits (
        id uuid primary key default uuidv7(),
        site_id uuid not null references refusal_probe_sites (id)
      )
    `);
  });

  afterAll(async () => {
    await probeDb?.execute(sql`drop table if exists refusal_probe_visits, refusal_probe_sites`);
    await app?.close();
  });

  it("answers 422 for a value that points to no row, in a route or a step of a workflow", async () => {
    const { body } = await get(`visit?site=${NOWHERE}`).expect(422);
    expect(body).toEqual({
      statusCode: 422,
      message: "site_id ne renvoie à aucune ligne de refusal_probe_sites.",
    });

    const inWorkflow = await get(`visit-in-workflow?site=${NOWHERE}`).expect(422);
    expect(inWorkflow.body.message).toBe(
      "site_id ne renvoie à aucune ligne de refusal_probe_sites.",
    );
  });

  it("answers 422 for a missing value and one a check refuses", async () => {
    const missing = await get("site").expect(422);
    expect(missing.body).toEqual({
      statusCode: 422,
      message: "name est obligatoire dans refusal_probe_sites.",
    });

    const negative = await get("site?name=Parc&size=-1").expect(422);
    expect(negative.body.message).toBe(
      "Une valeur ne respecte pas la règle refusal_probe_sites_size_check de refusal_probe_sites.",
    );
  });

  it("answers 409 for a value already taken, and a row others still point to", async () => {
    await get("site?name=Parc").expect(200);

    const taken = await get(`site?name=Parc&id=${NOWHERE}`).expect(409);
    expect(taken.body).toEqual({
      statusCode: 409,
      message: "Valeur déjà prise pour name : une autre ligne de refusal_probe_sites l'a déjà.",
    });

    await get(`visit?site=${SITE}`).expect(200);
    const pointed = await get("delete-site").expect(409);
    expect(pointed.body.message).toBe(
      "Des lignes de refusal_probe_visits renvoient encore à cette ligne de refusal_probe_sites.",
    );
  });

  it("answers another error of the database as a 500, logged under what Postgres said", async () => {
    const logged = vi.spyOn(Logger.prototype, "error");
    try {
      const { body } = await get("missing").expect(500);

      expect(body).toEqual({ statusCode: 500, message: "Internal server error" });
      // Its title says why, not the statement: « Failed query: select … ».
      expect(logged).toHaveBeenCalledWith(
        expect.objectContaining({ code: "42P01" }),
        'relation "refusal_probe_nowhere" does not exist',
      );
    } finally {
      logged.mockRestore();
    }
  });
});
