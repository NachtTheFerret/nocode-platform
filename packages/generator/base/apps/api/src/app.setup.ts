import type { INestApplication, NestApplicationOptions } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { Logger } from "nestjs-pino";
import { z } from "zod";
import { createSchema } from "zod-openapi";

import { RUN_ACTIONS } from "#src/admin/actions.controller";
import { DATA_WRITES } from "#src/admin/data.controller";
import { localCors } from "#src/admin/local";
import { recordRequests } from "#src/admin/metrics";
import { TEST_WRITES } from "#src/admin/test.controller";
import { type ApiEnv, ENV } from "#src/env";

/**
 * How the server and the tests create the app. Literal segments before parameters, whatever the
 * order of the controllers and their methods: Express would give `/orders/latest` to the route
 * `/orders/:id` written before it, and `/health` to a workflow on `/:slug`.
 */
export const APP_OPTIONS = {
  bufferLogs: true,
  routeResolutionStrategy: "specificity",
} satisfies NestApplicationOptions;

/** Application-level settings, shared by the server and the tests. */
export function configureApp(app: INestApplication) {
  // What a schema refuses, said in French as what the database refuses is (database-errors.ts):
  // the caller reads both. A message given to a rule of a schema stays as written. A field left
  // out is said to be required, not that `undefined` was received (#458).
  z.config({
    ...z.locales.fr(),
    customError: (issue) =>
      issue.code === "invalid_type" && issue.input === undefined ? "Obligatoire" : undefined,
  });
  app.useLogger(app.get(Logger));
  // Nest keeps the logs of an HTTP app back until it listens; server.ts migrates before, and a
  // failed migration stopped the API without a word: Dev showed only its exit code (test of
  // 2026-12-14, J33). Nest's own lines of the start, kept back for this logger, are written now.
  app.flushLogs();
  const development = app.get<ApiEnv>(ENV).NODE_ENV !== "production";
  // Before every other rule: the console of the platform reads Local from a browser.
  if (development) app.use(localCors);
  // Each request counted by its route as it ends: what the admin API says of the performance of
  // the app (revision 9).
  app.use(recordRequests());
  app.useSecurityHeaders();
  // In development, the test mode, the data and the actions of the console write from its own
  // site, behind the key.
  app.enableCsrfProtection(
    development ? { exclude: [...TEST_WRITES, ...DATA_WRITES, ...RUN_ACTIONS] } : {},
  );
  return app;
}

export function createOpenApiDocument(app: INestApplication) {
  // The admin API asks a key, given as a bearer token.
  const config = new DocumentBuilder().setTitle("API").setVersion("1.0.0").addBearerAuth().build();
  return SwaggerModule.createDocument(app, config, {
    // Method names are unique across controllers and name the generated client functions.
    operationIdFactory: (_controllerKey, methodKey) => methodKey,
    // Nest writes OpenAPI 3.0 documents; zod-openapi defaults to 3.1, whose
    // exclusiveMinimum (from .positive()) is a number where 3.0 expects a boolean.
    standardSchemaConverter: (schema, { schemaType }) =>
      createSchema(schema as z.ZodType, { io: schemaType, openapiVersion: "3.0.0" }),
  });
}
