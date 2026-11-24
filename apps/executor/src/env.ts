import { Global, Module } from "@nestjs/common";
import { nodeEnv, type RuntimeEnv } from "@repo/env";
import { loggerEnv } from "@repo/logger";
import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

import { defaultWorkspacesDir } from "#src/workspaces-dir";

export function appEnv(runtimeEnv: RuntimeEnv = process.env) {
  const secret = z
    .string({ error: "Required in production: the secret shared with the API (pnpm bootstrap)" })
    .regex(/^[0-9a-f]{64}$/, "32 bytes in hex: run pnpm bootstrap");
  return createEnv({
    extends: [nodeEnv(runtimeEnv), loggerEnv(runtimeEnv)],
    server: {
      PORT: z.coerce.number().int().default(3200),
      // This machine only by default. The image listens on every interface of its container,
      // which only the API reaches, over the internal network of the stack.
      HOST: z.string().default("127.0.0.1"),
      // The API sends it as a bearer token on every action. Without it, every action is refused.
      EXECUTOR_SECRET: runtimeEnv.NODE_ENV === "production" ? secret : secret.optional(),
      // One folder per project under it: its git repository, its checkouts and Dev. Out of any
      // repository by default, a folder of the user's (src/workspaces-dir.ts); /data in the image.
      WORKSPACES_DIR: z.string().default(defaultWorkspacesDir()),
      // Runs the commands of each project as a system user of its own. `auto`: when the executor
      // runs as root on Linux, as in its image. Elsewhere (a developer's machine) they run as the
      // executor's own user.
      ISOLATE: z.enum(["auto", "on", "off"]).default("auto"),
      // The longest a single command may run before it is stopped.
      COMMAND_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
      // Remotes are https URLs. Tests also allow local paths, which nothing else should reach.
      ALLOW_FILE_REMOTES: z
        .enum(["true", "false"])
        .default("false")
        .transform((value) => value === "true"),
      // pnpm, which installs and checks the projects: on the PATH in the image. On Windows, by
      // default, the pnpm that runs the executor (src/pnpm.ts); a .cjs runs with this Node.
      PNPM: z.string().default("pnpm"),
      // What checks a project once installed, after `pnpm`: its CI, as ADR 0019 has it.
      CHECK_ARGS: z.string().default("turbo run typecheck lint --output-logs=errors-only"),
      // The longest a step of a job (an install, the checks) may run.
      JOB_STEP_TIMEOUT_MS: z.coerce
        .number()
        .int()
        .positive()
        .default(15 * 60_000),
      // Dev (ADR 0020, 0021): where the executor makes a role and a database for each project,
      // with a role that may create them, and a Valkey user, with a user that may run ACL
      // SETUSER. Without both, Dev cannot run (503).
      DEV_DATABASE_URL: z.url().optional(),
      DEV_VALKEY_URL: z.url().optional(),
      // The ports the applications of Dev listen on, first-last: none of the tool's own.
      DEV_PORTS: z
        .string()
        .regex(/^\d+-\d+$/, "first-last, as 4100-4999")
        .default("4100-4999")
        .transform((range) => {
          const [first, last] = range.split("-").map(Number) as [number, number];
          return { first, last };
        })
        .refine(({ first, last }) => first > 1024 && first <= last && last < 65536, {
          message: "A range of ports above 1024",
        }),
      // The longest an application of Dev may take to answer /health after its start: it
      // migrates its database first.
      DEV_START_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
    },
    runtimeEnv,
    emptyStringAsUndefined: true,
  });
}

export type AppEnv = ReturnType<typeof appEnv>;

export const ENV = Symbol("ENV");

@Global()
@Module({
  providers: [{ provide: ENV, useFactory: () => appEnv() }],
  exports: [ENV],
})
export class EnvModule {}
