import { Logger as NestLogger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Logger } from "nestjs-pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppModule } from "#src/app.module";
import { configureApp } from "#src/app.setup";

afterEach(() => {
  // Whatever happened, Nest keeps back none of the logs of the tests that follow.
  NestLogger.flush();
  vi.restoreAllMocks();
});

describe("the start of the API", () => {
  it("writes what it logs before it listens: why it cannot start (test of 2026-12-14, J33)", async () => {
    // As main.ts creates it, not as the other tests do: only NestFactory keeps the logs of an app
    // back, until it listens. main.ts migrates before, and stops when that fails.
    const app = configureApp(
      await NestFactory.create<NestExpressApplication>(AppModule, {
        bufferLogs: true,
        abortOnError: false,
      }),
    );
    try {
      const fatal = vi.spyOn(app.get(Logger), "fatal");
      const error = new Error('relation "projects" already exists');
      new NestLogger("Startup").fatal(
        { err: error },
        "The API cannot start: check that Postgres is up and DATABASE_URL",
      );

      expect(fatal).toHaveBeenCalledWith(
        { err: error },
        "The API cannot start: check that Postgres is up and DATABASE_URL",
        "Startup",
      );
    } finally {
      await app.close();
    }
  });
});
