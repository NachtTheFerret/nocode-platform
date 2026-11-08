import { Global, Inject, Logger, Module, type OnApplicationShutdown } from "@nestjs/common";
import { createDb, type Db } from "@repo/db";

import { type BotEnv, ENV } from "#src/env";

export const DB = Symbol("DB");

@Global()
@Module({
  providers: [
    {
      provide: DB,
      inject: [ENV],
      useFactory: (env: BotEnv) => createDb(env.DATABASE_URL, new Logger("Postgres")),
    },
  ],
  exports: [DB],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(DB) private readonly db: Db) {}

  async onApplicationShutdown() {
    await this.db.$client.end();
  }
}
