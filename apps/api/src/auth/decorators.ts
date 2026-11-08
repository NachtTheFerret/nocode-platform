import { createParamDecorator, type ExecutionContext, SetMetadata } from "@nestjs/common";
import type { Permissions } from "@repo/auth";

import type { Auth } from "#src/auth/auth";

type Session = NonNullable<Awaited<ReturnType<Auth["api"]["getSession"]>>>;

/** A request that passed the guard. */
export interface SignedInRequest {
  user: Session["user"];
  session: Session["session"];
}

export const IS_PUBLIC = Symbol("IS_PUBLIC");
export const PERMISSIONS = Symbol("PERMISSIONS");

/**
 * Open to anyone: the guard asks no session (ADR 0014). With `viewer`, it still reads the
 * session of a signed-in visitor, for what the route shows them (`@Viewer()`).
 */
export const Public = ({ viewer = false }: { viewer?: boolean } = {}) =>
  SetMetadata(IS_PUBLIC, viewer ? "viewer" : "anyone");

/** Asks the role of the signed-in user to allow these actions: 403 otherwise. */
export const RequirePermissions = (permissions: Permissions) =>
  SetMetadata(PERMISSIONS, permissions);

/** The signed-in user. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext) =>
    context.switchToHttp().getRequest<SignedInRequest>().user,
);

/** On a route `@Public({ viewer: true })`: the id of the signed-in visitor, if any. */
export const Viewer = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string | undefined =>
    context.switchToHttp().getRequest<Partial<SignedInRequest>>().user?.id,
);
