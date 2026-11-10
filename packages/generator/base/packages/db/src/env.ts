import type { RuntimeEnv } from "@repo/env";
import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

export function dbEnv(runtimeEnv: RuntimeEnv = process.env) {
  return createEnv({
    server: {
      DATABASE_URL: z.url(),
    },
    runtimeEnv,
    emptyStringAsUndefined: true,
  });
}
