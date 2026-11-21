import { describe, expect, it } from "vitest";

import { errorMessage } from "#src/components/form";

describe("errorMessage", () => {
  it("says a failed fetch as the forms do, not as the browser does", () => {
    expect(errorMessage(new TypeError("Failed to fetch"))).toBe(
      "Le serveur ne répond pas : réessayez.",
    );
  });
});
