// feature:email
import { AsyncResource } from "node:async_hooks";

// end feature:email
import { passkey } from "@better-auth/passkey";
import { Logger } from "@nestjs/common";
import { ac, OAUTH_METHODS, type OAuthMethod, roles } from "@repo/auth";
import { accounts, type Db, passkeys, sessions, users, verifications } from "@repo/db";
// feature:email
import type { Mailer } from "@repo/email";
// end feature:email
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { createAuthMiddleware, isAPIError } from "better-auth/api";
import { admin, genericOAuth, username } from "better-auth/plugins";
// feature:email
import { eq } from "drizzle-orm";
// end feature:email
import { lt } from "drizzle-orm";

import type { AuthEnv } from "#src/auth/env";

export const AUTH = Symbol("AUTH");

/** The levels of Better Auth, as Nest names them. */
const LOG_LEVELS = { debug: "debug", info: "log", warn: "warn", error: "error" } as const;

interface AuthOptions {
  env: AuthEnv;
  db: Db;
  // feature:email
  mailer: Mailer;
  // end feature:email
}

// feature:email
/**
 * Three emails of a kind an hour at most to an address: sign-ins of an unconfirmed account and
 * reset requests, looped from many places, flood no inbox and spend no quota of the SMTP
 * provider. `take` counts an email at once, as many may be asked before SMTP answers; it gives
 * back a function that returns the slot of an email SMTP did not take, which may go again.
 */
export function emailQuota() {
  const limit = 3;
  const windowMs = 60 * 60 * 1000;
  const sent = new Map<string, number[]>();
  let swept = 0;
  const recent = (key: string, now: number) => {
    // The addresses of no recent email go, once a window.
    if (now - swept >= windowMs) {
      swept = now;
      for (const [other, times] of sent) {
        if (times.every((at) => now - at >= windowMs)) {
          sent.delete(other);
        }
      }
    }
    return (sent.get(key) ?? []).filter((at) => now - at < windowMs);
  };
  return {
    take(key: string, now = Date.now()) {
      const times = recent(key, now);
      if (times.length >= limit) {
        return undefined;
      }
      sent.set(key, [...times, now]);
      return () => {
        const current = sent.get(key) ?? [];
        const index = current.indexOf(now);
        if (index !== -1) {
          current.splice(index, 1);
        }
      };
    },
  };
}
// end feature:email

/**
 * Removes the sessions and verifications past their date, which Better Auth deletes only when
 * they come back: those of users who never do keep an address and a browser for good.
 */
export async function purgeExpired(db: Db) {
  const now = new Date();
  await db.delete(sessions).where(lt(sessions.expiresAt, now));
  await db.delete(verifications).where(lt(verifications.expiresAt, now));
}

/** Better Auth with the methods of AUTH_METHODS (ADR 0014). */
export function createAuth({
  env,
  db,
  // feature:email
  mailer,
  // end feature:email
}: AuthOptions) {
  const logger = new Logger("Auth");
  const methods = new Set(env.AUTH_METHODS);
  const url = new URL(env.BETTER_AUTH_URL);
  const client = (method: OAuthMethod) => {
    const name = method.toUpperCase() as Uppercase<OAuthMethod>;
    return {
      clientId: env[`${name}_CLIENT_ID`] ?? "",
      clientSecret: env[`${name}_CLIENT_SECRET`] ?? "",
    };
  };
  // SimpleLogin goes through genericOAuth, below.
  const providers = OAUTH_METHODS.filter(
    (method): method is Exclude<OAuthMethod, "simplelogin"> =>
      method !== "simplelogin" && methods.has(method),
  );
  // Always registered, so that the type of Auth (auth.api) does not depend on AUTH_METHODS: the
  // routes of a method that is off are disabled, and answer 404.
  const optional = {
    username: username(),
    passkey: passkey({ rpID: url.hostname, rpName: env.APP_NAME, origin: url.origin }),
  };
  // feature:email
  // Not awaited: the time of the answer would tell whether the account exists. A failure is
  // logged; the user asks again.
  const quota = emailQuota();
  const send = (to: string, subject: string, text: string) => {
    const release = quota.take(`${subject}\n${to}`);
    if (!release) {
      logger.warn(`Not sent, too many of them to one address: ${subject}`);
      return;
    }
    mailer.send({ to, subject, text }).catch((error: unknown) => {
      release();
      logger.error(error);
    });
  };
  // An address signed up again, by its owner after someone else maybe: the link to choose the
  // password, which signs out whoever made the account. Set once Better Auth is made.
  let sendResetLink = (_email: string) => {};
  // Run as from here, outside any request: Better Auth keeps the transaction of a sign-up in an
  // AsyncLocalStorage, whose connection goes back to the pool once it commits.
  const outsideRequests = AsyncResource.bind((task: () => void) => task());
  // end feature:email

  const auth = betterAuth({
    appName: env.APP_NAME,
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(db, {
      provider: "pg",
      // A sign-up writes the user, then its password: stopped between the two, the address
      // would stay taken by an account no one can sign in to.
      transaction: true,
      schema: {
        user: users,
        session: sessions,
        account: accounts,
        verification: verifications,
        passkey: passkeys,
      },
    }),
    advanced: { database: { generateId: "uuid" } },
    logger: {
      // After the message comes an error or some details, which pino logs only as a field. The
      // message itself is an error at times.
      log: (level, message: unknown, detail?: unknown) => {
        const [text, cause] =
          message instanceof Error ? [message.message, message] : [message, detail];
        logger[LOG_LEVELS[level]](
          cause instanceof Error ? { err: cause } : { detail: cause },
          text,
        );
      },
    },
    emailAndPassword: {
      enabled: methods.has("email"),
      // feature:email
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
      // Not awaited: the answer must not take longer for an address that is taken.
      onExistingUserSignUp: async ({ user }) => outsideRequests(() => sendResetLink(user.email)),
      // As for a new address: the admin plugin sets the role of a user it makes, and the answer
      // would tell a taken address by its role, null.
      customSyntheticUser: ({ coreFields, additionalFields, id }) => ({
        ...coreFields,
        role: "user",
        banned: false,
        banReason: null,
        banExpires: null,
        ...additionalFields,
        id,
      }),
      sendResetPassword: async ({ user, url: link }) => {
        send(
          user.email,
          `Reset your password for ${env.APP_NAME}`,
          `Hello,\n\nTo choose a new password, open this link within an hour:\n${link}\n\nIf you did not ask for it, nor sign up, ignore this email: your password stays as it is.`,
        );
      },
      // The link of the email proves the address, as a confirmation does: an owner who signed up
      // again (onExistingUserSignUp) signs in at once.
      onPasswordReset: async ({ user }) => {
        await db.update(users).set({ emailVerified: true }).where(eq(users.id, user.id));
      },
      // end feature:email
    },
    // feature:email
    emailVerification: {
      sendOnSignUp: true,
      // A sign-in before the confirmation sends a new link: the first one may be lost.
      sendOnSignIn: true,
      // The link confirms, and signs no one in: it may be someone else's, sent to sign the
      // reader in to an account of theirs. Every link leads to the sign-in page, which says
      // the address is confirmed, or why not.
      autoSignInAfterVerification: false,
      // No name in the emails: anyone may sign up with any address, and a name of their own
      // would read as the words of the site.
      sendVerificationEmail: async ({ user, url }) => {
        const link = new URL(url);
        link.searchParams.set("callbackURL", "/sign-in?confirmed=true");
        send(
          user.email,
          `Confirm your email for ${env.APP_NAME}`,
          `Hello,\n\nTo confirm your email address, open this link:\n${link.href}\n\nIf you did not create an account, ignore this email.`,
        );
      },
    },
    // end feature:email
    account: {
      // Linked from the account page, signed in to both: the user owns them, whatever their
      // addresses. Linking on sign-in still asks the same verified address (ADR 0014).
      accountLinking: { allowDifferentEmails: true },
      // Unused by the template, kept by Better Auth: unreadable in a dump or a backup.
      encryptOAuthTokens: true,
    },
    user: {
      // A provider that did not verify the address could give anyone's: its account would stay
      // linked once the owner gets the address back. Whatever the route: a callback, an id token.
      validateUserInfo: ({ user, source }) =>
        source.method === "oauth" && source.action === "create-user" && !user.emailVerified
          ? { error: "email_not_verified_by_provider" }
          : undefined,
    },
    socialProviders: Object.fromEntries(providers.map((method) => [method, client(method)])),
    disabledPaths: (["username", "passkey"] as const)
      .filter((method) => !methods.has(method))
      .flatMap((method) => Object.values(optional[method].endpoints).map(({ path }) => path)),
    plugins: [
      optional.username,
      optional.passkey,
      // Proton has no sign-in for other sites; SimpleLogin, its alias service, does.
      genericOAuth({
        config: methods.has("simplelogin")
          ? [
              {
                providerId: "simplelogin",
                discoveryUrl: "https://app.simplelogin.io/.well-known/openid-configuration",
                scopes: ["openid", "profile", "email"],
                ...client("simplelogin"),
              },
            ]
          : [],
      }),
      admin({ ac, roles }),
    ],
    hooks: {
      // A password an admin sets, for a stolen account say, signs out its sessions, as a reset
      // does: Better Auth changes the password only.
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/admin/set-user-password" && !isAPIError(ctx.context.returned)) {
          await ctx.context.internalAdapter.deleteUserSessions(ctx.body.userId);
        }
      }),
    },
  });
  // feature:email
  sendResetLink = (email) => {
    auth.api
      .requestPasswordReset({ body: { email, redirectTo: "/reset-password" } })
      .catch((error: unknown) => logger.error({ err: error }, "No link to choose a password"));
  };
  // end feature:email
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
