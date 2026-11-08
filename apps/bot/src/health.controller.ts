import { setTimeout as sleep } from "node:timers/promises";

import { Controller, Get, Inject, Logger } from "@nestjs/common";
import { HealthCheck, HealthCheckService, HealthIndicatorService } from "@nestjs/terminus";
import { type Db, pingDb } from "@repo/db";
import { pingConnection } from "@repo/queue";
import { Client, Status } from "discord.js";
import type { Redis } from "ioredis";

import { DB } from "#src/database";
import { VALKEY } from "#src/valkey";

const PROBE_TIMEOUT_MS = 3000;

/** Whether the gateway of Discord is connected: isReady() stays true once it was. */
export function isConnected(client: Client) {
  const { shards } = client.ws;
  return shards.size > 0 && shards.every((shard) => shard.status === Status.Ready);
}

@Controller("health")
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    private readonly health: HealthCheckService,
    private readonly indicators: HealthIndicatorService,
    private readonly discord: Client,
    @Inject(DB) private readonly db: Db,
    @Inject(VALKEY) private readonly valkey: Redis,
  ) {}

  @Get()
  @HealthCheck()
  checkHealth() {
    return this.health.check([
      () => this.probe("postgres", () => pingDb(this.db)),
      () => this.probe("valkey", () => pingConnection(this.valkey)),
      () =>
        this.probe("discord", async () => {
          if (!isConnected(this.discord)) {
            throw new Error("The gateway is not connected");
          }
        }),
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
