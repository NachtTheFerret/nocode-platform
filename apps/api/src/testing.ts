// feature:auth
import { randomUUID } from "node:crypto";

// end feature:auth
import type { INestApplication, Type } from "@nestjs/common";
import { Test, type TestingModuleBuilder } from "@nestjs/testing";
import request from "supertest";
import { expect } from "vitest";

import { AppModule } from "#src/app.module";
import { configureApp } from "#src/app.setup";
// feature:auth
import { AUTH, type Auth } from "#src/auth/auth";
// end feature:auth
import { apiEnv, ENV } from "#src/env";

/** A port where nothing listens: a dependency pointed at it is down. */
export const nowhere = "127.0.0.1:1";

/**
 * The app as the tests run it: `env` over that of the .env, `controllers` added for the test,
 * and what `override` replaces, typically a dependency pointed at `nowhere`.
 */
export async function startApp({
  env = {},
  controllers = [],
  override = (builder) => builder,
}: {
  env?: Record<string, string>;
  controllers?: Type<unknown>[];
  override?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
} = {}) {
  const builder = Test.createTestingModule({ imports: [AppModule], controllers })
    .overrideProvider(ENV)
    .useValue(
      apiEnv({
        ...process.env,
        // feature:auth
        // signIn signs in by email, whatever methods the .env of the developer lists.
        AUTH_METHODS: "email",
        // end feature:auth
        ...env,
      }),
    );
  const moduleRef = await override(builder).compile();
  const app = configureApp(moduleRef.createNestApplication({ bufferLogs: true }));
  await app.init();
  return app;
}

export async function expectHealthDown(app: INestApplication, dependency: string) {
  const { body } = await request(app.getHttpServer()).get("/health").expect(503);
  expect(body.error).toHaveProperty(dependency);
  expect(body.error[dependency].status).toBe("down");
}

// feature:auth
const site = new URL(apiEnv().BETTER_AUTH_URL);

/** Headers of a request from a page of the site: Caddy and Vite pass its host on. */
export const fromSite = { Origin: site.origin, Host: site.host };

/** The session cookie of a new user, signed in by email and password. */
export async function signIn(app: INestApplication) {
  const email = `${randomUUID()}@example.com`;
  const password = "correct horse battery staple";
  // Made verified, as a sign-up confirmed by email would be.
  await app
    .get<Auth>(AUTH)
    .api.createUser({ body: { email, password, name: "Ada", data: { emailVerified: true } } });
  const { headers } = await request(app.getHttpServer())
    .post("/api/auth/sign-in/email")
    .set(fromSite)
    .send({ email, password })
    .expect(200);
  const cookies = headers["set-cookie"] as unknown as string[];
  return cookies.map((cookie) => cookie.split(";")[0]).join("; ");
}
// end feature:auth

/** A client of the API, signed in when the API asks a session. */
export async function apiClient(app: INestApplication) {
  const agent = request.agent(app.getHttpServer());
  // feature:auth
  agent.set("Cookie", await signIn(app));
  // end feature:auth
  return agent;
}
