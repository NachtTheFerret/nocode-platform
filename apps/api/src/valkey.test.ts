import type { INestApplication } from "@nestjs/common";
import { createConnection } from "@repo/queue";
import request from "supertest";
import { beforeAll, describe, it } from "vitest";

import { expectHealthDown, nowhere, startApp } from "#src/testing";
import { VALKEY } from "#src/valkey";

describe("with Valkey down", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await startApp({
      override: (builder) =>
        builder.overrideProvider(VALKEY).useValue(createConnection(`redis://${nowhere}`)),
    });
  });

  it("says so in /health with a 503, and keeps answering", async () => {
    await expectHealthDown(app, "valkey");
    await request(app.getHttpServer()).get("/unknown").expect(404);
  });

  // Last: a deployment waits for the old process to stop.
  // oxlint-disable-next-line vitest/expect-expect -- its timeout of 2 s is the assertion
  it("stops without waiting for it", async () => {
    await app.close();
  }, 2000);
});
