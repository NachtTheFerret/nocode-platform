import type { Pool, PoolClient } from "pg";

import { BackgroundLoop } from "./background-loop";
import type { EngineLogger } from "./engine";
import type { Faults } from "./faults";
import { EMISSIONS_CHANNEL, type Store } from "./store";
import type { WakeUp } from "./wake";

export interface DispatcherDeps {
  store: Store;
  pool: Pool;
  faults: Faults | undefined;
  logger: EngineLogger;
  sweepIntervalMs: number;
  /** Never rejects: a wake-up that cannot be sent is left to the catch-up task. */
  wake: (wakeUps: WakeUp[]) => Promise<unknown>;
}

/** Empties the outbox: woken by NOTIFY, and by a sweep, as a notification can be lost. */
export class Dispatcher {
  private readonly deps: DispatcherDeps;
  private readonly loop: BackgroundLoop;
  private listener: PoolClient | undefined;
  private started = false;

  constructor(deps: DispatcherDeps) {
    this.deps = deps;
    this.loop = new BackgroundLoop(
      deps.sweepIntervalMs,
      async () => {
        // The connection may have been lost since the last pass.
        await this.listen();
        // A stop does not wait for the whole outbox: what is left stays due in Postgres.
        await this.drain(() => this.started);
      },
      (error) => deps.logger.warn({ err: error }, "The dispatcher is failing, and keeps trying"),
      () => deps.logger.warn({}, "The dispatcher has recovered"),
    );
  }

  /** Also called on a dispatcher that was never started, which has no stop to heed. */
  dispatchOnce(): Promise<number> {
    return this.drain(() => true);
  }

  private async drain(keepGoing: () => boolean): Promise<number> {
    let count = 0;
    while (keepGoing() && (await this.dispatchNext())) {
      count += 1;
    }
    return count;
  }

  /** One emission, in one transaction: its runs, its waits and `dispatched_at` go together. */
  private async dispatchNext(): Promise<boolean> {
    const { store, faults, wake } = this.deps;
    const result = await store.transaction(async (tx) => {
      const occurrenceId = await store.lockNextOccurrence(tx);
      if (!occurrenceId) {
        return undefined;
      }
      const toWake = [
        ...(await store.createSubscribedRuns(tx, occurrenceId)),
        ...(await store.releaseWaits(tx, occurrenceId)),
      ];
      await store.markDispatched(tx, occurrenceId);
      await faults?.at({ point: "dispatcher-before-commit" });
      return toWake;
    });
    if (!result) {
      return false;
    }
    await faults?.at({ point: "dispatcher-after-commit" });
    await wake(result);
    return true;
  }

  async start() {
    this.started = true;
    await this.listen();
    this.loop.start();
  }

  async stop() {
    this.started = false;
    await this.loop.stop();
    this.dropListener();
  }

  private async listen() {
    if (this.listener || !this.started) {
      return;
    }
    const client = await this.deps.pool.connect();
    client.on("notification", this.onNotification);
    client.on("error", this.onListenerError);
    this.listener = client;
    try {
      await client.query(`listen ${EMISSIONS_CHANNEL}`);
    } catch (error) {
      this.dropListener();
      throw error;
    }
  }

  private readonly onNotification = () => {
    this.loop.kick();
  };

  private readonly onListenerError = (error: Error) => {
    this.deps.logger.warn({ err: error }, "The dispatcher lost its connection");
    this.dropListener();
  };

  /** Destroyed, not given back: the pool must not hand out a connection that listens. */
  private dropListener() {
    const client = this.listener;
    this.listener = undefined;
    if (client) {
      client.off("notification", this.onNotification);
      client.off("error", this.onListenerError);
      client.release(true);
    }
  }
}
