import { OAUTH_METHODS, SIGN_IN_METHODS } from "@repo/auth";
import type { RuntimeEnv } from "@repo/env";
import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

export function authEnv(runtimeEnv: RuntimeEnv = process.env) {
  return createEnv({
    server: {
      /** Shown by the passkey prompts of the browser, and in the emails if any. */
      APP_NAME: z.string().min(1),
      BETTER_AUTH_SECRET: z.string().min(32),
      /** Where the browser reaches Better Auth: the site, then /api/auth. */
      BETTER_AUTH_URL: z
        .url()
        .refine(
          (url) => new URL(url).pathname === "/api/auth",
          "the site, without a path or a / at its end, then /api/auth",
        ),
      /** The sign-in methods offered, separated by commas: email,username,passkey,discord… */
      AUTH_METHODS: z
        .string()
        .transform((list) => list.split(",").map((method) => method.trim()))
        .pipe(z.array(z.enum(SIGN_IN_METHODS)).min(1)),
      DISCORD_CLIENT_ID: z.string().optional(),
      DISCORD_CLIENT_SECRET: z.string().optional(),
      GOOGLE_CLIENT_ID: z.string().optional(),
      GOOGLE_CLIENT_SECRET: z.string().optional(),
      GITHUB_CLIENT_ID: z.string().optional(),
      GITHUB_CLIENT_SECRET: z.string().optional(),
      SIMPLELOGIN_CLIENT_ID: z.string().optional(),
      SIMPLELOGIN_CLIENT_SECRET: z.string().optional(),
    },
    // An OAuth method needs its client; username signs in to accounts made by email.
    createFinalSchema: (shape) =>
      z.object(shape).superRefine((env, context) => {
        for (const method of OAUTH_METHODS) {
          const name = method.toUpperCase() as Uppercase<typeof method>;
          const configured = env[`${name}_CLIENT_ID`] && env[`${name}_CLIENT_SECRET`];
          if (env.AUTH_METHODS.includes(method) && !configured) {
            context.addIssue({
              code: "custom",
              path: ["AUTH_METHODS"],
              message: `${method} needs ${name}_CLIENT_ID and ${name}_CLIENT_SECRET`,
            });
          }
        }
        if (env.AUTH_METHODS.includes("username") && !env.AUTH_METHODS.includes("email")) {
          context.addIssue({
            code: "custom",
            path: ["AUTH_METHODS"],
            message: "username needs email: accounts are made with an email address",
          });
        }
        // Accounts are made by email or by a provider: every method but these two.
        const makesAccounts = env.AUTH_METHODS.some(
          (method) => method !== "passkey" && method !== "username",
        );
        if (env.AUTH_METHODS.includes("passkey") && !makesAccounts) {
          context.addIssue({
            code: "custom",
            path: ["AUTH_METHODS"],
            message: "passkey needs email or a provider: a passkey is added to an account",
          });
        }
      }),
    runtimeEnv,
    emptyStringAsUndefined: true,
  });
}

export type AuthEnv = ReturnType<typeof authEnv>;
