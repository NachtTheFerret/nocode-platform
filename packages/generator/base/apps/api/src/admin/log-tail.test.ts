import { pino } from "pino";
import { describe, expect, it } from "vitest";

import { LOG_LIMITS, LogTail } from "#src/admin/log-tail";

const line = (fields: Record<string, unknown>) => `${JSON.stringify(fields)}\n`;

describe("the end of the log", () => {
  it("keeps each line pino writes, numbered, with what a reader filters on", () => {
    const tail = new LogTail();
    const logger = pino({ timestamp: pino.stdTimeFunctions.isoTime }, tail);
    logger.info({ trace_id: "0af7651916cd43dd8448eb211c80319c" }, "request completed");
    logger.warn({ runId: "3f1c2a4e-0000-4000-8000-000000000001" }, "A wake-up failed");

    const { lines, first, last } = tail.read();

    expect([first, last]).toEqual([1, 2]);
    expect(lines).toEqual([
      expect.objectContaining({
        seq: 1,
        level: "info",
        message: "request completed",
        traceId: "0af7651916cd43dd8448eb211c80319c",
        runId: null,
        truncated: false,
      }),
      expect.objectContaining({
        seq: 2,
        level: "warn",
        runId: "3f1c2a4e-0000-4000-8000-000000000001",
      }),
    ]);
    expect(lines[0]?.time).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(JSON.parse(lines[0]!.text)).toMatchObject({ msg: "request completed" });
  });

  it("reads what came after a number, from a level up, by words, trace or run", () => {
    const tail = new LogTail();
    tail.write(line({ level: 30, msg: "GET /orders", trace_id: "a".repeat(32) }));
    tail.write(line({ level: 40, msg: "The dispatcher is failing", runId: "r1" }));
    tail.write(line({ level: 50, msg: "Payment refused", trace_id: "b".repeat(32) }));

    const seqs = (query: Parameters<LogTail["read"]>[0]) =>
      tail.read(query).lines.map((item) => item.seq);

    expect(seqs({ after: 1 })).toEqual([2, 3]);
    expect(seqs({ level: "warn" })).toEqual([2, 3]);
    expect(seqs({ q: "PAYMENT" })).toEqual([3]);
    expect(seqs({ traceId: "a".repeat(32) })).toEqual([1]);
    expect(seqs({ runId: "r1" })).toEqual([2]);
    // The last ones when more match than asked.
    expect(seqs({ limit: 2 })).toEqual([2, 3]);
    expect(seqs({ after: 3 })).toEqual([]);
  });

  it("drops the oldest lines past its count or its size, and says where it starts", () => {
    const tail = new LogTail({ lines: 3, bytes: 1_000_000, line: 8192 });
    for (let index = 1; index <= 5; index++) tail.write(line({ level: 30, msg: `line ${index}` }));
    expect(tail.read()).toMatchObject({ first: 3, last: 5 });
    expect(tail.read({ after: 1 }).lines.map((item) => item.message)).toEqual([
      "line 3",
      "line 4",
      "line 5",
    ]);

    const small = new LogTail({ lines: 100, bytes: 130, line: 8192 });
    for (let index = 1; index <= 5; index++) small.write(line({ level: 30, msg: "x".repeat(40) }));
    // 61 bytes a line: two fit.
    expect(small.read()).toMatchObject({ first: 4, last: 5 });
  });

  it("cuts a line too long, its message too, and keeps a line that is not JSON as text", () => {
    const tail = new LogTail({ lines: 10, bytes: 1_000_000, line: 50 });
    tail.write(line({ level: 30, msg: "y".repeat(200) }));
    tail.write("written without pino\n");

    const [long, plain] = tail.read().lines;

    // What a reader filters on is read before the cut.
    expect(long).toMatchObject({ truncated: true, level: "info", message: "y".repeat(50) });
    expect(long?.text).toHaveLength(50);
    expect(plain).toMatchObject({ text: "written without pino", level: null, truncated: false });
  });

  it("never answers more lines than its limit", () => {
    const tail = new LogTail();
    for (let index = 0; index < LOG_LIMITS.read + 20; index++) {
      tail.write(line({ level: 30, msg: "busy" }));
    }
    expect(tail.read({ limit: 10_000 }).lines).toHaveLength(LOG_LIMITS.read);
  });

  it("titles the line of an error with what caused it, as pino writes it (test of 2026-12-13, J21)", () => {
    const tail = new LogTail();
    const logger = pino({}, tail);
    const lookup = new Error("getaddrinfo ENOTFOUND chef.invalid");
    logger.error({ err: new TypeError("fetch failed", { cause: lookup }) }, "fetch failed");
    // A message of its own, which says what failed: kept.
    logger.warn({ err: new Error("boom") }, "A wake-up failed");
    logger.error({ err: new Error("no message of its own") });

    expect(tail.read().lines.map((line) => line.message)).toEqual([
      "fetch failed: getaddrinfo ENOTFOUND chef.invalid",
      "A wake-up failed",
      "no message of its own",
    ]);
  });
});
