import type { NestExpressApplication } from "@nestjs/platform-express";
import { Logger } from "nestjs-pino";

/**
 * The largest body a request may carry: a commit sends its files whole, each up to the 2 MiB the
 * editor reads.
 */
export const MAX_BODY = "64mb";

/** Application-level settings, shared by the server and the tests. */
export function configureApp(app: NestExpressApplication) {
  app.useLogger(app.get(Logger));
  app.useSecurityHeaders();
  app.enableCsrfProtection();
  app.useBodyParser("json", { limit: MAX_BODY });
  return app;
}
