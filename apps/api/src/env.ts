import { Global, Module } from "@nestjs/common";
import { dbEnv } from "@repo/db";
import { nodeEnv, type RuntimeEnv } from "@repo/env";
import { loggerEnv } from "@repo/logger";
// feature:queue
import { queueEnv } from "@repo/queue";
// end feature:queue
import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

export function apiEnv(runtimeEnv: RuntimeEnv = process.env) {
  return createEnv({
    extends: [
      nodeEnv(runtimeEnv),
      loggerEnv(runtimeEnv),
      dbEnv(runtimeEnv),
      // feature:queue
      queueEnv(runtimeEnv),
      // end feature:queue
    ],
    server: {
      PORT: z.coerce.number().int().default(3000),
      // Seals the admin keys of the environments of the projects: 32 bytes, in hex.
      ENVIRONMENT_KEYS_SECRET: z
        .string()
        .regex(/^[0-9a-f]{64}$/, "32 bytes in hex: run pnpm bootstrap")
        .optional(),
    },
    runtimeEnv,
    emptyStringAsUndefined: true,
  });
}

export type ApiEnv = ReturnType<typeof apiEnv>;

export const ENV = Symbol("ENV");

@Global()
@Module({
  providers: [{ provide: ENV, useFactory: () => apiEnv() }],
  exports: [ENV],
})
export class EnvModule {}
