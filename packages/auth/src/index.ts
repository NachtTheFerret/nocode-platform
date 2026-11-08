// What the API and the SPA share about authentication (ADR 0014): the sign-in methods, and the
// roles with what they allow. Safe in the browser.
import { createAccessControl } from "better-auth/plugins/access";
import { adminAc, defaultStatements, userAc } from "better-auth/plugins/admin/access";
import { z } from "zod";

/** Every sign-in method; AUTH_METHODS of the API picks those a deployment offers. */
export const SIGN_IN_METHODS = [
  "email",
  "username",
  "passkey",
  "discord",
  "google",
  "github",
  "simplelogin",
] as const;

export type SignInMethod = (typeof SIGN_IN_METHODS)[number];

/** The methods through an OAuth provider, which need its client id and secret. */
export const OAUTH_METHODS = ["discord", "google", "github", "simplelogin"] as const;

export type OAuthMethod = (typeof OAUTH_METHODS)[number];

export const signInMethodsSchema = z.object({ methods: z.array(z.enum(SIGN_IN_METHODS)) });

/**
 * What can be done to what. The admin plugin of Better Auth owns `user` and `session`; a project
 * adds its own resources, such as `invoice: ["create", "read", "delete"]`.
 */
const statement = { ...defaultStatements } as const;

export const ac = createAccessControl(statement);

/** Each role grants part of the statement; a new role is one more entry. */
export const roles = {
  user: ac.newRole({ ...userAc.statements }),
  admin: ac.newRole({ ...adminAc.statements }),
};

export type Role = keyof typeof roles;

/** Actions on resources, as `@RequirePermissions()` of the API and `can` of the SPA take them. */
export type Permissions = { [R in keyof typeof statement]?: (typeof statement)[R][number][] };
