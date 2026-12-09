import { Inject, Logger, Module, type OnApplicationShutdown } from "@nestjs/common";
import * as schema from "@repo/db";
import { createDb, type Db } from "@repo/db";
import { createAdmin } from "@repo/workflow/admin";

import { ADMIN, AdminController } from "#src/admin/admin.controller";
import { AdminKeyGuard } from "#src/admin/admin.guard";
import { createData, tablesOf } from "#src/admin/data";
import { AdminDataController, DATA } from "#src/admin/data.controller";
import { branchOf } from "#src/admin/local";
import { AdminTestController, TestModeGuard } from "#src/admin/test.controller";
import { type ApiEnv, ENV, testModeOpen } from "#src/env";
import { IDENTITY } from "#src/identity";

export const ADMIN_DB = Symbol("ADMIN_DB");
/** The pool that writes the rows of the tables, or none where writing them is closed. */
export const ADMIN_WRITE_DB = Symbol("ADMIN_WRITE_DB");

/**
 * The reads of the admin API go through a pool of their own: few connections, read only, and a
 * statement stopped after 4 s. A dashboard that asks a lot never takes the connections of the
 * engine, and a query a client gave up on stops in Postgres too.
 */
export const ADMIN_POOL = { max: 3, statementTimeoutMs: 4000, readOnly: true } as const;

/** The writes of the rows of the tables: a pool of their own, as small, stopped after 4 s too. */
export const ADMIN_WRITE_POOL = { max: 2, statementTimeoutMs: 4000 } as const;

/**
 * Whether the admin API writes the rows of the tables: as ADMIN_DATA_WRITES says, or in development
 * only. Where it does, its key writes the data.
 */
export function dataWritesOpen(env: Pick<ApiEnv, "ADMIN_DATA_WRITES" | "NODE_ENV">) {
  return env.ADMIN_DATA_WRITES === undefined
    ? env.NODE_ENV !== "production"
    : env.ADMIN_DATA_WRITES === "on";
}

/** The admin API of the project: `/admin/v1`, behind ADMIN_API_KEY. */
@Module({
  controllers: [AdminController, AdminTestController, AdminDataController],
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
      // In development, the branch the developer checked out: the console says what Local runs.
      // The test mode is open there, and where ADMIN_TEST_MODE opens it.
      useFactory: async (db: Db, env: ApiEnv) =>
        createAdmin(db, {
          app: { id: IDENTITY.id },
          branch: env.NODE_ENV === "production" ? null : await branchOf(process.cwd()),
          test: testModeOpen(env),
        }),
    },
    {
      provide: ADMIN_WRITE_DB,
      inject: [ENV],
      useFactory: (env: ApiEnv) =>
        dataWritesOpen(env)
          ? createDb(env.DATABASE_URL, new Logger("Postgres (admin, writes)"), ADMIN_WRITE_POOL)
          : null,
    },
    {
      provide: DATA,
      inject: [ADMIN_DB, ADMIN_WRITE_DB],
      // The tables of the code: those `@repo/db` exports.
      useFactory: (read: Db, write: Db | null) =>
        createData(tablesOf(schema as Record<string, unknown>), { read, write }),
    },
    AdminKeyGuard,
    TestModeGuard,
  ],
})
export class AdminModule implements OnApplicationShutdown {
  constructor(
    @Inject(ADMIN_DB) private readonly db: Db,
    @Inject(ADMIN_WRITE_DB) private readonly writeDb: Db | null,
  ) {}

  async onApplicationShutdown() {
    await Promise.all([this.db.$client.end(), this.writeDb?.$client.end()]);
  }
}
