import { asc, eq, type SQL, sql } from "drizzle-orm";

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

/**
 * Whether a description keeps the code of a version of a workflow: `workflows[].versions[]`, as
 * `GET /admin/v1/app` writes it. Containment of jsonb matches the elements of an array in any
 * order, whatever else they hold.
 */
export const keepsVersion = (description: SQL, slug: SQL, version: SQL) =>
  sql`${description} @> jsonb_build_object('workflows', jsonb_build_array(jsonb_build_object('slug', ${slug}::text, 'versions', jsonb_build_array(jsonb_build_object('version', ${version}::int)))))`;

/** Whether a process of `wf.instances` was seen recently enough to be running. */
export const alive = (seenAt: SQL) =>
  sql`${seenAt} > ${CLOCK} - make_interval(secs => ${INSTANCE_RUNNING_MS / 1000})`;

/** A process of an app, as it writes itself in `wf.instances`. */
export interface InstanceRecord {
  id: string;
  app: string;
  commit: string | null;
  /** What its code does seen from outside: what `GET /admin/v1/app` says. */
  description: unknown;
}

/**
 * Writes that the process is alive, at the clock of Postgres, with what it runs; makes due again
 * the blocked runs of the versions its code keeps, for the catch-up of their app; deletes the rows
 * of processes not seen for a day, which stopped without a word. The row comes first: a worker
 * that blocks a run afterwards sees it, one that blocked it before is undone here.
 *
 * Then it sets the state of every version, as the processes alive keep it: the current one
 * `active`; an older one `draining` while a process alive keeps its code, for its runs under way,
 * `retired` once none does. A version whose code comes back is `draining` again. Only what
 * changes is written: every process does it, every 10 s.
 */
export async function beatInstance(db: WorkflowDb, instance: InstanceRecord) {
  await db
    .insert(wfInstances)
    .values({ ...instance, startedAt: CLOCK, seenAt: CLOCK })
    .onConflictDoUpdate({
      target: wfInstances.id,
      set: { commit: instance.commit, description: instance.description, seenAt: CLOCK },
    });
  await db.execute(sql`
    update wf.runs r set status = 'pending', wake_at = ${CLOCK}
    from wf.workflows w
    where w.id = r.workflow_id and r.status = 'blocked'
      and ${keepsVersion(sql`${JSON.stringify(instance.description ?? null)}::jsonb`, sql`w.slug`, sql`r.version`)}
  `);
  await db.execute(sql`
    update wf.workflow_versions v set status = s.status
    from (
      select v2.workflow_id, v2.version,
        case
          when v2.version = w.current_version then 'active'
          when exists (
            select 1 from wf.instances i
            where ${alive(sql`i.seen_at`)} and ${keepsVersion(sql`i.description`, sql`w.slug`, sql`v2.version`)}
          ) then 'draining'
          else 'retired'
        end as status
      from wf.workflow_versions v2
      join wf.workflows w on w.id = v2.workflow_id
    ) s
    where v.workflow_id = s.workflow_id and v.version = s.version and v.status <> s.status
  `);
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
