import { Global, Module } from "@nestjs/common";
import { dbEnv } from "@repo/db";
import { nodeEnv, type RuntimeEnv } from "@repo/env";
import { loggerEnv } from "@repo/logger";
import { queueEnv } from "@repo/queue";
import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

export function apiEnv(runtimeEnv: RuntimeEnv = process.env) {
  return createEnv({
    extends: [nodeEnv(runtimeEnv), loggerEnv(runtimeEnv), dbEnv(runtimeEnv), queueEnv(runtimeEnv)],
    server: {
      PORT: z.coerce.number().int().default(3000),
      // The key of the admin API (/admin/v1). None: the admin API is closed. Visible ASCII with
      // no space, as the platform takes it: pnpm bootstrap writes one in hex.
      ADMIN_API_KEY: z
        .string()
        .regex(/^[\x21-\x7E]{32,512}$/, "32 to 512 visible ASCII characters, no space")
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
