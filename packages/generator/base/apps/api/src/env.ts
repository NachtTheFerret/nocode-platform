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
      // Whether the admin API writes the rows of the tables (/admin/v1/tables): `on` or `off`.
      // Unset, it does in development only: in production, the key would write the data.
      ADMIN_DATA_WRITES: z.enum(["on", "off"]).optional(),
      // Whether the admin API opens the test mode (/admin/v1/test): `on` or `off`. Unset, it does
      // in development only: in production, the key would reset the database.
      ADMIN_TEST_MODE: z.enum(["on", "off"]).optional(),
      // The commit of the code that runs, that the admin API says: given to the build of the image,
      // or by whoever starts the app. Unset: read with git in development, unknown in production.
      APP_COMMIT: z
        .string()
        .regex(/^[0-9a-f]{7,64}$/, "a commit in hexadecimal, as git writes it")
        .optional(),
    },
    runtimeEnv,
    emptyStringAsUndefined: true,
  });
}

export type ApiEnv = ReturnType<typeof apiEnv>;

/**
 * Whether the test mode is open, its routes and the breakpoints of the engine: as ADMIN_TEST_MODE
 * says, or in development only. The Dev of the platform, built and run in production, opens it.
 */
export function testModeOpen(env: Pick<ApiEnv, "ADMIN_TEST_MODE" | "NODE_ENV">) {
  return env.ADMIN_TEST_MODE === undefined
    ? env.NODE_ENV !== "production"
    : env.ADMIN_TEST_MODE === "on";
}

export const ENV = Symbol("ENV");

@Global()
@Module({
  providers: [{ provide: ENV, useFactory: () => apiEnv() }],
  exports: [ENV],
})
export class EnvModule {}
