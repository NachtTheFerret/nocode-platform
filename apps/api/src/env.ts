import { Global, Module } from "@nestjs/common";
import { dbEnv } from "@repo/db";
// feature:email
import { emailEnv } from "@repo/email";
// end feature:email
import { nodeEnv, type RuntimeEnv } from "@repo/env";
import { loggerEnv } from "@repo/logger";
// feature:queue
import { queueEnv } from "@repo/queue";
// end feature:queue
// feature:files
import { storageEnv } from "@repo/storage";
// end feature:files
import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

// feature:auth
import { authEnv } from "#src/auth/env";
// end feature:auth

export function apiEnv(runtimeEnv: RuntimeEnv = process.env) {
  return createEnv({
    extends: [
      nodeEnv(runtimeEnv),
      loggerEnv(runtimeEnv),
      dbEnv(runtimeEnv),
      // feature:queue
      queueEnv(runtimeEnv),
      // end feature:queue
      // feature:files
      storageEnv(runtimeEnv),
      // end feature:files
      // feature:email
      emailEnv(runtimeEnv),
      // end feature:email
      // feature:auth
      authEnv(runtimeEnv),
      // end feature:auth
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
