import { describe, expect, it } from "vitest";

import { isProduction } from "#src/components/page-header";

describe("an environment named like a production one", () => {
  it.each(["Production", "prod", "PROD", "prod-eu", "eu_prod", "Production 2"])("is %s", (name) => {
    expect(isProduction(name)).toBe(true);
  });

  it.each([
    "Préproduction",
    "PRÉPRODUCTION",
    "preprod",
    "Pre-prod",
    "pre_prod",
    "pré prod",
    "non-prod",
    "nonprod",
    "Local",
    "Staging",
  ])("is not %s", (name) => {
    expect(isProduction(name)).toBe(false);
  });
});
