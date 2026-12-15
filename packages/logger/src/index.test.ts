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

  // 95 % of the lines were the reads of screens that read again what they show, and every error
  // was at level 30, as a request that went well (test of 2026-12-13).
  it("logs a read that went well at debug, a refusal as a warning, a fault as an error", () => {
    const { customLogLevel } = createLoggerOptions("info");
    const at = (method: string, statusCode: number, error?: Error) =>
      customLogLevel({ method, url: "/projects" }, { statusCode }, error);

    expect(at("GET", 200)).toBe("debug");
    expect(at("HEAD", 304)).toBe("debug");
    expect(at("POST", 201)).toBe("info");
    expect(at("DELETE", 204)).toBe("info");
    expect(at("GET", 409, new Error("The branch moved"))).toBe("warn");
    expect(at("PATCH", 409)).toBe("warn");
    expect(at("GET", 200, new Error("aborted"))).toBe("warn");
    expect(at("GET", 424, new Error("The environment does not answer"))).toBe("error");
    expect(at("GET", 502, new Error("The environment does not answer"))).toBe("error");
    expect(at("POST", 500)).toBe("error");
  });

  // The console asks whether a draft, or a committed file, is there each time it opens one: the
  // answer « no » was dozens of warnings, which buried the true ones (test of 2026-12-13, J32).
  it("logs a read that finds nothing at debug, a write to nothing as a warning (J32)", () => {
    const { customLogLevel } = createLoggerOptions("info");
    const at = (method: string, statusCode: number) =>
      customLogLevel({ method, url: "/projects" }, { statusCode }, new Error("No draft of a.ts"));

    expect(at("GET", 404)).toBe("debug");
    expect(at("HEAD", 404)).toBe("debug");
    expect(at("PUT", 404)).toBe("warn");
    expect(at("DELETE", 404)).toBe("warn");
    expect(at("GET", 400)).toBe("warn");
    expect(at("GET", 403)).toBe("warn");
  });

  // Each file opened wrote expected 404s with their whole stack (test of 2026-12-13).
  it("logs a refusal without its stack, and a fault with it", () => {
    const { customErrorObject } = createLoggerOptions("info");
    const refusal = Object.assign(new Error("No draft of README.md"), {
      name: "ExecutorError",
      problem: "not_found",
    });
    const fault = new Error("connect ECONNREFUSED");

    expect(
      customErrorObject({}, { statusCode: 404 }, refusal, { err: refusal, responseTime: 3 }),
    ).toEqual({
      err: { type: "ExecutorError", message: "No draft of README.md", problem: "not_found" },
      responseTime: 3,
    });
    for (const statusCode of [424, 502]) {
      expect(customErrorObject({}, { statusCode }, fault, { err: fault })).toEqual({ err: fault });
    }
  });

  it("redacts the token in the URL of a Discord error, and the client of a pg error", () => {
    const line = logged((logger) =>
      logger.error(
        {
          err: Object.assign(new Error("Invalid Form Body"), {
            url: "https://discord.com/api/v10/interactions/1/secret-token/callback",
            requestBody: { json: { content: "the reply" } },
            client: { user: "app_rw", secretKey: 1234 },
          }),
        },
        "the reply failed",
      ),
    );
    expect(line.err).toMatchObject({
      message: "Invalid Form Body",
      url: "[redacted]",
      requestBody: "[redacted]",
      client: "[redacted]",
    });
  });
});
