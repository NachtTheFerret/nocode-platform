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
