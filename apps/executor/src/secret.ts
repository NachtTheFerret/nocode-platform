import { timingSafeEqual } from "node:crypto";

import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  Inject,
  Injectable,
} from "@nestjs/common";

import { type AppEnv, ENV } from "#src/env";

/**
 * Whether an Authorization header carries the secret, compared in constant time. Without a
 * secret, no header does.
 */
export function hasSecret(header: string | undefined, secret: string | undefined) {
  if (!secret) return false;
  const given = Buffer.from((header ?? "").replace(/^Bearer /, ""));
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Every action needs the secret shared with the API, as a bearer token. */
@Injectable()
export class SecretGuard implements CanActivate {
  constructor(@Inject(ENV) private readonly env: AppEnv) {}

  canActivate(context: ExecutionContext) {
    const secret = this.env.EXECUTOR_SECRET;
    if (!secret) {
      throw new HttpException({ title: "EXECUTOR_SECRET is not set: run pnpm bootstrap" }, 503);
    }
    const request = context.switchToHttp().getRequest<{ headers: { authorization?: string } }>();
    if (!hasSecret(request.headers.authorization, secret)) {
      throw new HttpException({ title: "Wrong or missing secret" }, 401);
    }
    return true;
  }
}
