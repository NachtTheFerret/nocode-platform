import { setTimeout as sleep } from "node:timers/promises";

import { Controller, Get, Inject, Logger } from "@nestjs/common";
import { HealthCheck, HealthCheckService, HealthIndicatorService } from "@nestjs/terminus";
import { type Db, pingDb } from "@repo/db";
// feature:queue
import { pingConnection } from "@repo/queue";
// end feature:queue
// feature:files
import { pingStorage, type Storage } from "@repo/storage";
// end feature:files
// feature:queue
import type { Redis } from "ioredis";
// end feature:queue

// feature:auth
import { Public } from "#src/auth/decorators";
// end feature:auth
import { DB } from "#src/database";
// feature:files
import { STORAGE } from "#src/storage";
// end feature:files
// feature:queue
import { VALKEY } from "#src/valkey";
// end feature:queue

const PROBE_TIMEOUT_MS = 3000;

@Controller("health")
// feature:auth
@Public()
// end feature:auth
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    private readonly health: HealthCheckService,
    private readonly indicators: HealthIndicatorService,
    @Inject(DB) private readonly db: Db,
    // feature:queue
    @Inject(VALKEY) private readonly valkey: Redis,
    // end feature:queue
    // feature:files
    @Inject(STORAGE) private readonly storage: Storage,
    // end feature:files
  ) {}

  @Get()
  @HealthCheck()
  checkHealth() {
    return this.health.check([
      () => this.probe("postgres", () => pingDb(this.db)),
      // feature:queue
      () => this.probe("valkey", () => pingConnection(this.valkey)),
      // end feature:queue
      // feature:files
      () => this.probe("storage", () => pingStorage(this.storage)),
      // end feature:files
    ]);
  }

  private async probe(key: string, ping: () => Promise<unknown>) {
    const indicator = this.indicators.check(key);
    try {
      // A dependency that stops answering is down too: /health answers whatever hangs.
      await Promise.race([
        ping(),
        sleep(PROBE_TIMEOUT_MS, undefined, { ref: false }).then(() => {
          throw new Error(`No answer within ${PROBE_TIMEOUT_MS} ms`);
        }),
      ]);
      return indicator.up();
    } catch (error) {
      // In the logs only: the answer of /health names no host.
      this.logger.error({ err: error }, `${key} is down`);
      return indicator.down();
    }
  }
}
