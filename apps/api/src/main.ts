import { join } from "node:path";

import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { SwaggerModule } from "@nestjs/swagger";
import type { Db } from "@repo/db";
// feature:files
import { ensureBucket, type Storage } from "@repo/storage";
// end feature:files
import { migrate } from "drizzle-orm/node-postgres/migrator";

import { AppModule } from "#src/app.module";
import { configureApp, createOpenApiDocument } from "#src/app.setup";
import { DB } from "#src/database";
import { type ApiEnv, ENV } from "#src/env";
// feature:files
import { STORAGE } from "#src/storage";
// end feature:files

const app = configureApp(await NestFactory.create(AppModule, { bufferLogs: true }));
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
// feature:files
await step("that the storage is up, S3_ENDPOINT and its keys", () =>
  ensureBucket(app.get<Storage>(STORAGE)),
);
// end feature:files

SwaggerModule.setup("docs", app, createOpenApiDocument(app));
await app.listen(app.get<ApiEnv>(ENV).PORT);
