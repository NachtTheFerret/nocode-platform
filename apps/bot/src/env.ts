import { Global, Module } from "@nestjs/common";
import { dbEnv } from "@repo/db";
import { nodeEnv, type RuntimeEnv } from "@repo/env";
import { loggerEnv } from "@repo/logger";
import { queueEnv } from "@repo/queue";
import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

export function botEnv(runtimeEnv: RuntimeEnv = process.env) {
  return createEnv({
    extends: [nodeEnv(runtimeEnv), loggerEnv(runtimeEnv), dbEnv(runtimeEnv), queueEnv(runtimeEnv)],
    server: {
      PORT: z.coerce.number().int().default(3001),
      DISCORD_TOKEN: z.string(),
      DISCORD_DEV_GUILD_ID: z.string().optional(),
    },
    runtimeEnv,
    emptyStringAsUndefined: true,
  });
}

export type BotEnv = ReturnType<typeof botEnv>;

export const ENV = Symbol("ENV");

@Global()
@Module({
  providers: [{ provide: ENV, useFactory: () => botEnv() }],
  exports: [ENV],
})
export class EnvModule {}
