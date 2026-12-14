import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { MAX_DRAFT_LENGTH } from "@repo/schemas";
import { Logger } from "nestjs-pino";
import type { z } from "zod";
import { createSchema } from "zod-openapi";

import { type ApiEnv, ENV } from "#src/env";
import { hostCheck } from "#src/host-check";

/**
 * The largest JSON body a request may carry, in bytes: a draft or a file to format of
 * `MAX_DRAFT_LENGTH` characters, each written as JSON writes the longest (`\u0001`, six bytes),
 * with its path. Then the schemas, not the parser, say a text is too long; Express's 100 KB by
 * default answered 413 to a draft of 100 KB.
 */
export const MAX_BODY = 6 * MAX_DRAFT_LENGTH + 64 * 1024;

/** Application-level settings, shared by the server and the tests. */
export function configureApp(app: NestExpressApplication) {
  app.useLogger(app.get(Logger));
  // Nest keeps the logs of an HTTP app back until it listens; main.ts migrates before, and a
  // failure stopped the API without a word (test of 2026-12-14, J33). Nest's own lines of the
  // start, kept back for this logger, are written now.
  app.flushLogs();
  // Before the routes: the API has no accounts, and a page renamed to reach it reads nothing.
  app.use(hostCheck(app.get<ApiEnv>(ENV).ALLOWED_HOSTS));
  app.useSecurityHeaders();
  app.enableCsrfProtection();
  // After the checks above, which refuse a request before its body is read. Nest then adds only
  // its other parsers, at init.
  app.useBodyParser("json", { limit: MAX_BODY });
  return app;
}

export function createOpenApiDocument(app: INestApplication) {
  const config = new DocumentBuilder().setTitle("API").setVersion("1.0.0").build();
  return SwaggerModule.createDocument(app, config, {
    // Method names are unique across controllers and name the generated client functions.
    operationIdFactory: (_controllerKey, methodKey) => methodKey,
    // Nest writes OpenAPI 3.0 documents; zod-openapi defaults to 3.1, whose
    // exclusiveMinimum (from .positive()) is a number where 3.0 expects a boolean.
    standardSchemaConverter: (schema, { schemaType }) =>
      createSchema(schema as z.ZodType, { io: schemaType, openapiVersion: "3.0.0" }),
  });
}
