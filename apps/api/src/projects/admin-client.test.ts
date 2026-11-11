import { describe, expect, it, vi } from "vitest";

import { EnvironmentError, EnvironmentErrorFilter, problemOf } from "#src/projects/admin-client";

const asked = new URL("http://localhost:3000/admin/v1/meta");

describe("what an answer other than 2xx says of an environment", () => {
  it.each([
    [401, null, "refused", /refuses this key/],
    [404, null, "closed", /closed: no ADMIN_API_KEY/],
    [400, null, "failed", /answered 400$/],
    [500, null, "failed", /answered 500$/],
    [503, null, "failed", /answered 503$/],
    [302, "/elsewhere", "failed", /302, a redirect to http:\/\/localhost:3000\/elsewhere:/],
    [301, "https://other.example/api?key=x#y", "failed", /to https:\/\/other.example\/api:/],
    [307, null, "failed", /a redirect to no address/],
  ] as const)("%i, to %s: %s", (status, location, problem, message) => {
    const error = problemOf(status, location, asked);

    expect(error.problem).toBe(problem);
    expect(error.message).toMatch(message);
  });

  it("repeats no more than the start of where a redirect leads", () => {
    const error = problemOf(302, `/${"a".repeat(1000)}?token=secret`, asked);

    expect(error.message).not.toContain("secret");
    expect(error.message.length).toBeLessThan(450);
  });
});

describe("the 502 the platform answers for an environment", () => {
  it("is logged with the problem of the environment, not an error pino-http makes up", () => {
    const error = new EnvironmentError(
      "unreachable",
      "http://localhost:3000 cannot be reached: ECONNREFUSED",
    );
    const json = vi.fn();
    const response: { err?: unknown; status: ReturnType<typeof vi.fn> } = {
      status: vi.fn(() => ({ json })),
    };

    new EnvironmentErrorFilter().catch(error, {
      switchToHttp: () => ({ getResponse: () => response }),
    } as never);

    expect(response.status).toHaveBeenCalledWith(502);
    expect(json).toHaveBeenCalledWith({
      statusCode: 502,
      problem: "unreachable",
      message: error.message,
    });
    // pino-http logs `res.err` with a 5xx; without it, "failed with status code 502" and its stack.
    expect(response.err).toBe(error);
  });
});
