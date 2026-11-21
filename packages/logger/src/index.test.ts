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
