import { Global, Module } from "@nestjs/common";
import { nodeEnv, type RuntimeEnv } from "@repo/env";
import { loggerEnv } from "@repo/logger";
import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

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
      // One folder per project under it: its git repository, later its checkouts and Dev.
      WORKSPACES_DIR: z.string().default(".workspaces"),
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
      // pnpm, which installs and checks the projects: on the PATH in the image.
      PNPM: z.string().default("pnpm"),
      // What checks a project once installed, after `pnpm`: its CI, as ADR 0019 has it.
      CHECK_ARGS: z.string().default("turbo run typecheck lint --output-logs=errors-only"),
      // The longest a step of a job (an install, the checks) may run.
      JOB_STEP_TIMEOUT_MS: z.coerce
        .number()
        .int()
        .positive()
        .default(15 * 60_000),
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
