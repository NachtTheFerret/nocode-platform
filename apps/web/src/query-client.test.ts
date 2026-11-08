import { describe, expect, it } from "vitest";

import { createQueryClient } from "#src/query-client";

const retry = createQueryClient().getDefaultOptions().queries!.retry as (
  failureCount: number,
  error: Error,
) => boolean;

function httpError(status: number) {
  return Object.assign(new Error(), { status });
}

describe("query retries", () => {
  it("retries network and server errors up to three times", () => {
    expect(retry(0, new TypeError("Failed to fetch"))).toBe(true);
    expect(retry(2, httpError(503))).toBe(true);
    expect(retry(3, httpError(503))).toBe(false);
  });

  it("does not retry client errors", () => {
    expect(retry(0, httpError(404))).toBe(false);
  });

  it("takes a rejection that is not an error for a failure to retry", () => {
    expect(retry(0, "boom" as unknown as Error)).toBe(true);
    expect(retry(0, undefined as unknown as Error)).toBe(true);
  });
});
