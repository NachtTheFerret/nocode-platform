import { setTimeout as delay } from "node:timers/promises";

import { assertConnected, defineJob } from "@repo/queue";
import type { Redis } from "ioredis";
import { z } from "zod";

const VALKEY_TIMEOUT_MS = 3000;

/**
 * A wake-up carries a run id and, when the run was due, its `wake_at` as Postgres wrote it: the
 * rest is in Postgres.
 */
const wakeUpSchema = z.object({
  runId: z.uuid(),
  dueAt: z.iso.datetime({ precision: 6 }).optional(),
});

/**
 * `dueAt` is a `wake_at` the clock of Postgres had reached: the claim takes the run if it is still
 * there, even if that clock has gone back since. Without it, the clock alone decides.
 */
export type WakeUp = z.input<typeof wakeUpSchema>;

/**
 * The job of the wake-ups. Each app of a database has its queue, which its workers alone take
 * from: a run wakes where its code is.
 */
export function wakeJobOf(app?: string) {
  return defineJob(app === undefined ? "wf-wake" : `wf-wake-${app}`, wakeUpSchema);
}

export type WakeJob = ReturnType<typeof wakeJobOf>;

/**
 * A command sent as Valkey goes away would wait for its return, and hold up the loop that sent
 * it, then its shutdown. Giving up costs nothing: the run is still due in Postgres.
 */
async function answersInTime<T>(command: Promise<T>): Promise<T> {
  const giveUp = new AbortController();
  try {
    return await Promise.race([
      command,
      delay(VALKEY_TIMEOUT_MS, undefined, { signal: giveUp.signal }).then(() => {
        throw new Error("Valkey did not answer");
      }),
    ]);
  } finally {
    giveUp.abort();
  }
}

export function createWakeQueue(connection: Redis, job: WakeJob) {
  const wakeUps = job.createQueue(connection);
  return {
    queue: wakeUps.queue,
    wake: (wakeUp: WakeUp) => answersInTime(wakeUps.add(wakeUp)),
    /** How many wake-ups no worker has taken yet. Fails at once while Valkey is unreachable. */
    backlog: () => {
      assertConnected(connection);
      return answersInTime(wakeUps.queue.getWaitingCount());
    },
  };
}
