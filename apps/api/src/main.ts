import { join } from "node:path";

import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { SwaggerModule } from "@nestjs/swagger";
import type { Db } from "@repo/db";
// feature:workflow
import type { Engine } from "@repo/workflow";
// end feature:workflow
import { migrate } from "drizzle-orm/node-postgres/migrator";

import { AppModule } from "#src/app.module";
import { configureApp, createOpenApiDocument } from "#src/app.setup";
import { DB } from "#src/database";
import { type ApiEnv, ENV } from "#src/env";
// feature:workflow
import { ENGINE } from "#src/workflows/workflows.module";
// end feature:workflow

const app = configureApp(
  await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true }),
);
app.enableShutdownHooks();

const logger = new Logger("Startup");
/** Runs a step of the startup; its failure stops the API, with what to check in the log. */
async function step(check: string, run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    logger.fatal({ err: error }, `The API cannot start: check ${check}`);
    process.exit(1);
  }
}

// The build copies the migrations of @repo/db next to the bundle.
await step("that Postgres is up and DATABASE_URL", () =>
  migrate(app.get<Db>(DB), { migrationsFolder: join(import.meta.dirname, "migrations") }),
);

// feature:workflow
await step("that Postgres is up", async () => {
  const engine = app.get<Engine>(ENGINE);
  await engine.sync();
  await engine.start();
});
// end feature:workflow

SwaggerModule.setup("docs", app, createOpenApiDocument(app));
const { PORT, HOST } = app.get<ApiEnv>(ENV);
await app.listen(PORT, HOST);
