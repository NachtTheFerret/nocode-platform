import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterEach, describe, expect, it } from "vitest";

import { LOG_TAIL } from "#src/admin/log-tail";
import { AppModule } from "#src/app.module";
import { APP_OPTIONS, configureApp } from "#src/app.setup";

afterEach(() => {
  // Whatever happened, Nest keeps back none of the logs of the tests that follow.
  Logger.flush();
});

describe("the start of the API", () => {
  it("writes what it logs before it listens: why it cannot start (test of 2026-12-14, J33)", async () => {
    // As the server creates it, not as the other tests do: only NestFactory keeps the logs of an
    // app back, until it listens. The server migrates before, and stops when that fails.
    const app = configureApp(
      await NestFactory.create(AppModule, { ...APP_OPTIONS, abortOnError: false }),
    );
    try {
      const { last } = LOG_TAIL.read();
      new Logger("Startup").fatal(
        { err: new Error('column "reference" of relation "chantiers" contains null values') },
        "The API cannot start: check that Postgres is up and DATABASE_URL",
      );

      expect(LOG_TAIL.read({ after: last, level: "fatal" }).lines).toEqual([
        expect.objectContaining({
          level: "fatal",
          message: "The API cannot start: check that Postgres is up and DATABASE_URL",
        }),
      ]);
    } finally {
      await app.close();
    }
  });
});
