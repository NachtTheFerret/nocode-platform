// feature:queue
import { once } from "node:events";
// end feature:queue

import type { INestApplication } from "@nestjs/common";
// feature:queue
import type { Redis } from "ioredis";
// end feature:queue
import request from "supertest";
import { afterAll, beforeAll, describe, it } from "vitest";

import { startApp } from "#src/testing";
// feature:queue
import { VALKEY } from "#src/valkey";
// end feature:queue

let app: INestApplication;

beforeAll(async () => {
  app = await startApp();
  // feature:queue
  // As a deployment waits for /health, which counts a connection still being made as down.
  const valkey = app.get<Redis>(VALKEY);
  if (valkey.status !== "ready") {
    await once(valkey, "ready");
  }
  // end feature:queue
});

afterAll(async () => {
  await app?.close();
});

describe("API", () => {
  it("reports its dependencies as up", async () => {
    await request(app.getHttpServer()).get("/health").expect(200);
  });

  it("rejects cross-site writes", async () => {
    await request(app.getHttpServer())
      .post("/health")
      .set("Sec-Fetch-Site", "cross-site")
      .expect(403);
  });

  // The parser reads up to MAX_BODY: a request refused does not get that far.
  it("refuses a cross-site write before reading its body", async () => {
    await request(app.getHttpServer())
      .post("/projects")
      .set("Sec-Fetch-Site", "cross-site")
      .set("Content-Type", "application/json")
      .send("{ not JSON")
      .expect(403);
  });
});
