import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

/** Raw variables to validate: `process.env` at runtime, a plain object in tests. */
export type RuntimeEnv = Record<string, string | undefined>;

export function nodeEnv(runtimeEnv: RuntimeEnv = process.env) {
  return createEnv({
    server: {
      NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    },
    runtimeEnv,
    emptyStringAsUndefined: true,
  });
}
