import { Inject, Logger, Module, type OnApplicationShutdown } from "@nestjs/common";
import { createDb, type Db } from "@repo/db";
import { createAdmin } from "@repo/workflow/admin";

import { ADMIN, AdminController } from "#src/admin/admin.controller";
import { AdminKeyGuard } from "#src/admin/admin.guard";
import { branchOf } from "#src/admin/local";
import { AdminTestController, TestModeGuard } from "#src/admin/test.controller";
import { type ApiEnv, ENV } from "#src/env";
import { IDENTITY } from "#src/identity";

export const ADMIN_DB = Symbol("ADMIN_DB");

/**
 * The reads of the admin API go through a pool of their own: few connections, read only, and a
 * statement stopped after 4 s. A dashboard that asks a lot never takes the connections of the
 * engine, and a query a client gave up on stops in Postgres too.
 */
export const ADMIN_POOL = { max: 3, statementTimeoutMs: 4000, readOnly: true } as const;

/** The admin API of the project: `/admin/v1`, behind ADMIN_API_KEY. */
@Module({
  controllers: [AdminController, AdminTestController],
  providers: [
    {
      provide: ADMIN_DB,
      inject: [ENV],
      useFactory: (env: ApiEnv) =>
        createDb(env.DATABASE_URL, new Logger("Postgres (admin)"), ADMIN_POOL),
    },
    {
      provide: ADMIN,
      inject: [ADMIN_DB, ENV],
      // In development, the branch the developer checked out: the console says what Local runs;
      // and the test mode is open.
      useFactory: async (db: Db, env: ApiEnv) =>
        createAdmin(db, {
          app: { id: IDENTITY.id },
          branch: env.NODE_ENV === "production" ? null : await branchOf(process.cwd()),
          test: env.NODE_ENV !== "production",
        }),
    },
    AdminKeyGuard,
    TestModeGuard,
  ],
})
export class AdminModule implements OnApplicationShutdown {
  constructor(@Inject(ADMIN_DB) private readonly db: Db) {}

  async onApplicationShutdown() {
    await this.db.$client.end();
  }
}
