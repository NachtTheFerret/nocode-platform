import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, expect, it } from "vitest";

import { AppModule } from "#src/app.module";
import { configureApp } from "#src/app.setup";

let app: INestApplication;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = configureApp(moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true }));
  await app.init();
});

afterAll(async () => {
  await app?.close();
});

it("reports itself as healthy", async () => {
  const { body } = await request(app.getHttpServer()).get("/health").expect(200);
  expect(body.status).toBe("ok");
});
