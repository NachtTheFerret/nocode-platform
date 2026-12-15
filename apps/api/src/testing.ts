import { once } from "node:events";
import { type AddressInfo, createServer } from "node:net";

import type { INestApplication, Type } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test, type TestingModuleBuilder } from "@nestjs/testing";
import request from "supertest";
import { expect } from "vitest";

import { AppModule } from "#src/app.module";
import { configureApp } from "#src/app.setup";
import { apiEnv, ENV } from "#src/env";
import { HostClient } from "#src/projects/repository-hosts";

/**
 * The host of every remote the tests link, unless a test gives its own: one out of reach, as no
 * test calls a server of the internet. Its host then stays not recognized.
 */
const NO_HOST: Pick<HostClient, "get"> = {
  async get(url) {
    throw new TypeError("fetch failed", {
      cause: new Error(`no host in the tests: ${url.origin}`),
    });
  },
};

/**
 * A port of this machine nothing listens on, opened and closed for the tests: one the system
 * hands out, never a port that fetch refuses on its own without a connection (1, 9 and the other
 * "bad ports"), so that a connection is tried and refused.
 */
async function closedPort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

/** Where nothing listens: a dependency pointed at it is down. */
export const nowhere = `127.0.0.1:${await closedPort()}`;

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
    .overrideProvider(HostClient)
    .useValue(NO_HOST)
    .overrideProvider(ENV)
    .useValue(
      apiEnv({
        ...process.env,
        ...env,
      }),
    );
  const moduleRef = await override(builder).compile();
  const app = configureApp(
    moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true }),
  );
  await app.init();
  return app;
}

export async function expectHealthDown(app: INestApplication, dependency: string) {
  const { body } = await request(app.getHttpServer()).get("/health").expect(503);
  expect(body.error).toHaveProperty(dependency);
  expect(body.error[dependency].status).toBe("down");
}

/** A client of the API, signed in when the API asks a session. */
export async function apiClient(app: INestApplication) {
  const agent = request.agent(app.getHttpServer());
  return agent;
}
