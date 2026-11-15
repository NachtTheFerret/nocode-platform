import { BadRequestException, NotFoundException } from "@nestjs/common";
import { RelayRefusal } from "@repo/environment-reader";
import { describe, expect, it, vi } from "vitest";

import { EnvironmentError, EnvironmentErrorFilter, httpErrorOf } from "#src/projects/admin-client";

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

describe("what the reader refuses to relay", () => {
  it("is answered as Nest answers a 404 or a 400, with its message", () => {
    const missing = httpErrorOf(new RelayRefusal(404, "Nothing at runs/x in this environment"));
    const refused = httpErrorOf(new RelayRefusal(400, "The admin API refuses this request: no"));

    expect(missing).toBeInstanceOf(NotFoundException);
    expect((missing as NotFoundException).getResponse()).toEqual({
      message: "Nothing at runs/x in this environment",
      error: "Not Found",
      statusCode: 404,
    });
    expect(refused).toBeInstanceOf(BadRequestException);
    expect((refused as BadRequestException).getResponse()).toEqual({
      message: "The admin API refuses this request: no",
      error: "Bad Request",
      statusCode: 400,
    });
  });

  it("leaves any other error as it is", () => {
    const error = new EnvironmentError("closed", "closed");

    expect(httpErrorOf(error)).toBe(error);
  });
});
