import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { Logger } from "nestjs-pino";
import type { z } from "zod";
import { createSchema } from "zod-openapi";

import { type ApiEnv, ENV } from "#src/env";
import { hostCheck } from "#src/host-check";

/** Application-level settings, shared by the server and the tests. */
export function configureApp(app: INestApplication) {
  app.useLogger(app.get(Logger));
  // Before the routes: the API has no accounts, and a page renamed to reach it reads nothing.
  app.use(hostCheck(app.get<ApiEnv>(ENV).ALLOWED_HOSTS));
  app.useSecurityHeaders();
  app.enableCsrfProtection();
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
