import { once } from "node:events";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { httpRequest, shownUrl } from "./runtime";

/** What some paths of the service answer: a status, a type and a body. */
const ANSWERS: Record<string, [number, Record<string, string>, string]> = {
  "/no-content": [204, { "content-type": "application/json" }, ""],
  "/empty-json": [200, { "content-type": "application/json" }, ""],
  "/declined": [500, { "content-type": "application/json" }, '{"error":"card declined"}'],
  "/long": [422, { "content-type": "text/plain" }, "x".repeat(10_000)],
};

/** Resolved once the client lets go of the answer of /endless, which never ends. */
let endlessClosed = Promise.withResolvers<void>();

/** A service that keeps the headers of the last request it got. */
let received: IncomingHttpHeaders = {};
const server = createServer((request, response) => {
  received = request.headers;
  const path = new URL(request.url ?? "/", "http://service").pathname;
  if (path === "/endless") {
    response.writeHead(503, { "content-type": "text/plain" }).write("z".repeat(1024));
    response.on("close", () => endlessClosed.resolve());
    return;
  }
  const answer = ANSWERS[path];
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

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * The next call answers `status` with `chunks`, each given only once it is asked for: what it says
 * is how far the answer was read, and whether it was let go. An error breaks the answer off there,
 * as a connection that drops or the delay that runs out.
 */
function streamedAnswer(
  status: number,
  chunks: (Uint8Array | Error)[],
  headers: Record<string, string> = { "content-type": "text/plain" },
) {
  const read = { bytes: 0, cancelled: false };
  let next = 0;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const chunk = chunks[next++];
        if (chunk === undefined) {
          controller.close();
          return;
        }
        if (chunk instanceof Error) {
          controller.error(chunk);
          return;
        }
        read.bytes += chunk.length;
        controller.enqueue(chunk);
      },
      cancel() {
        read.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body, { status, headers }));
  return read;
}

const refusedAnswer = (chunks: (Uint8Array | Error)[]) => streamedAnswer(500, chunks);

const encoded = (text: string) => new TextEncoder().encode(text);

/** What a success may answer at most. */
const SUCCESS_READ = 8 * 1024 * 1024;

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

  // A service may answer megabytes, or never end: the worker keeps none of it in memory, and lets
  // its connection go.
  it("reads a refused answer of 10 MB no further than its failure shows, and lets the rest go", async () => {
    const chunk = new Uint8Array(64 * 1024).fill("y".charCodeAt(0));
    const read = refusedAnswer(Array.from({ length: 160 }, () => chunk));

    const failure = await httpRequest(
      { method: "POST", url: `${url}huge`, body: {} },
      { idempotencyKey: "k", attempt: 1 },
    ).catch((error: Error) => error.message);

    expect(failure).toBe(`POST ${url}huge answered 500: ${"y".repeat(500)}`);
    expect(read.bytes).toBe(chunk.length);
    expect(read.cancelled).toBe(true);
  });

  it("fails at once on a refused answer that never ends, and frees its connection", async () => {
    endlessClosed = Promise.withResolvers<void>();
    const started = performance.now();

    const failure = await httpRequest(
      { method: "GET", url: `${url}endless` },
      { idempotencyKey: "k", attempt: 1 },
    ).catch((error: Error) => error.message);

    expect(failure).toBe(`GET ${url}endless answered 503: ${"z".repeat(500)}`);
    expect(performance.now() - started).toBeLessThan(2_000);
    await endlessClosed.promise;
  }, 5_000);

  // Where a chunk ends, or the read stops, inside a character: never a replacement character, nor
  // half of an emoji (of a pair of UTF-16, or an emoji without its skin tone).
  it("keeps the characters of a refused answer whole, wherever its chunks and its cut fall", async () => {
    const failureOf = async (text: string, cuts: number[]) => {
      const bytes = new TextEncoder().encode(text);
      refusedAnswer(
        [...cuts, bytes.length].map((end, index) => bytes.subarray(cuts[index - 1] ?? 0, end)),
      );
      return httpRequest(
        { method: "GET", url: `${url}text` },
        { idempotencyKey: "k", attempt: 1 },
      ).catch((error: Error) => error.message);
    };
    const answered = `GET ${url}text answered 500: `;

    // A chunk ends inside the 500th « é », of two bytes.
    expect(await failureOf("é".repeat(700), [999])).toBe(answered + "é".repeat(500));
    // The 500th character is the first half of an emoji in UTF-16, and a chunk ends inside one.
    expect(await failureOf(`${"a".repeat(301)}${"😀".repeat(300)}`, [1002])).toBe(
      answered + "a".repeat(301) + "😀".repeat(199),
    );
    // The read stops at its 2 004 bytes inside the skin tone of an emoji: left out with it.
    expect(await failureOf(`aaaaa${"👍🏽".repeat(300)}`, [1001])).toBe(
      answered + "aaaaa" + "👍🏽".repeat(249),
    );
  });

  // Only the bytes left unread may go on with the last character read: a failure shows the whole
  // of what came otherwise.
  describe("shows the whole of a refused answer", () => {
    const failureOf = (...chunks: (Uint8Array | Error)[]) => {
      refusedAnswer(chunks);
      return httpRequest(
        { method: "GET", url: `${url}text` },
        { idempotencyKey: "k", attempt: 1 },
      ).catch((error: Error) => error.message);
    };
    const answered = (text: string) => `GET ${url}text answered 500: ${text}`;

    it("that breaks off: the connection drops, or the delay runs out", async () => {
      expect
        .soft(await failureOf(encoded("Bad request"), new TypeError("terminated")))
        .toBe(answered("Bad request"));
      expect
        .soft(
          await failureOf(
            encoded('{"error":"quota exceeded"}'),
            new DOMException("The operation was aborted due to timeout", "TimeoutError"),
          ),
        )
        .toBe(answered('{"error":"quota exceeded"}'));
    });

    it("of 500 characters then a space, or of 2 000 bytes that end it", async () => {
      const five = "x".repeat(500);
      expect.soft(await failureOf(encoded(`${five} `), encoded("and more"))).toBe(answered(five));
      expect.soft(await failureOf(encoded(`${five}\n`))).toBe(answered(five));
      expect.soft(await failureOf(encoded("😀".repeat(500)))).toBe(answered("😀".repeat(500)));
      expect.soft(await failureOf(encoded("👍🏽".repeat(250)))).toBe(answered("👍🏽".repeat(250)));
    });
  });

  // A service may answer gigabytes: the worker would hold all of it in memory.
  describe("reads a success no further than 8 MiB", () => {
    const chunk = new Uint8Array(64 * 1024).fill("y".charCodeAt(0));
    const call = () =>
      httpRequest({ method: "GET", url: `${url}big` }, { idempotencyKey: "k", attempt: 1 });

    it("fails past it, and lets the rest go", async () => {
      const read = streamedAnswer(
        200,
        Array.from({ length: 160 }, () => chunk),
      );

      await expect(call()).rejects.toThrow(
        `GET ${url}big answered 200 with more than 8388608 bytes`,
      );
      expect(read.bytes).toBe(SUCCESS_READ + chunk.length);
      expect(read.cancelled).toBe(true);
    });

    it("fails without reading it on a length announced over it", async () => {
      const read = streamedAnswer(200, [chunk], { "content-length": String(SUCCESS_READ + 1) });

      await expect(call()).rejects.toThrow("answered 200 with more than 8388608 bytes");
      expect(read.bytes).toBe(0);
      expect(read.cancelled).toBe(true);
    });

    // The length is then that of the encoded bytes, not of what is read.
    it("reads an encoded success whatever its length", async () => {
      streamedAnswer(200, [encoded('{"ok":true}')], {
        "content-type": "application/json",
        "content-encoding": "gzip",
        "content-length": String(SUCCESS_READ + 1),
      });

      expect((await call()).body).toEqual({ ok: true });
    });

    it("still parses JSON of 8 MiB exactly, in chunks", async () => {
      // `{"data":"` and `"}` are 11 bytes.
      const bytes = encoded(`{"data":"${"x".repeat(SUCCESS_READ - 11)}"}`);
      const chunks = Array.from({ length: bytes.length / chunk.length }, (_, index) =>
        bytes.subarray(index * chunk.length, (index + 1) * chunk.length),
      );
      streamedAnswer(200, chunks, {
        "content-type": "application/json",
        "content-length": String(bytes.length),
      });

      const response = await call();

      expect(bytes.length).toBe(SUCCESS_READ);
      expect(response.body.data).toHaveLength(SUCCESS_READ - 11);
    });

    it("fails on a success that breaks off", async () => {
      streamedAnswer(200, [encoded('{"items":['), new TypeError("terminated")], {
        "content-type": "application/json",
      });

      await expect(call()).rejects.toThrow("terminated");
    });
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
