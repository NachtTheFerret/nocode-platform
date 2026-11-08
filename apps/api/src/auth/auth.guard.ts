import type { IncomingHttpHeaders } from "node:http";

import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Permissions } from "@repo/auth";
import { fromNodeHeaders } from "better-auth/node";

import { AUTH, type Auth } from "#src/auth/auth";
import { IS_PUBLIC, PERMISSIONS, type SignedInRequest } from "#src/auth/decorators";

/** Every route asks a session, unless marked @Public() (ADR 0014). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(AUTH) private readonly auth: Auth,
  ) {}

  async canActivate(context: ExecutionContext) {
    const targets = [context.getHandler(), context.getClass()];
    // A permission, of the route or of its controller, asks a session even under @Public().
    const permissions = this.reflector.getAllAndOverride<Permissions>(PERMISSIONS, targets);
    const open = permissions
      ? undefined
      : this.reflector.getAllAndOverride<"anyone" | "viewer">(IS_PUBLIC, targets);
    if (open === "anyone") {
      return true;
    }
    const request = context
      .switchToHttp()
      .getRequest<Partial<SignedInRequest> & { headers: IncomingHttpHeaders }>();
    // disableRefresh: renewing a session changes its cookie, and only the routes of Better Auth
    // send the new one.
    const found = await this.auth.api
      .getSession({ headers: fromNodeHeaders(request.headers), query: { disableRefresh: true } })
      .catch((cause: unknown) => {
        // A failed check is not a refusal. Logged by Better Auth already; an HttpException is
        // not logged again.
        throw new ServiceUnavailableException(undefined, { cause });
      });
    if (!found) {
      // A visitor, on a route open to all that reads the session of a signed-in one.
      if (open === "viewer") {
        return true;
      }
      throw new UnauthorizedException();
    }
    request.user = found.user;
    request.session = found.session;
    if (permissions) {
      // A failure is not logged by Better Auth here: left to Nest, which logs it with a 500.
      const { success } = await this.auth.api.userHasPermission({
        body: { userId: found.user.id, permissions },
      });
      if (!success) {
        throw new ForbiddenException();
      }
    }
    return true;
  }
}
