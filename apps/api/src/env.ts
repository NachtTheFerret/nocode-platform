import { Global, Module } from "@nestjs/common";
import { dbEnv } from "@repo/db";
import { nodeEnv, type RuntimeEnv } from "@repo/env";
import { loggerEnv } from "@repo/logger";
// feature:queue
import { queueEnv } from "@repo/queue";
// end feature:queue
import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

/**
 * A name as the Host header carries it, from an entry of ALLOWED_HOSTS: lowercase, without a
 * scheme, a path, a port or a final dot. A leading dot stays: it takes the subdomains too.
 */
function hostOf(entry: string) {
  return entry
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d*$/, "")
    .replace(/\.$/, "");
}

export function apiEnv(runtimeEnv: RuntimeEnv = process.env) {
  const keysSecret = z
    .string({ error: "Required in production: openssl rand -hex 32, kept apart from the database" })
    .regex(/^[0-9a-f]{64}$/, "32 bytes in hex: run pnpm bootstrap");
  const executorSecret = z
    .string({
      error: "Required in production: the secret shared with the executor (pnpm bootstrap)",
    })
    .regex(/^[0-9a-f]{64}$/, "32 bytes in hex: run pnpm bootstrap");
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
      // The interface it listens on: this machine only, as the API has no accounts. The image of
      // the production stack listens on all of its own, which only Caddy reaches.
      HOST: z.string().default("127.0.0.1"),
      // The names it answers under besides localhost and IP addresses, comma separated: the
      // domain of the site in production. A page under any other name is refused (DNS rebinding).
      ALLOWED_HOSTS: z
        .string()
        .default("")
        .transform((list) =>
          list
            .split(/[\s,]+/)
            .map(hostOf)
            .filter(Boolean),
        ),
      // The addresses of environments the platform connects to. `any`: all but those no admin API
      // is at (link-local and cloud metadata, multicast, reserved). `public`: the internet only,
      // for a platform on a server whose environments are all on the internet; loopback and
      // private networks are refused too.
      ENVIRONMENT_ADDRESSES: z.enum(["any", "public"]).default("any"),
      // Seals the admin keys of the environments of the projects: 32 bytes, in hex. Without it no
      // environment can be added or read, so production refuses to start.
      ENVIRONMENT_KEYS_SECRET:
        runtimeEnv.NODE_ENV === "production" ? keysSecret : keysSecret.optional(),
      // The executor, which holds the repositories of the projects (ADR 0020), and the secret it
      // asks for. Without the secret, the repository routes answer 503.
      EXECUTOR_URL: z.url().default("http://127.0.0.1:3200"),
      EXECUTOR_SECRET:
        runtimeEnv.NODE_ENV === "production" ? executorSecret : executorSecret.optional(),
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
