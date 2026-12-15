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

/** What pino-http gives its options of a request and of its answer. */
interface Exchange {
  request: { method?: string; url?: string };
  response: { statusCode: number };
}

/**
 * An answer that says something failed, not that the request is refused: a 5xx, and the 424 the API
 * answers for what it asked and that failed (`FAILED_DEPENDENCY` of `@repo/schemas`).
 */
const isFault = (status: number) => status >= 500 || status === 424;

/** pino's options, and those of pino-http, which writes the access log of the Nest apps. */
export function createLoggerOptions(level: LevelWithSilent): LoggerOptions & {
  autoLogging: { ignore: (request: Exchange["request"]) => boolean };
  customLogLevel: (
    request: Exchange["request"],
    response: Exchange["response"],
    error?: Error,
  ) => LevelWithSilent;
  customErrorObject: (
    request: Exchange["request"],
    response: Exchange["response"],
    error: Error,
    logged: Record<string, unknown>,
  ) => Record<string, unknown>;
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
        // An error of Discord names the token of the interaction in its URL, and holds the reply.
        "err.url",
        "err.requestBody",
        // pg-pool puts its client on an error: the user, the host, the secret key of its backend.
        "err.client",
      ],
      censor: "[redacted]",
    },
    // Docker checks the health every 10 s: a line each time would bury the others.
    autoLogging: { ignore: (request) => request.url === "/health" },
    // A fault of the tool as an error, a refusal as a warning: pino-http logs them all at the level
    // of a request that went well. A read that went well is debug: the screens read again what
    // they show, every second for some, and those lines were 95 % of the log. A read that finds
    // nothing (404) is an answer too: the console asks whether a draft, or a committed file, is
    // there each time it opens one, and those warnings buried the true ones (J32). A route that
    // does not exist answers 404 as well: debug too, which LOG_LEVEL=debug shows.
    customLogLevel: (request, response, error) => {
      const read = request.method === "GET" || request.method === "HEAD";
      if (isFault(response.statusCode)) return "error";
      if (read && response.statusCode === 404) return "debug";
      if (response.statusCode >= 400 || error) return "warn";
      return read ? "debug" : "info";
    },
    // A refusal (a 4xx: a file that is not there, a branch that moved) is an answer, not a fault:
    // its message and its problem say it all, its stack says where the code threw it.
    customErrorObject: (_request, response, error, logged) =>
      isFault(response.statusCode)
        ? logged
        : {
            ...logged,
            err: {
              type: error.name,
              message: error.message,
              ...("problem" in error && { problem: error.problem }),
            },
          },
  };
}
