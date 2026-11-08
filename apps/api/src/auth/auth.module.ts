import {
  type BeforeApplicationShutdown,
  Global,
  Inject,
  Logger,
  Module,
  type OnApplicationBootstrap,
} from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import type { Db } from "@repo/db";
// feature:email
import type { Mailer } from "@repo/email";
// end feature:email

import { AUTH, createAuth, purgeExpired } from "#src/auth/auth";
import { AuthGuard } from "#src/auth/auth.guard";
import { SignInMethodsController } from "#src/auth/sign-in-methods.controller";
import { DB } from "#src/database";
// feature:email
import { MAILER } from "#src/email";
// end feature:email
import { type ApiEnv, ENV } from "#src/env";

/** Better Auth, served under /api/auth by configureApp, and the guard of every route. */
@Global()
@Module({
  controllers: [SignInMethodsController],
  providers: [
    {
      provide: AUTH,
      inject: [
        ENV,
        DB,
        // feature:email
        MAILER,
        // end feature:email
      ],
      useFactory: (
        env: ApiEnv,
        db: Db,
        // feature:email
        mailer: Mailer,
        // end feature:email
      ) =>
        createAuth({
          env,
          db,
          // feature:email
          mailer,
          // end feature:email
        }),
    },
    // A class aliased as APP_GUARD: a test can replace AuthGuard, not APP_GUARD.
    AuthGuard,
    { provide: APP_GUARD, useExisting: AuthGuard },
  ],
  exports: [AUTH],
})
export class AuthModule implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private purging?: NodeJS.Timeout;
  private purge?: Promise<void>;

  constructor(@Inject(DB) private readonly db: Db) {}

  /** At startup, then every day. */
  onApplicationBootstrap() {
    const purge = () => {
      this.purge = purgeExpired(this.db).catch((error: unknown) => {
        new Logger("Auth").warn({ err: error }, "The expired sessions were not purged");
      });
    };
    purge();
    this.purging = setInterval(purge, 24 * 60 * 60 * 1000).unref();
  }

  /** Before the pool closes, in onApplicationShutdown: a purge under way ends first. */
  async beforeApplicationShutdown() {
    clearInterval(this.purging);
    await this.purge;
  }
}
