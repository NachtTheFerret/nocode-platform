import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";

import { type ApiEnv, ENV } from "#src/env";

/** Keys are compared by their digests: in a time that tells nothing of the key, whatever its length. */
const digest = (text: string) => createHash("sha256").update(text).digest();

/**
 * The admin API answers whoever holds ADMIN_API_KEY, given as `Authorization: Bearer <key>`.
 * Without the variable it is closed, and answers as a route that does not exist.
 */
@Injectable()
export class AdminKeyGuard implements CanActivate {
  /** The digest of ADMIN_API_KEY, made once; none when the admin API is closed. */
  private readonly key: Buffer | undefined;

  constructor(@Inject(ENV) env: ApiEnv) {
    this.key = env.ADMIN_API_KEY === undefined ? undefined : digest(env.ADMIN_API_KEY);
  }

  canActivate(context: ExecutionContext) {
    // Express keeps the path as asked in `originalUrl`.
    const request = context.switchToHttp().getRequest<IncomingMessage & { originalUrl?: string }>();
    if (this.key === undefined) {
      // The very answer of Nest to a path it does not know.
      throw new NotFoundException(`Cannot ${request.method} ${request.originalUrl ?? request.url}`);
    }
    const header = request.headers.authorization ?? "";
    const given = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
    if (!timingSafeEqual(digest(given), this.key)) {
      throw new UnauthorizedException("A key of the admin API is expected");
    }
    return true;
  }
}
