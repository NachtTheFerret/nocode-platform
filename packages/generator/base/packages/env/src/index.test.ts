import { describe, expect, it } from "vitest";

import { nodeEnv } from "./index";

describe("nodeEnv", () => {
  it("rejects an unknown NODE_ENV", () => {
    expect(() => nodeEnv({ NODE_ENV: "staging" })).toThrow("Invalid environment variables");
  });
});
