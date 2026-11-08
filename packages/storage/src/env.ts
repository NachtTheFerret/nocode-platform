import type { RuntimeEnv } from "@repo/env";
import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

/** Any S3-compatible storage: RustFS in Docker, or a provider in production. */
export function storageEnv(runtimeEnv: RuntimeEnv = process.env) {
  return createEnv({
    server: {
      S3_ENDPOINT: z.url(),
      S3_REGION: z.string().default("us-east-1"),
      S3_BUCKET: z.string().default("files"),
      S3_ACCESS_KEY_ID: z.string(),
      S3_SECRET_ACCESS_KEY: z.string(),
      // RustFS only knows path-style URLs (endpoint/bucket/key).
      S3_FORCE_PATH_STYLE: z.stringbool().default(true),
    },
    runtimeEnv,
    emptyStringAsUndefined: true,
  });
}

export type StorageEnv = ReturnType<typeof storageEnv>;
