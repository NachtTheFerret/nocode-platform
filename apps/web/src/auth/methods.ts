import { OAUTH_METHODS, type OAuthMethod, type SignInMethod } from "@repo/auth";

import { useListSignInMethods } from "#src/api/generated/api";

/** The sign-in methods the API offers: set by its deployment, so read once. */
export function useSignInMethods() {
  return useListSignInMethods({ query: { staleTime: Infinity } });
}

export const OAUTH_LABELS: Record<OAuthMethod, string> = {
  discord: "Discord",
  google: "Google",
  github: "GitHub",
  // Proton has no sign-in for other sites; SimpleLogin, its alias service, does (ADR 0014).
  simplelogin: "SimpleLogin (Proton)",
};

/** The OAuth methods among `methods`, in the order of OAUTH_METHODS. */
export function oauthMethods(methods: readonly SignInMethod[]) {
  return OAUTH_METHODS.filter((method) => methods.includes(method));
}
