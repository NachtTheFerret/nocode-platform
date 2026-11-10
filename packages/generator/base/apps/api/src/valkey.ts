import { Global, Inject, Logger, Module, type OnApplicationShutdown } from "@nestjs/common";
import { closeConnection, createConnection } from "@repo/queue";
import type { Redis } from "ioredis";

import { type ApiEnv, ENV } from "#src/env";

export const VALKEY = Symbol("VALKEY");

@Global()
@Module({
  providers: [
    {
      provide: VALKEY,
      inject: [ENV],
      useFactory: (env: ApiEnv) => createConnection(env.VALKEY_URL, new Logger("Valkey")),
    },
  ],
  exports: [VALKEY],
})
export class ValkeyModule implements OnApplicationShutdown {
  constructor(@Inject(VALKEY) private readonly valkey: Redis) {}

  async onApplicationShutdown() {
    await closeConnection(this.valkey);
  }
}
