import { passkeyClient } from "@better-auth/passkey/client";
import { ac, type Permissions, type Role, roles } from "@repo/auth";
import { useMutation } from "@tanstack/react-query";
import { adminClient, usernameClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import { z } from "zod";

/** Better Auth from the browser, under /api/auth of the site, its default path (ADR 0014). */
export const authClient = createAuthClient({
  plugins: [usernameClient(), passkeyClient(), adminClient({ ac, roles })],
});

export type Session = typeof authClient.$Infer.Session;

/** Whether the roles of `user` grant `permissions`: the check of the API, to hide what it refuses. */
export function can(user: Session["user"], permissions: Permissions) {
  // One role or several separated by commas, as the API stores them; Better Auth splits them.
  return authClient.admin.checkRolePermission({ role: user.role as Role, permissions });
}

interface Refusal {
  code?: string | undefined;
  message?: string | undefined;
  status: number;
  statusText: string;
}

/** What a call of Better Auth gives: its data, or why it was refused. */
interface Result<T> {
  data: T | null;
  error: Refusal | null;
}

/** The codes of Better Auth whose message is that of a library, said for people. */
const MESSAGES: Record<string, string> = {
  // The prompt of a passkey, closed or failed.
  AUTH_CANCELLED: "The passkey prompt was closed: try again.",
  ERROR_CEREMONY_ABORTED: "The passkey prompt was closed: try again.",
  ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY: "The passkey prompt was closed: try again.",
  // The `error` of a provider, back on the site.
  account_not_linked:
    "This account is not linked to yours: sign in another way, then link it from your account.",
  account_already_linked_to_different_user: "This account is linked to another user.",
  email_not_verified_by_provider:
    "The provider has not verified this address: verify it there, or sign up another way.",
  // The token of a reset link, expired or used since the page opened.
  INVALID_TOKEN: "This link is not valid, or has expired: ask for a new one.",
  // A sign-in refused, by any method.
  BANNED_USER: "This account is suspended.",
  EMAIL_NOT_VERIFIED: "Confirm your address first, by the link of the email we sent.",
  // Adding a passkey or unlinking an account asks a sign-in of the last day (freshAge).
  SESSION_NOT_FRESH: "Sign out, then sign in again: this asks a sign-in of the last day.",
};

/** What to show for the `error` of a provider: a sentence, never the code alone. */
export function describeProviderError(code: string) {
  return MESSAGES[code] ?? `The provider did not let you in (${code}): try again.`;
}

/**
 * The data of a Better Auth call; its refusal thrown, with its status, as TanStack Query expects
 * and as errorMessage says it. An answer without a body (a proxy's, over HTTP/2) has no message.
 */
export async function dataOf<T>(call: Promise<Result<T>>) {
  const { data, error } = await call;
  if (error) {
    const message = (error.code && MESSAGES[error.code]) || error.message || error.statusText;
    throw Object.assign(new Error(message), { status: error.status });
  }
  return data as T;
}

/** The `error` of a provider in a search param: a code, never a text a link could write. */
export const providerError = z
  .string()
  .regex(/^[a-z0-9_]+$/i)
  .optional()
  .catch(undefined);

/**
 * A Better Auth call from a button: `isPending` while it runs, its refusal or failure in
 * `error`, then `refresh`, which reloads what it changed.
 */
export function useAuthAction(refresh?: () => unknown) {
  return useMutation({
    mutationFn: (call: () => Promise<Result<unknown>>) => dataOf(call()),
    onSettled: () => refresh?.(),
  });
}
