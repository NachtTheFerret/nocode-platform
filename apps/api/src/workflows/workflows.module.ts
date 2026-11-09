import {
  type ArgumentsHost,
  type BeforeApplicationShutdown,
  Catch,
  Global,
  HttpException,
  Inject,
  Logger,
  Module,
} from "@nestjs/common";
import { APP_FILTER, BaseExceptionFilter } from "@nestjs/core";
import type { Db } from "@repo/db";
import { createEngine, type Engine, WorkflowError } from "@repo/workflow";
import type { Redis } from "ioredis";

import { DB } from "#src/database";
import { VALKEY } from "#src/valkey";
import { events, workflows } from "#src/workflows/definitions";

export const ENGINE = Symbol("ENGINE");

/** A workflow that refuses answers with its status, like an HttpException. */
@Catch(WorkflowError)
class WorkflowErrorFilter extends BaseExceptionFilter {
  override catch(error: WorkflowError, host: ArgumentsHost) {
    super.catch(new HttpException(error.message, error.status), host);
  }
}

/** The roles of the engine are started by main.ts, once the migrations have run. */
@Global()
@Module({
  providers: [
    {
      provide: ENGINE,
      inject: [DB, VALKEY],
      useFactory: (db: Db, connection: Redis) =>
        createEngine({ db, connection, workflows, events, logger: new Logger("Workflows") }),
    },
    { provide: APP_FILTER, useClass: WorkflowErrorFilter },
  ],
  exports: [ENGINE],
})
export class WorkflowsModule implements BeforeApplicationShutdown {
  constructor(@Inject(ENGINE) private readonly engine: Engine) {}

  /** Before the connections close, in onApplicationShutdown: the runs under way end first. */
  async beforeApplicationShutdown() {
    await this.engine.stop();
  }
}
