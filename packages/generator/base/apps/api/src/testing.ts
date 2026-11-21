import type { INestApplication, Type } from "@nestjs/common";
import { Test, type TestingModuleBuilder } from "@nestjs/testing";
import request from "supertest";
import { expect } from "vitest";

import { AppModule } from "#src/app.module";
import { APP_OPTIONS, configureApp } from "#src/app.setup";
import { apiEnv, ENV } from "#src/env";

/** A port where nothing listens: a dependency pointed at it is down. */
export const nowhere = "127.0.0.1:1";

/**
 * The app as the tests run it: `env` over that of the .env, `controllers` and `imports` added for
 * the test, and what `override` replaces, typically a dependency pointed at `nowhere`.
 */
export async function startApp({
  env = {},
  controllers = [],
  imports = [],
  override = (builder) => builder,
}: {
  env?: Record<string, string>;
  controllers?: Type<unknown>[];
  imports?: Type<unknown>[];
  override?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
} = {}) {
  const builder = Test.createTestingModule({ imports: [AppModule, ...imports], controllers })
    .overrideProvider(ENV)
    .useValue(
      apiEnv({
        ...process.env,
        ...env,
      }),
    );
  const moduleRef = await override(builder).compile();
  const app = configureApp(moduleRef.createNestApplication(APP_OPTIONS));
  await app.init();
  return app;
}

export async function expectHealthDown(app: INestApplication, dependency: string) {
  const { body } = await request(app.getHttpServer()).get("/health").expect(503);
  expect(body.error).toHaveProperty(dependency);
  expect(body.error[dependency].status).toBe("down");
}

/** The key of the admin API the tests give the app: `startApp({ env: { ADMIN_API_KEY } })`. */
export const ADMIN_TEST_KEY = "a-key-of-the-admin-api-for-the-tests-only";

/** A request to the admin API with the key of the tests, or `key`: another one, or "". */
export function asAdmin(
  app: INestApplication,
  method: "get" | "post" | "put" | "patch" | "delete",
  path: string,
  key = ADMIN_TEST_KEY,
) {
  return request(app.getHttpServer())[method](path).set("authorization", `Bearer ${key}`);
}

/**
 * A client of the API, which keeps its cookies from one request to the next. Async: the tests
 * await it.
 */
export async function apiClient(app: INestApplication) {
  return request.agent(app.getHttpServer());
}
