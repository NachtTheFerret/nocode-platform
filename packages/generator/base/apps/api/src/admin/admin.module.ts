import {
  type BeforeApplicationShutdown,
  Inject,
  Logger,
  Module,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleInit,
} from "@nestjs/common";
import * as schema from "@repo/db";
import { createDb, type Db } from "@repo/db";
import { createInstanceBeat } from "@repo/workflow";
import { createAdmin } from "@repo/workflow/admin";

import { AdminActionsController } from "#src/admin/actions.controller";
import { ADMIN, AdminController } from "#src/admin/admin.controller";
import { AdminKeyGuard } from "#src/admin/admin.guard";
import { describeApp } from "#src/admin/app-description";
import { createData, tablesOf } from "#src/admin/data";
import { AdminDataController, DATA } from "#src/admin/data.controller";
import { branchOf, commitOf } from "#src/admin/local";
import { LOG_TAIL } from "#src/admin/log-tail";
import { METRICS, type Metrics } from "#src/admin/metrics";
import {
  AdminProcessController,
  PROCESS_LOGS,
  PROCESS_METRICS,
} from "#src/admin/process.controller";
import { AdminTestController, TestModeGuard } from "#src/admin/test.controller";
import { DB } from "#src/database";
import { type ApiEnv, ENV, testModeOpen } from "#src/env";
import { IDENTITY } from "#src/identity";
import { INSTANCE } from "#src/instance";
import { WORKFLOW_CATALOG, type WorkflowCatalog } from "#src/workflows/workflows.module";

export const ADMIN_DB = Symbol("ADMIN_DB");
/** The commit of the code that runs, read once at the start: none when unknown. */
export const RUNNING_COMMIT = Symbol("RUNNING_COMMIT");
/** The sign of life of this process in wf.instances, every 10 s (revision 12). */
export const INSTANCE_BEAT = Symbol("INSTANCE_BEAT");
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
  controllers: [
    AdminController,
    AdminTestController,
    AdminDataController,
    AdminProcessController,
    AdminActionsController,
  ],
  providers: [
    {
      provide: ADMIN_DB,
      inject: [ENV],
      useFactory: (env: ApiEnv) =>
        createDb(env.DATABASE_URL, new Logger("Postgres (admin)"), ADMIN_POOL),
    },
    {
      provide: RUNNING_COMMIT,
      inject: [ENV],
      // As APP_COMMIT says it, set by whoever built or started the app; in development, the one
      // checked out.
      useFactory: async (env: ApiEnv) =>
        env.APP_COMMIT ?? (env.NODE_ENV === "production" ? null : await commitOf(process.cwd())),
    },
    {
      provide: INSTANCE_BEAT,
      inject: [DB, WORKFLOW_CATALOG, RUNNING_COMMIT],
      // Through the pool of the app: the pool of the admin API only reads.
      useFactory: (db: Db, catalog: WorkflowCatalog, commit: string | null) =>
        createInstanceBeat({
          db,
          instance: {
            id: INSTANCE.id,
            app: IDENTITY.id,
            commit,
            description: describeApp(IDENTITY, catalog),
          },
          logger: new Logger("Instances"),
        }),
    },
    {
      provide: ADMIN,
      inject: [ADMIN_DB, ENV, RUNNING_COMMIT],
      // In development, the branch the developer checked out: the console says what Local runs.
      // The test mode is open there, and where ADMIN_TEST_MODE opens it.
      useFactory: async (db: Db, env: ApiEnv, commit: string | null) =>
        createAdmin(db, {
          app: { id: IDENTITY.id },
          branch: env.NODE_ENV === "production" ? null : await branchOf(process.cwd()),
          commit,
          test: testModeOpen(env),
          instance: INSTANCE,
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
    // What the process measures of itself and the lines it wrote, from its start (revision 9).
    { provide: PROCESS_METRICS, useValue: METRICS },
    { provide: PROCESS_LOGS, useValue: LOG_TAIL },
    AdminKeyGuard,
    TestModeGuard,
  ],
})
export class AdminModule
  implements OnModuleInit, OnApplicationBootstrap, BeforeApplicationShutdown, OnApplicationShutdown
{
  constructor(
    @Inject(INSTANCE_BEAT) private readonly beat: ReturnType<typeof createInstanceBeat>,
    @Inject(ADMIN_DB) private readonly db: Db,
    @Inject(ADMIN_WRITE_DB) private readonly writeDb: Db | null,
    @Inject(PROCESS_METRICS) private readonly metrics: Metrics,
  ) {}

  /** The process sampled each minute; its requests are counted by configureApp. */
  onModuleInit() {
    this.metrics.start();
  }

  /**
   * Once the app is up, the migrations run: the process says it is alive in wf.instances, so
   * that any API of the project says it runs, with its commit and its versions.
   */
  onApplicationBootstrap() {
    this.beat.start();
  }

  /** Its row goes before the connections close: its app no longer runs if it was the last. */
  async beforeApplicationShutdown() {
    await this.beat.stop();
  }

  async onApplicationShutdown() {
    this.metrics.stop();
    await Promise.all([this.db.$client.end(), this.writeDb?.$client.end()]);
  }
}
