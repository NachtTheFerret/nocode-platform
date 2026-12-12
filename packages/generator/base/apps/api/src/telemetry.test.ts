import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

import { trace } from "@opentelemetry/api";
import { httpRequest } from "@repo/workflow/runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { TELEMETRY } from "#src/instance";

describe("the traces of the API", () => {
  const received: IncomingHttpHeaders[] = [];
  const service = createServer((request, response) => {
    received.push(request.headers);
    response.writeHead(204).end();
  });
  let url: string;

  beforeAll(async () => {
    // The SDK as main.ts starts it, with its instrumentations.
    await import("#src/telemetry");
    await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(service.address() as AddressInfo).port}/labels`;
  });

  afterAll(async () => {
    await TELEMETRY.shutdown();
    await new Promise((resolve) => service.close(resolve));
  });

  it("passes the trace of a request on to the service an httpRequest step calls", async () => {
    const tracer = trace.getTracer("telemetry-test");
    const traceId = await tracer.startActiveSpan("POST /orders", async (span) => {
      await httpRequest(
        { method: "POST", url, body: { order: 1 } },
        { idempotencyKey: "order-1", attempt: 1 },
      );
      span.end();
      return span.spanContext().traceId;
    });

    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    // W3C Trace Context: version, the trace, the span of the call, its flags.
    expect(received.at(-1)?.traceparent).toMatch(new RegExp(`^00-${traceId}-[0-9a-f]{16}-0[01]$`));
  });
});
