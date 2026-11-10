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

/** Compared by their digests: in a time that tells nothing of the key, whatever their lengths. */
function sameKey(given: string, key: string) {
  const digest = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(digest(given), digest(key));
}

/**
 * The admin API answers whoever holds ADMIN_API_KEY, given as `Authorization: Bearer <key>`.
 * Without the variable it is closed, and answers as a route that does not exist.
 */
@Injectable()
export class AdminKeyGuard implements CanActivate {
  constructor(@Inject(ENV) private readonly env: ApiEnv) {}

  canActivate(context: ExecutionContext) {
    const key = this.env.ADMIN_API_KEY;
    if (key === undefined) {
      throw new NotFoundException();
    }
    const header = context.switchToHttp().getRequest<IncomingMessage>().headers.authorization ?? "";
    const given = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
    if (!sameKey(given, key)) {
      throw new UnauthorizedException("A key of the admin API is expected");
    }
    return true;
  }
}
