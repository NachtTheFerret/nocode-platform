import type { Pool, PoolClient } from "pg";

import { BackgroundLoop } from "./background-loop";
import type { EngineLogger } from "./engine";
import type { Faults } from "./faults";
import { EMISSIONS_CHANNEL, type Store } from "./store";

export interface DispatcherDeps {
  store: Store;
  pool: Pool;
  faults: Faults | undefined;
  logger: EngineLogger;
  workerId: string;
  sweepIntervalMs: number;
  /** Sends the wake-ups, which is safe to fail: the catch-up task would send them again. */
  wake: (runIds: string[]) => Promise<void>;
}

/** Empties the outbox: woken by NOTIFY, and by a sweep, as a notification can be lost. */
export class Dispatcher {
  private readonly deps: DispatcherDeps;
  private readonly loop: BackgroundLoop;
  private listener: PoolClient | undefined;
  private listening = false;

  constructor(deps: DispatcherDeps) {
    this.deps = deps;
    this.loop = new BackgroundLoop(
      deps.sweepIntervalMs,
      async () => {
        // The connection may have been lost since the last pass.
        await this.listen();
        await this.dispatchOnce();
      },
      (error) => deps.logger.warn({ err: error }, "A pass of the dispatcher failed"),
    );
  }

  async dispatchOnce(): Promise<number> {
    let count = 0;
    while (await this.dispatchNext()) {
      count += 1;
    }
    return count;
  }

  /** One emission, in one transaction: its runs, its waits and `dispatched_at` go together. */
  private async dispatchNext(): Promise<boolean> {
    const { store, faults, workerId, wake } = this.deps;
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
      await faults?.at({ point: "dispatcher-before-commit", workerId });
      return toWake;
    });
    if (!result) {
      return false;
    }
    await faults?.at({ point: "dispatcher-after-commit", workerId });
    await wake(result);
    return true;
  }

  async start() {
    this.listening = true;
    await this.listen();
    this.loop.start();
  }

  async stop() {
    this.listening = false;
    await this.loop.stop();
    this.dropListener();
  }

  private async listen() {
    if (this.listener || !this.listening) {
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
