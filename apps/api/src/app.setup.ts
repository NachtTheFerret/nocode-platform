// feature:auth
import type { IncomingMessage, ServerResponse } from "node:http";

// end feature:auth
import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
// feature:auth
import { toNodeHandler } from "better-auth/node";
// end feature:auth
import { Logger } from "nestjs-pino";
import type { z } from "zod";
import { createSchema } from "zod-openapi";

// feature:auth
import { AUTH, type Auth } from "#src/auth/auth";
// end feature:auth

/** Application-level settings, shared by the server and the tests. */
export function configureApp(app: INestApplication) {
  app.useLogger(app.get(Logger));
  app.useSecurityHeaders();
  app.enableCsrfProtection();
  // feature:auth
  // Mounted before the body parsers of Nest, as Better Auth reads the body itself; /api/auth
  // therefore skips the access log too (Better Auth logs its own errors). Caddy and Vite pass
  // /api/auth on as it is: the links and OAuth callbacks of Better Auth name that path.
  app.use("/api/auth", boundBody(64 * 1024), toNodeHandler(app.get<Auth>(AUTH)));
  // end feature:auth
  return app;
}

// feature:auth
/**
 * Better Auth reads a body whole, with no limit of its own: one over `limit` bytes is refused
 * before anyone reads it, whatever path of the proxy led there. So is one of no stated length
 * (chunked), which browsers never send.
 */
function boundBody(limit: number) {
  return (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    if (request.headers["transfer-encoding"] !== undefined) {
      response.writeHead(411).end();
    } else if (Number(request.headers["content-length"] ?? 0) > limit) {
      response.writeHead(413).end();
    } else {
      next();
    }
  };
}
// end feature:auth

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
