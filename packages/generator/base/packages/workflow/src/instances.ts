import { asc, eq, sql } from "drizzle-orm";

import { BackgroundLoop } from "./background-loop";
import type { WorkflowDb } from "./context";
import type { EngineLogger } from "./engine";
import { wfInstances } from "./tables";

/** How often a process says it is alive. */
export const INSTANCE_BEAT_MS = 10_000;
/** An app is running while one of its processes was seen within this: three signs of life. */
export const INSTANCE_RUNNING_MS = 30_000;
/** A row not seen for this long is deleted, by any process. */
export const INSTANCE_FORGOTTEN_MS = 24 * 3600 * 1000;

const CLOCK = sql`clock_timestamp()`;

/** A process of an app, as it writes itself in `wf.instances`. */
export interface InstanceRecord {
  id: string;
  app: string;
  commit: string | null;
  /** What its code does seen from outside: what `GET /admin/v1/app` says. */
  description: unknown;
}

/**
 * Writes that the process is alive, at the clock of Postgres, with what it runs; deletes the rows
 * of processes not seen for a day, which stopped without a word.
 */
export async function beatInstance(db: WorkflowDb, instance: InstanceRecord) {
  await db
    .insert(wfInstances)
    .values({ ...instance, startedAt: CLOCK, seenAt: CLOCK })
    .onConflictDoUpdate({
      target: wfInstances.id,
      set: { commit: instance.commit, description: instance.description, seenAt: CLOCK },
    });
  await db
    .delete(wfInstances)
    .where(
      sql`${wfInstances.seenAt} < ${CLOCK} - make_interval(secs => ${INSTANCE_FORGOTTEN_MS / 1000})`,
    );
}

/** The process stops: its row goes, and its app is no longer running if it was the last. */
export async function forgetInstance(db: WorkflowDb, id: string) {
  await db.delete(wfInstances).where(eq(wfInstances.id, id));
}

/** The processes written, each app's together, the oldest first; whether each still runs. */
export async function readInstances(db: WorkflowDb) {
  return db
    .select({
      id: wfInstances.id,
      app: wfInstances.app,
      commit: wfInstances.commit,
      description: wfInstances.description,
      startedAt: wfInstances.startedAt,
      seenAt: wfInstances.seenAt,
      running: sql<boolean>`${wfInstances.seenAt} > ${CLOCK} - make_interval(secs => ${INSTANCE_RUNNING_MS / 1000})`,
    })
    .from(wfInstances)
    .orderBy(asc(wfInstances.app), asc(wfInstances.startedAt), asc(wfInstances.id));
}

/**
 * The sign of life of a process, every 10 s from `start`: a failure is logged once, when it
 * begins, and the next beat tries again. `stop` waits for a beat under way, then deletes the row.
 */
export function createInstanceBeat({
  db,
  instance,
  logger,
  everyMs = INSTANCE_BEAT_MS,
}: {
  db: WorkflowDb;
  instance: InstanceRecord;
  logger: EngineLogger;
  everyMs?: number;
}) {
  const loop = new BackgroundLoop(
    everyMs,
    () => beatInstance(db, instance),
    (error) => logger.warn({ err: error }, "The process cannot write that it is alive"),
    () => logger.warn({}, "The process writes again that it is alive"),
  );
  let started = false;
  return {
    start() {
      started = true;
      loop.start();
    },
    async stop() {
      await loop.stop();
      if (started) {
        started = false;
        await forgetInstance(db, instance.id).catch((error: unknown) =>
          logger.warn({ err: error }, "The process could not delete its row of wf.instances"),
        );
      }
    },
  };
}
