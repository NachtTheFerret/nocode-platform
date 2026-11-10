import { once } from "node:events";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { httpRequest } from "./runtime";

/** A service that keeps the headers of the last request it got. */
let received: IncomingHttpHeaders = {};
const server = createServer((request, response) => {
  received = request.headers;
  response.end();
});
let url = "";

beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

describe("httpRequest", () => {
  it("sends no header for a value the run does not have", async () => {
    await httpRequest(
      {
        method: "GET",
        url,
        headers: { Authorization: undefined, "X-Missing": null, "X-Trace": 1 },
      },
      { idempotencyKey: "k", attempt: 1 },
    );

    expect(received).toMatchObject({ "x-trace": "1", "idempotency-key": "k" });
    expect(received).not.toHaveProperty("authorization");
    expect(received).not.toHaveProperty("x-missing");
  });

  it("sends a number or a flag as itself, an object as JSON, and a date as its ISO string", async () => {
    await httpRequest(
      {
        method: "GET",
        url,
        headers: {
          "X-Text": "a b",
          "X-Flag": true,
          "X-Ratio": Number.POSITIVE_INFINITY,
          "X-Count": 10n,
          "X-Scope": { a: 1 },
          "X-When": new Date("2026-01-02T03:04:05.000Z"),
        },
      },
      { idempotencyKey: "k", attempt: 1 },
    );

    expect(received).toMatchObject({
      "x-text": "a b",
      "x-flag": "true",
      "x-ratio": "Infinity",
      "x-count": "10",
      "x-scope": '{"a":1}',
      "x-when": "2026-01-02T03:04:05.000Z",
    });
  });

  it("fails on an invalid date, naming the header, and sends nothing", async () => {
    received = {};
    await expect(
      httpRequest(
        { method: "GET", url, headers: { "X-When": new Date(Number.NaN) } },
        { idempotencyKey: "k", attempt: 1 },
      ),
    ).rejects.toThrow("X-When");
    expect(received).toEqual({});
  });
});
