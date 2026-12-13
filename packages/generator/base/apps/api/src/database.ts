import { Global, Inject, Logger, Module, type OnApplicationShutdown } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { createDb, type Db } from "@repo/db";

import { DatabaseErrorFilter } from "#src/database-errors";
import { type ApiEnv, ENV } from "#src/env";

export const DB = Symbol("DB");

@Global()
@Module({
  providers: [
    {
      provide: DB,
      inject: [ENV],
      useFactory: (env: ApiEnv) => createDb(env.DATABASE_URL, new Logger("Postgres")),
    },
    // A statement Postgres refuses in a request answers what is wrong, not a mute 500.
    { provide: APP_FILTER, useClass: DatabaseErrorFilter },
  ],
  exports: [DB],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(DB) private readonly db: Db) {}

  async onApplicationShutdown() {
    await this.db.$client.end();
  }
}
