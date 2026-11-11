import { and, asc, count, desc, eq, inArray, type SQL, sql } from "drizzle-orm";

import { type Json, readable } from "./codec";
import type { WorkflowDb } from "./context";
import {
  wfEventOccurrences,
  wfEvents,
  wfRuns,
  wfSteps,
  wfWorkflows,
  wfWorkflowVersions,
} from "./tables";

// What an operator reads of the runs, to follow them from outside: the admin API of an app, or
// any tool of the project. Reads only, on the indexes the engine has; values come out as plain
// JSON (`readable`), never in the encoding a replay needs.

export type RunStatus = (typeof wfRuns.$inferSelect)["status"];

/** The statuses of a run, in the order of its life. */
export const RUN_STATUSES = wfRuns.status.enumValues;

/** At most this many steps in a run: a loop of thousands of turns is read step by step. */
export const MAX_STEPS = 2000;

/** At most this many runs in a page. */
export const MAX_RUNS = 100;

/**
 * The revision of version 1 this engine serves. A revision only adds: a client reads `features`
 * before it asks for what an older project would not know, and would answer as if unasked.
 */
export const ADMIN_REVISION = 1;

/** What revision 1 adds to revision 0, by name. */
export const ADMIN_FEATURES = ["meta", "workflows.counts", "runs.detail", "engine"] as const;

/**
 * The window of `recent` in the workflows: the runs started in it, and the runs that failed in it,
 * however long before they started (a sleep or a wait can last days).
 */
export const RECENT_HOURS = 24;

/**
 * Which runs `workflows` counts by status. `all` reads every run, which a big table makes slow;
 * `active` only those that are not finished, through the partial indexes of the engine.
 */
export type WorkflowCounts = "all" | "active";

/** The statuses of the runs that are not finished, as the partial indexes of wf.runs split them. */
const DUE_STATUSES = ["pending", "sleeping", "waiting"] as const;

/** A wake-up later than this is overdue: the catch-up runs every second. */
const OVERDUE_SECONDS = 5;

export interface RunFilter {
  workflow?: string | undefined;
  status?: RunStatus | undefined;
  /** The id of the last run of the previous page. */
  after?: string | undefined;
  limit: number;
}

/**
 * What a row of the journal stands for. Compensations and emissions are written as steps (their
 * keys say so: `undo:<key>`, `<key>.emit:<event>#<n>`): an operator, and a statistic, must not
 * read them as steps of the workflow itself.
 */
export type StepRole = "step" | "sleep" | "wait" | "emit" | "undo";

export function stepRole(key: string, kind: string): StepRole {
  if (key.startsWith("undo:")) {
    return "undo";
  }
  if (kind === "sleep" || kind === "wait") {
    return kind;
  }
  return /(?:^|\.)emit:.+#\d+$/.test(key) ? "emit" : "step";
}

function runOf(row: typeof wfRuns.$inferSelect & { workflow: string }) {
  return {
    id: row.id,
    workflow: row.workflow,
    version: row.version,
    status: row.status,
    createdAt: row.createdAt,
    finishedAt: row.finishedAt,
    /** When it is due next: a sleep, the end of a wait, or a retry. */
    wakeAt: row.wakeAt,
  };
}

/** The clock of Postgres, which decides every delay: a reader compares with it, not with its own. */
const now = () => sql<Date>`now()`.mapWith(wfRuns.createdAt);

async function clockOf(db: WorkflowDb) {
  const { rows } = await db.execute<{ now: Date | string }>(sql`select now() as now`);
  return rows[0] ? new Date(rows[0].now) : null;
}

/** The reads of the admin API, on the database of the app. */
export function createAdmin(db: WorkflowDb) {
  return {
    /** What this admin API serves, for a client that reads projects of several revisions. */
    async meta() {
      const clock = await clockOf(db);
      return {
        api: "admin" as const,
        version: 1 as const,
        revision: ADMIN_REVISION,
        features: [...ADMIN_FEATURES],
        limits: { runs: MAX_RUNS, steps: MAX_STEPS },
        now: clock,
      };
    },

    /**
     * Every workflow the apps of the project synced, with its versions, its runs by status (all of
     * them, or the active ones), and what happened in the last `RECENT_HOURS` hours.
     */
    async workflows({ counts = "all" }: { counts?: WorkflowCounts } = {}) {
      const byStatus = {
        workflowId: wfRuns.workflowId,
        status: wfRuns.status,
        runs: count(),
      };
      const [workflows, versions, statusCounts, recent] = await Promise.all([
        db.select().from(wfWorkflows).orderBy(asc(wfWorkflows.slug)),
        db
          .select({
            workflowId: wfWorkflowVersions.workflowId,
            version: wfWorkflowVersions.version,
            status: wfWorkflowVersions.status,
            trigger: wfWorkflowVersions.triggerType,
            createdAt: wfWorkflowVersions.createdAt,
          })
          .from(wfWorkflowVersions)
          .orderBy(asc(wfWorkflowVersions.version)),
        counts === "all"
          ? db.select(byStatus).from(wfRuns).groupBy(wfRuns.workflowId, wfRuns.status)
          : // Two reads, so that each one can go through its partial index.
            Promise.all([
              db
                .select(byStatus)
                .from(wfRuns)
                .where(inArray(wfRuns.status, [...DUE_STATUSES]))
                .groupBy(wfRuns.workflowId, wfRuns.status),
              db
                .select(byStatus)
                .from(wfRuns)
                .where(eq(wfRuns.status, "running"))
                .groupBy(wfRuns.workflowId, wfRuns.status),
            ]).then(([due, running]) => [...due, ...running]),
        // Per workflow, each count a range of an index, never the whole table: the runs started in
        // the window on (workflow_id, created_at), and those that failed in it, whenever they
        // started, on (workflow_id, finished_at) of the failed runs.
        db.execute<{
          workflow_id: string;
          since: Date | string;
          runs: number;
          failed: number;
          last: Date | string | null;
        }>(sql`
          select w.id as workflow_id, now() - make_interval(hours => ${RECENT_HOURS}::int) as since,
            r.runs, f.failed, l.last
          from wf.workflows w
          cross join lateral (
            select count(*)::int as runs
            from wf.runs
            where workflow_id = w.id
              and created_at >= now() - make_interval(hours => ${RECENT_HOURS}::int)
          ) r
          cross join lateral (
            select count(*)::int as failed
            from wf.runs
            where workflow_id = w.id
              and status = 'failed'
              and finished_at >= now() - make_interval(hours => ${RECENT_HOURS}::int)
          ) f
          cross join lateral (select max(created_at) as last from wf.runs where workflow_id = w.id) l
        `),
      ]);
      return workflows.map((workflow) => {
        const lately = recent.rows.find((row) => row.workflow_id === workflow.id);
        return {
          slug: workflow.slug,
          name: workflow.name,
          enabled: workflow.enabled,
          currentVersion: workflow.currentVersion,
          versions: versions
            .filter((version) => version.workflowId === workflow.id)
            .map(({ workflowId: _workflow, ...version }) => version),
          runs: Object.fromEntries(
            statusCounts
              .filter((row) => row.workflowId === workflow.id)
              .map((row) => [row.status, row.runs]),
          ) as Partial<Record<RunStatus, number>>,
          /** Which runs `runs` counts. */
          counts,
          recent: {
            hours: RECENT_HOURS,
            since: lately ? new Date(lately.since) : null,
            runs: lately?.runs ?? 0,
            failed: lately?.failed ?? 0,
          },
          lastRunAt: lately?.last ? new Date(lately.last) : null,
        };
      });
    },

    /** The runs, the most recent first, a page at a time. */
    async runs({ workflow, status, after, limit }: RunFilter) {
      const conditions: SQL[] = [];
      if (workflow !== undefined) {
        conditions.push(eq(wfWorkflows.slug, workflow));
      }
      if (status !== undefined) {
        conditions.push(eq(wfRuns.status, status));
      }
      if (after !== undefined) {
        // Ids are not ordered by time across workers: the page goes on from where the last run was.
        conditions.push(
          sql`(${wfRuns.createdAt}, ${wfRuns.id}) < (select created_at, id from wf.runs where id = ${after})`,
        );
      }
      const rows = await db
        .select({ run: wfRuns, workflow: wfWorkflows.slug })
        .from(wfRuns)
        .innerJoin(wfWorkflows, eq(wfWorkflows.id, wfRuns.workflowId))
        .where(and(...conditions))
        .orderBy(desc(wfRuns.createdAt), desc(wfRuns.id))
        .limit(limit + 1);
      const page = rows.slice(0, limit).map((row) => runOf({ ...row.run, workflow: row.workflow }));
      return { runs: page, next: rows.length > limit ? (page.at(-1)?.id ?? null) : null };
    },

    /**
     * A run and its timeline: its steps in the order they started, without what they hold, which
     * `step` reads one at a time; but with the name and message of a step that failed.
     */
    async run(id: string) {
      const [row] = await db
        .select({
          run: wfRuns,
          workflow: wfWorkflows.slug,
          triggerEvent: wfEvents.name,
          triggerAt: wfEventOccurrences.createdAt,
          now: now(),
        })
        .from(wfRuns)
        .innerJoin(wfWorkflows, eq(wfWorkflows.id, wfRuns.workflowId))
        .leftJoin(wfEventOccurrences, eq(wfEventOccurrences.id, wfRuns.triggerOccurrenceId))
        .leftJoin(wfEvents, eq(wfEvents.id, wfEventOccurrences.eventId))
        .where(eq(wfRuns.id, id));
      if (!row) {
        return undefined;
      }
      const steps = await db
        .select({
          key: wfSteps.stepKey,
          kind: wfSteps.kind,
          status: wfSteps.status,
          attempts: wfSteps.attempts,
          wakeAt: wfSteps.wakeAt,
          startedAt: wfSteps.startedAt,
          finishedAt: wfSteps.finishedAt,
          errorName: sql<string | null>`${wfSteps.error}->>'name'`,
          errorMessage: sql<string | null>`left(${wfSteps.error}->>'message', 300)`,
        })
        .from(wfSteps)
        .where(eq(wfSteps.runId, id))
        .orderBy(sql`${wfSteps.startedAt} asc nulls last`, asc(wfSteps.stepKey))
        .limit(MAX_STEPS + 1);
      const { run } = row;
      return {
        ...runOf({ ...run, workflow: row.workflow }),
        input: readable(run.input),
        output: readable(run.output),
        error: readable(run.error),
        /** Running: the worker holds it until then, and another takes it over after. */
        leaseUntil: run.leaseUntil,
        /** The worker that holds it, while it runs. */
        leaseOwner: run.leaseOwner,
        idempotencyKey: run.idempotencyKey,
        /** The emission that started it, if an event did. */
        trigger:
          run.triggerOccurrenceId === null
            ? null
            : { occurrenceId: run.triggerOccurrenceId, event: row.triggerEvent, at: row.triggerAt },
        now: row.now,
        steps: steps.slice(0, MAX_STEPS).map(({ errorName, errorMessage, ...step }) => ({
          ...step,
          role: stepRole(step.key, step.kind),
          error:
            errorName === null && errorMessage === null
              ? null
              : { name: errorName, message: errorMessage },
        })),
        truncated: steps.length > MAX_STEPS,
      };
    },

    /** One step of a run, with what it worked on, what it gave and how it failed. */
    async step(runId: string, key: string) {
      const [row] = await db
        .select({ step: wfSteps, event: wfEvents.name })
        .from(wfSteps)
        .leftJoin(wfEvents, eq(wfEvents.id, wfSteps.eventId))
        .where(and(eq(wfSteps.runId, runId), eq(wfSteps.stepKey, key)));
      if (!row) {
        return undefined;
      }
      const { step } = row;
      return {
        key: step.stepKey,
        kind: step.kind,
        role: stepRole(step.stepKey, step.kind),
        status: step.status,
        attempts: step.attempts,
        input: readable(step.input),
        output: readable(step.output),
        error: readable(step.error),
        wakeAt: step.wakeAt,
        startedAt: step.startedAt,
        finishedAt: step.finishedAt,
        /** A wait: the event it expects, what its payload must hold, the emission that came. */
        event: row.event,
        match: step.match as Json | null,
        matchedOccurrenceId: step.matchedOccurrenceId,
      };
    },

    /**
     * How the engine is doing, each count on a partial index: the emissions the dispatcher has
     * not handled, the runs due for longer than the catch-up allows, the leases, the workers that
     * hold runs, the open waits.
     */
    async engine() {
      const [outbox, overdue, leases, workers, waits, clock] = await Promise.all([
        db.execute<{ pending: number; oldest: Date | null }>(sql`
          select count(*)::int as pending, min(created_at) as oldest
          from wf.event_occurrences where dispatched_at is null
        `),
        db.execute<{ runs: number; oldest: Date | null }>(sql`
          select count(*)::int as runs, min(wake_at) as oldest
          from wf.runs
          where status in ('pending', 'sleeping', 'waiting')
            and wake_at < now() - make_interval(secs => ${OVERDUE_SECONDS}::double precision)
        `),
        db.execute<{ running: number; expired: number }>(sql`
          select count(*)::int as running,
            count(*) filter (where lease_until <= now())::int as expired
          from wf.runs where status = 'running'
        `),
        // A lease is `<worker>:<claim>`, one claim per run: the worker is what comes before.
        db.execute<{ worker: string; running: number }>(sql`
          select regexp_replace(lease_owner, ':[^:]*$', '') as worker, count(*)::int as running
          from wf.runs where status = 'running' and lease_owner is not null
          group by 1 order by running desc, worker limit 50
        `),
        db.execute<{ open: number }>(sql`
          select count(*)::int as open from wf.steps where kind = 'wait' and status = 'pending'
        `),
        clockOf(db),
      ]);
      const date = (value: Date | string | null | undefined) =>
        value === null || value === undefined ? null : new Date(value);
      return {
        now: clock,
        outbox: { pending: outbox.rows[0]?.pending ?? 0, oldest: date(outbox.rows[0]?.oldest) },
        overdue: {
          seconds: OVERDUE_SECONDS,
          runs: overdue.rows[0]?.runs ?? 0,
          oldest: date(overdue.rows[0]?.oldest),
        },
        leases: { running: leases.rows[0]?.running ?? 0, expired: leases.rows[0]?.expired ?? 0 },
        workers: workers.rows.map((row) => ({ worker: row.worker, running: row.running })),
        openWaits: waits.rows[0]?.open ?? 0,
      };
    },
  };
}

export type Admin = ReturnType<typeof createAdmin>;
