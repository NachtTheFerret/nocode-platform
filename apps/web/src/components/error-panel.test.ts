import { describe, expect, it } from "vitest";

import { parseStack } from "#src/components/error-panel";

describe("a stack trace of V8", () => {
  it("is read frame by frame, each with whose code it is", () => {
    const { head, frames } = parseStack(
      [
        "Error: answered 503",
        "    at label (/app/apps/api/src/orders/workflows/fulfill-order.ts:48:13)",
        "    at async runStep (/app/packages/workflow/src/runner.ts:168:7)",
        "    at /app/node_modules/.pnpm/pg@8/node_modules/pg/lib/client.js:10:2",
        "    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)",
        "    at main (/app/dist/main.js:1:2000)",
      ].join("\n"),
    );

    expect(head).toBe("Error: answered 503");
    expect(frames.map((frame) => [frame.fn, frame.line, frame.owner])).toEqual([
      ["label", 48, "app"],
      ["runStep", 168, "engine"],
      [null, 10, "dependency"],
      ["process.processTicksAndRejections", 105, "node"],
      ["main", 1, "bundle"],
    ]);
  });

  it("keeps a message of several lines whole, and has no frame when it has none", () => {
    expect(parseStack("TypeError: a\nb")).toEqual({ head: "TypeError: a\nb", frames: [] });
  });
});
