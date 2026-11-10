import { once } from "node:events";

import type { INestApplication } from "@nestjs/common";
import type { Redis } from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, describe, it } from "vitest";

import { startApp } from "#src/testing";
import { VALKEY } from "#src/valkey";

let app: INestApplication;

beforeAll(async () => {
  app = await startApp();
  // As a deployment waits for /health, which counts a connection still being made as down.
  const valkey = app.get<Redis>(VALKEY);
  if (valkey.status !== "ready") {
    await once(valkey, "ready");
  }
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
});
