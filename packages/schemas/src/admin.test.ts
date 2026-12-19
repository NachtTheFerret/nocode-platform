import { describe, expect, it } from "vitest";

import { servesFeature } from "./index";

describe("servesFeature", () => {
  it("takes the runs and the workflows as served by an app that does not list its features", () => {
    const older = { features: ["meta", "workflows.counts", "app"] };
    expect(servesFeature(older, "runs")).toBe(true);
    expect(servesFeature(older, "workflows")).toBe(true);
    expect(servesFeature(older, "app")).toBe(true);
    expect(servesFeature(older, "metrics")).toBe(false);
    // Revision 0, which has no meta: nothing listed.
    expect(servesFeature({ features: [] }, "runs")).toBe(true);
  });

  it("takes only what an app that lists its features lists", () => {
    const python = { features: ["meta", "meta.app", "metrics", "logs", "explicit"] };
    expect(servesFeature(python, "runs")).toBe(false);
    expect(servesFeature(python, "workflows")).toBe(false);
    expect(servesFeature(python, "metrics")).toBe(true);
    expect(servesFeature(python, "engine")).toBe(false);
  });
});
