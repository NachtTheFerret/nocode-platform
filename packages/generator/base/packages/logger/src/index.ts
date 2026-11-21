import type { RuntimeEnv } from "@repo/env";
import { createEnv } from "@t3-oss/env-core";
import type { LevelWithSilent, LoggerOptions } from "pino";
import { z } from "zod";

export function loggerEnv(runtimeEnv: RuntimeEnv = process.env) {
  return createEnv({
    server: {
      LOG_LEVEL: z
        .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
        .default("info"),
    },
    runtimeEnv,
    emptyStringAsUndefined: true,
  });
}

/** pino's options, and those of pino-http, which writes the access log of the Nest apps. */
export function createLoggerOptions(level: LevelWithSilent): LoggerOptions & {
  autoLogging: { ignore: (request: { url?: string }) => boolean };
} {
  return {
    level,
    // No headers: they hold cookies, tokens, the address of the client (X-Forwarded-For) and its
    // browser, a kilobyte a line. No query nor fragment either: a token, an email may be in them.
    serializers: {
      req: (request: { id: unknown; method: string; url?: string }) => ({
        id: request.id,
        method: request.method,
        url: request.url?.replace(/[?#].*$/s, ""),
      }),
      res: (response: { statusCode: number }) => ({ statusCode: response.statusCode }),
    },
    redact: {
      // The headers: dropped by the serializers above, which run first.
      paths: [
        // An HTTP client may put on its errors the URL it called, a token in it, and the body sent.
        "err.url",
        "err.requestBody",
        // pg-pool puts its client on an error: the user, the host, the secret key of its backend.
        "err.client",
      ],
      censor: "[redacted]",
    },
    // Docker checks the health every 10 s: a line each time would bury the others.
    autoLogging: { ignore: (request) => request.url === "/health" },
  };
}
