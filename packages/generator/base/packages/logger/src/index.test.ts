import { type Logger, pino } from "pino";
import { describe, expect, it } from "vitest";

import { createLoggerOptions } from "./index";

/** One line of a logger with the options of the apps. */
function logged(write: (logger: Logger<never>) => void) {
  let output = "";
  write(pino(createLoggerOptions("info"), { write: (line: string) => (output += line) }));
  return JSON.parse(output) as Record<string, unknown>;
}

describe("createLoggerOptions", () => {
  // Cookies, tokens, the address of the client and its browser stay out of the access log.
  it("logs a request and its answer without their headers", () => {
    const line = logged((logger) =>
      logger.info(
        {
          req: { id: 1, method: "GET", url: "/files", headers: { cookie: "session=secret" } },
          res: { statusCode: 200, headers: { "set-cookie": "session=secret" } },
        },
        "request completed",
      ),
    );
    expect(line).toMatchObject({
      req: { id: 1, method: "GET", url: "/files" },
      res: { statusCode: 200 },
    });
    expect(line.req).not.toHaveProperty("headers");
    expect(line.res).not.toHaveProperty("headers");
  });

  // An email in a filter, a token in a link: what follows the path is the client's.
  it("logs the path of a request without its query or its fragment", () => {
    const urlOf = (url: string) =>
      (
        logged((logger) => logger.info({ req: { id: 1, method: "GET", url } }, "request completed"))
          .req as { url: string }
      ).url;

    expect(urlOf("/orders?email=a@b.c")).toBe("/orders");
    expect(urlOf("/orders#token=x")).toBe("/orders");
    expect(urlOf("/orders/1")).toBe("/orders/1");
  });

  // OpenTelemetry and the collectors read an ISO 8601 time; a level they read as a number.
  it("writes its time in ISO 8601, in UTC, and its level as a number", () => {
    const line = logged((logger) => logger.info("started"));
    expect(line.time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(line.level).toBe(30);
  });

  it("leaves the health checks and the reads of the admin API out of the access log", () => {
    const { ignore } = createLoggerOptions("info").autoLogging;
    expect(ignore({ method: "GET", url: "/health" })).toBe(true);
    expect(ignore({ method: "GET", url: "/admin/v1/logs?after=12" })).toBe(true);
    // A write of the admin API is logged: it changes the data, or resets the base.
    expect(ignore({ method: "POST", url: "/admin/v1/test/reset" })).toBe(false);
    expect(ignore({ method: "GET", url: "/orders" })).toBe(false);
    expect(ignore({ method: "GET", url: "/administrators" })).toBe(false);
  });

  it("redacts the URL and the body of an HTTP error, and the client of a pg error", () => {
    const line = logged((logger) =>
      logger.error(
        {
          err: Object.assign(new Error("Request failed"), {
            url: "https://api.example.com/hooks/secret-token",
            requestBody: { json: { content: "the body" } },
            client: { user: "app_rw", secretKey: 1234 },
          }),
        },
        "the call failed",
      ),
    );
    expect(line.err).toMatchObject({
      message: "Request failed",
      url: "[redacted]",
      requestBody: "[redacted]",
      client: "[redacted]",
    });
  });
});
