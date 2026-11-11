import { once } from "node:events";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { httpRequest, shownUrl } from "./runtime";

/** What some paths of the service answer: a status, a type and a body. */
const ANSWERS: Record<string, [number, Record<string, string>, string]> = {
  "/no-content": [204, { "content-type": "application/json" }, ""],
  "/empty-json": [200, { "content-type": "application/json" }, ""],
  "/declined": [500, { "content-type": "application/json" }, '{"error":"card declined"}'],
  "/long": [422, { "content-type": "text/plain" }, "x".repeat(10_000)],
};

/** A service that keeps the headers of the last request it got. */
let received: IncomingHttpHeaders = {};
const server = createServer((request, response) => {
  received = request.headers;
  const answer = ANSWERS[new URL(request.url ?? "/", "http://service").pathname];
  if (answer) {
    const [status, headers, body] = answer;
    response.writeHead(status, headers).end(body);
    return;
  }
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

  // A 204 to a DELETE, or a webhook that answers 200 with nothing: the service did the work, and
  // a failure would make the step call it again.
  it.each(["no-content", "empty-json"])(
    "gives null for a success with no body: %s",
    async (path) => {
      const response = await httpRequest(
        { method: "DELETE", url: `${url}${path}` },
        { idempotencyKey: "k", attempt: 1 },
      );

      expect(response.body).toBeNull();
    },
  );

  it("says in its failure what the service answered, cut short", async () => {
    const declined = httpRequest(
      { method: "POST", url: `${url}declined`, body: {} },
      { idempotencyKey: "k", attempt: 1 },
    );
    await expect(declined).rejects.toThrow(
      `POST ${url}declined answered 500: {"error":"card declined"}`,
    );

    const long = await httpRequest(
      { method: "POST", url: `${url}long`, body: {} },
      { idempotencyKey: "k", attempt: 1 },
    ).catch((error: Error) => error.message);
    expect(long).toBe(`POST ${url}long answered 422: ${"x".repeat(500)}`);
  });

  it("leaves the query of the address out of its failure: a token may be in it", async () => {
    const failure = httpRequest(
      { method: "GET", url: `${url}declined?token=x#part` },
      { idempotencyKey: "k", attempt: 1 },
    );

    await expect(failure).rejects.toThrow(`GET ${url}declined answered 500`);
    await expect(failure).rejects.not.toThrow("token=x");
  });
});

describe("shownUrl", () => {
  it.each([
    ["https://api.example.com/v1/items?api_key=a-secret", "https://api.example.com/v1/items"],
    ["https://user:password@api.example.com/v1#top", "https://api.example.com/v1"],
    ["https://api.example.com", "https://api.example.com/"],
    // Not an address: what fetch would refuse is shown as it is, less what may follow it.
    ["not a url?token=x", "not a url"],
    ["", ""],
  ])("shows %j as %j", (address, shown) => {
    expect(shownUrl(address)).toBe(shown);
  });

  it("never throws, whatever the step gives it", () => {
    expect(shownUrl(undefined as unknown as string)).toBe("undefined");
  });
});
