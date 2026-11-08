import { describe, expect, it } from "vitest";

import { dataOf } from "#src/auth/client";
import { errorMessage } from "#src/components/form";

describe("dataOf", () => {
  it("says a closed passkey prompt for people", async () => {
    const closed = {
      status: 400,
      statusText: "",
      code: "AUTH_CANCELLED",
      message: "auth cancelled",
    };
    await expect(dataOf(Promise.resolve({ data: null, error: closed }))).rejects.toThrow(
      "The passkey prompt was closed: try again.",
    );
  });

  // Over HTTP/2, which Caddy serves, an answer has no status text; MSW always gives one.
  it("throws a refusal with neither body nor status text with its status, which errorMessage says", async () => {
    const refused = Promise.resolve({ data: null, error: { status: 502, statusText: "" } });
    const error = await dataOf(refused).catch((failure: Error) => failure);
    expect(errorMessage(error as Error)).toBe("The server answered 502.");
  });
});
