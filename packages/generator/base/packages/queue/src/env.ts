import type { RuntimeEnv } from "@repo/env";
import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

/** The start of every key of the queues: one per project when several share a Valkey. */
const prefixSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, "1 to 64 letters, digits, _ or -")
  .optional();

export function queueEnv(runtimeEnv: RuntimeEnv = process.env) {
  return createEnv({
    server: {
      VALKEY_URL: z.url(),
      // The start of the keys of the queues, `bull` when none. Where several projects share a
      // Valkey, as in the Dev of the platform, each one keeps to its own (an ACL of Valkey).
      VALKEY_PREFIX: prefixSchema,
    },
    runtimeEnv,
    emptyStringAsUndefined: true,
  });
}

/** VALKEY_PREFIX alone: the queues read it when they are made, VALKEY_URL or not. */
export function valkeyPrefix(runtimeEnv: RuntimeEnv = process.env) {
  return createEnv({
    server: { VALKEY_PREFIX: prefixSchema },
    runtimeEnv,
    emptyStringAsUndefined: true,
  }).VALKEY_PREFIX;
}
