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
export const ADMIN_REVISION = 7;

/** What each revision adds to the one before, by name: revision 1, then 2, 3, 4, 5, 6 and 7. */
export const ADMIN_FEATURES = [
  "meta",
  "workflows.counts",
  "runs.detail",
  "engine",
  "meta.app",
  "app",
  "workflows.lastFailedAt",
  "engine.overdue.workflows",
  "runs.filters",
  "runs.facets",
  // Revision 4: the branch of the code that runs, in development (Local).
  "meta.branch",
  // Revision 5: the test mode, in development (`meta.test`, `/admin/v1/test`).
  "test",
  // Revision 6: the data, the tables of the code read and written (`/admin/v1/tables`).
  "tables",
  // Revision 7: the values a column takes, where its code lists them (an enum).
  "tables.values",
] as const;

/** At most this many emissions in a page of the test mode. */
export const MAX_EMISSIONS = 100;

/** What the runs are sorted by: when they started, or how long they lasted (or last, so far). */
export const RUN_SORTS = ["createdAt", "duration"] as const;
export type RunSort = (typeof RUN_SORTS)[number];

/**
 * The window of `recent` in the workflows: the runs started in it, and the runs that failed in it,
 * however long before they started (a sleep or a wait can last days).
 */
export const RECENT_HOURS = 24;

/**
 * Which runs `workflows` counts by status. `all` reads every run, which a big table makes slow;
 * `active` only those that are not finished, through the partial indexes of the engine.
 */
export const WORKFLOW_COUNTS = ["all", "active"] as const;
export type WorkflowCounts = (typeof WORKFLOW_COUNTS)[number];

/** A wake-up later than this is overdue: the catch-up runs every second. */
const OVERDUE_SECONDS = 5;

/** Which runs: each condition given narrows them; none, all of them. */
export interface RunConditions {
  /** One workflow or several, by slug. */
  workflow?: string | readonly string[] | undefined;
  status?: RunStatus | readonly RunStatus[] | undefined;
  version?: number | undefined;
  /** Started at this instant or after. */
  from?: Date | undefined;
  /** Started before this instant. */
  to?: Date | undefined;
  /** In milliseconds, from its start to its end, or to now while it is not finished. */
  minDuration?: number | undefined;
  maxDuration?: number | undefined;
  /** Words of its error (its name, its message), whatever their case. */
  error?: string | undefined;
  /** It has a step of this key. */
  step?: string | undefined;
  /** Words of its input, whatever their case. */
  input?: string | undefined;
}

export interface RunFilter extends RunConditions {
  sort?: RunSort | undefined;
  order?: "asc" | "desc" | undefined;
  /** The id of the last run of the previous page. */
  after?: string | undefined;
  limit: number;
}

/** A value searched as itself in an ILIKE: its %, _ and \\ are not patterns. */
const contains = (words: string) => `%${words.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

const listOf = <Item>(value: Item | readonly Item[] | undefined) =>
  value === undefined
    ? undefined
    : Array.isArray(value)
      ? (value as readonly Item[])
      : [value as Item];

/** How long a run lasted, or lasts so far, in milliseconds: what `duration` sorts and bounds. */
const durationOf = (runs: { createdAt: unknown; finishedAt: unknown }) =>
  sql<number>`(extract(epoch from coalesce(${runs.finishedAt}, now()) - ${runs.createdAt}) * 1000)`;

/** The conditions of a filter on wf.runs, but those of the dimension a facet counts by. */
function conditionsOf(filter: RunConditions, but?: "workflow" | "status" | "version") {
  const conditions: SQL[] = [];
  const workflows = listOf(filter.workflow);
  if (workflows !== undefined && but !== "workflow") {
    // On the runs' own column, not on the slug through the join: Postgres then knows the
    // workflows when it plans and reads their runs off (workflow_id, created_at). Through the
    // join it would walk the index of all runs, every one of them for a workflow that has few.
    conditions.push(
      sql`${wfRuns.workflowId} in (select ${wfWorkflows.id} from ${wfWorkflows} where ${inArray(wfWorkflows.slug, [...workflows])})`,
    );
  }
  const statuses = listOf(filter.status);
  if (statuses !== undefined && but !== "status") {
    conditions.push(inArray(wfRuns.status, [...statuses]));
  }
  if (filter.version !== undefined && but !== "version") {
    conditions.push(eq(wfRuns.version, filter.version));
  }
  if (filter.from !== undefined) {
    conditions.push(sql`${wfRuns.createdAt} >= ${filter.from.toISOString()}`);
  }
  if (filter.to !== undefined) {
    conditions.push(sql`${wfRuns.createdAt} < ${filter.to.toISOString()}`);
  }
  if (filter.minDuration !== undefined) {
    conditions.push(sql`${durationOf(wfRuns)} >= ${filter.minDuration}`);
  }
  if (filter.maxDuration !== undefined) {
    conditions.push(sql`${durationOf(wfRuns)} <= ${filter.maxDuration}`);
  }
  if (filter.error !== undefined) {
    conditions.push(sql`${wfRuns.error}::text ilike ${contains(filter.error)}`);
  }
  if (filter.input !== undefined) {
    conditions.push(sql`${wfRuns.input}::text ilike ${contains(filter.input)}`);
  }
  if (filter.step !== undefined) {
    conditions.push(
      sql`exists (select 1 from ${wfSteps} where ${wfSteps.runId} = ${wfRuns.id} and ${wfSteps.stepKey} = ${filter.step})`,
    );
  }
  return conditions;
}

/**
 * What a row of the journal stands for. Compensations and emissions are written as steps (their
 * keys say so: `undo:<key>`, `<key>.emit:<event>#<n>`): an operator, and a statistic, must not
 * read them as steps of the workflow itself.
 */
export const STEP_ROLES = ["step", "sleep", "wait", "emit", "undo"] as const;
export type StepRole = (typeof STEP_ROLES)[number];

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

/** An instant of `db.execute`, which gives a timestamptz as the text Postgres writes. */
function toDate(value: Date | string | null | undefined) {
  return value === null || value === undefined ? null : new Date(value);
}

async function clockOf(db: WorkflowDb) {
  const { rows } = await db.execute<{ now: string }>(sql`select now() as now`);
  return toDate(rows[0]?.now);
}

/** Which app of the project serves the admin API: its id in the definition. */
export interface AdminApp {
  id: string;
}

/**
 * The reads of the admin API, on the database of the app. Every app of a project reads the whole
 * database; `app` says which one answers, so that a client that reached another app than the one
 * it meant sees it.
 */
export function createAdmin(
  db: WorkflowDb,
  {
    app,
    branch = null,
    test = false,
  }: {
    app: AdminApp;
    branch?: string | null;
    /** Whether the test mode is open: in development by default. */
    test?: boolean;
  },
) {
  // When this process started: a console of the test mode sends its breakpoints again after it.
  const startedAt = new Date();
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
        app: { id: app.id },
        // The branch of the code that runs, read once at its start: none in production.
        branch,
        test,
        startedAt,
      };
    },

    /**
     * The emissions of the project, in the order they were recorded, for the test mode: those
     * after `after` (a `seq`), or the last ones. Each with what emitted it, a run or none (an
     * emission from outside the engine: a route of the app, or the test mode).
     */
    async emissions({ after, limit = MAX_EMISSIONS }: { after?: number; limit?: number } = {}) {
      const rows = await db
        .select({
          id: wfEventOccurrences.id,
          seq: wfEventOccurrences.seq,
          event: wfEvents.name,
          payload: wfEventOccurrences.payload,
          sourceRunId: wfEventOccurrences.sourceRunId,
          sourceStepKey: wfEventOccurrences.sourceStepKey,
          createdAt: wfEventOccurrences.createdAt,
          dispatchedAt: wfEventOccurrences.dispatchedAt,
        })
        .from(wfEventOccurrences)
        .innerJoin(wfEvents, eq(wfEvents.id, wfEventOccurrences.eventId))
        .where(after === undefined ? undefined : sql`${wfEventOccurrences.seq} > ${after}`)
        .orderBy(after === undefined ? desc(wfEventOccurrences.seq) : asc(wfEventOccurrences.seq))
        .limit(limit);
      const ordered = after === undefined ? rows.toReversed() : rows;
      return {
        emissions: ordered.map((row) => ({
          ...row,
          seq: Number(row.seq),
          payload: readable(row.payload),
        })),
        last: ordered.at(-1)?.seq ?? after ?? null,
      };
    },

    /**
     * Every workflow the apps of the project synced, with its versions, its runs by status (all of
     * them, or the active ones), what happened in the last `RECENT_HOURS` hours, and when a run of
     * it last failed.
     */
    async workflows({ counts = "all" }: { counts?: WorkflowCounts } = {}) {
      // Three statements, so that the pool of the admin API serves them at once.
      const [workflows, versions, statusCounts] = await Promise.all([
        // Per workflow, each count a range of an index, never the whole table: the runs started in
        // the window on (workflow_id, created_at), and those that failed in it, whenever they
        // started, on (workflow_id, finished_at) of the failed runs, whose last entry also says
        // when one last failed.
        db.execute<{
          id: string;
          slug: string;
          name: string;
          enabled: boolean;
          current_version: number;
          since: string;
          runs: number;
          failed: number;
          last: string | null;
          last_failed: string | null;
        }>(sql`
          with recent as (select now() - make_interval(hours => ${RECENT_HOURS}::int) as since)
          select w.id, w.slug, w.name, w.enabled, w.current_version, recent.since,
            r.runs, f.failed, l.last, lf.last_failed
          from wf.workflows w
          cross join recent
          cross join lateral (
            select count(*)::int as runs
            from wf.runs
            where workflow_id = w.id and created_at >= recent.since
          ) r
          cross join lateral (
            select count(*)::int as failed
            from wf.runs
            where workflow_id = w.id and status = 'failed' and finished_at >= recent.since
          ) f
          cross join lateral (select max(created_at) as last from wf.runs where workflow_id = w.id) l
          cross join lateral (
            select max(finished_at) as last_failed
            from wf.runs
            where workflow_id = w.id and status = 'failed'
          ) lf
          order by w.slug
        `),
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
          ? db
              .select({ workflowId: wfRuns.workflowId, status: wfRuns.status, runs: count() })
              .from(wfRuns)
              .groupBy(wfRuns.workflowId, wfRuns.status)
          : // Two branches, each on its partial index of wf.runs: the due runs, the running ones.
            db
              .execute<{ workflowId: string; status: RunStatus; runs: number }>(sql`
                select workflow_id as "workflowId", status, count(*)::int as runs
                from wf.runs where status in ('pending', 'sleeping', 'waiting')
                group by workflow_id, status
                union all
                select workflow_id, status, count(*)::int
                from wf.runs where status = 'running'
                group by workflow_id, status
              `)
              .then(({ rows }) => rows),
      ]);
      const versionsOf = Map.groupBy(versions, (version) => version.workflowId);
      const countsOf = Map.groupBy(statusCounts, (row) => row.workflowId);
      return workflows.rows.map((workflow) => ({
        slug: workflow.slug,
        name: workflow.name,
        enabled: workflow.enabled,
        currentVersion: workflow.current_version,
        versions: (versionsOf.get(workflow.id) ?? []).map(
          ({ workflowId: _workflow, ...version }) => version,
        ),
        runs: Object.fromEntries(
          (countsOf.get(workflow.id) ?? []).map((row) => [row.status, row.runs]),
        ) as Partial<Record<RunStatus, number>>,
        /** Which runs `runs` counts. */
        counts,
        recent: {
          hours: RECENT_HOURS,
          since: toDate(workflow.since),
          runs: workflow.runs,
          failed: workflow.failed,
        },
        lastRunAt: toDate(workflow.last),
        /** When a run of it last failed, however long ago. */
        lastFailedAt: toDate(workflow.last_failed),
      }));
    },

    /**
     * The runs a filter keeps, the most recent first (or the longest, or the other way round), a
     * page at a time. By duration, a run not finished counts up to now: it lasts longer at each
     * read, and can move from one page to another while a client reads them.
     */
    async runs({ sort = "createdAt", order = "desc", after, limit, ...filter }: RunFilter) {
      const conditions = conditionsOf(filter);
      // What the runs are sorted by: `by` on the rows of the page, `of` on the run `after` alone.
      const { by, of } =
        sort === "duration"
          ? {
              by: durationOf(wfRuns),
              of: durationOf({ createdAt: sql`created_at`, finishedAt: sql`finished_at` }),
            }
          : { by: sql`${wfRuns.createdAt}`, of: sql`created_at` };
      const { direction, comparison } =
        order === "desc"
          ? { direction: desc, comparison: sql`<` }
          : { direction: asc, comparison: sql`>` };
      if (after !== undefined) {
        // Ids are not ordered by time across workers: the page goes on from where the last run
        // was, by what it is sorted by, then by id.
        conditions.push(
          sql`(${by}, ${wfRuns.id}) ${comparison} (select ${of}, id from wf.runs where id = ${after})`,
        );
      }
      const rows = await db
        .select({ run: wfRuns, workflow: wfWorkflows.slug })
        .from(wfRuns)
        .innerJoin(wfWorkflows, eq(wfWorkflows.id, wfRuns.workflowId))
        .where(and(...conditions))
        .orderBy(direction(by), direction(wfRuns.id))
        .limit(limit + 1);
      const page = rows.slice(0, limit).map((row) => runOf({ ...row.run, workflow: row.workflow }));
      return { runs: page, next: rows.length > limit ? (page.at(-1)?.id ?? null) : null };
    },

    /**
     * How many runs a filter keeps, by status, by workflow and by version: each count with the
     * conditions on the other dimensions only, so that a facet says what choosing it would give.
     */
    async facets(filter: RunConditions) {
      const [statuses, workflows, versions] = await Promise.all([
        db
          .select({ value: wfRuns.status, runs: count() })
          .from(wfRuns)
          .where(and(...conditionsOf(filter, "status")))
          .groupBy(wfRuns.status),
        db
          .select({ value: wfWorkflows.slug, runs: count() })
          .from(wfRuns)
          .innerJoin(wfWorkflows, eq(wfWorkflows.id, wfRuns.workflowId))
          .where(and(...conditionsOf(filter, "workflow")))
          .groupBy(wfWorkflows.slug),
        db
          .select({ value: wfRuns.version, runs: count() })
          .from(wfRuns)
          .where(and(...conditionsOf(filter, "version")))
          .groupBy(wfRuns.version),
      ]);
      const counts = (rows: { value: string | number; runs: number }[]) =>
        Object.fromEntries(rows.map((row) => [String(row.value), row.runs]));
      return {
        status: counts(statuses) as Partial<Record<RunStatus, number>>,
        workflow: counts(workflows),
        version: counts(versions),
      };
    },

    /**
     * A run and its timeline: its steps in the order they started, without what they hold, which
     * `step` reads one at a time; but with the name and message of a step that failed.
     */
    async run(id: string) {
      // The steps need only the id: both are read at once, the steps dropped if there is no run.
      const [[row], steps] = await Promise.all([
        db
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
          .where(eq(wfRuns.id, id)),
        db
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
          .limit(MAX_STEPS + 1),
      ]);
      if (!row) {
        return undefined;
      }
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
     * not handled, the runs due for longer than the catch-up allows and of which workflows, the
     * leases, the workers that hold runs, the open waits. One statement: one connection of the
     * pool, and every count read in one snapshot, at the instant of the clock it gives.
     */
    async engine() {
      // A lease is "<worker>:<claim>", one claim per run: the worker is what comes before.
      const { rows } = await db.execute<{
        now: string;
        pending: number;
        outbox_oldest: string | null;
        overdue: number;
        overdue_oldest: string | null;
        overdue_workflows: { slug: string; runs: number; oldest: string }[] | null;
        running: number;
        expired: number;
        workers: { worker: string; running: number }[] | null;
        open_waits: number;
      }>(sql`
        select now() as now, o.pending, o.oldest as outbox_oldest, d.runs as overdue,
          d.oldest as overdue_oldest, d.workflows as overdue_workflows, l.running, l.expired,
          w.workers,
          (select count(*)::int from wf.steps where kind = 'wait' and status = 'pending') as open_waits
        from
          (
            select count(*)::int as pending, min(created_at) as oldest
            from wf.event_occurrences where dispatched_at is null
          ) o,
          (
            -- The overdue runs by workflow, every one of them: a client splits the count between
            -- the apps, and the parts must add up. The total and the oldest are those of the
            -- parts, read in the same scan. As many rows as workflows at most.
            select json_agg(json_build_object('slug', ow.slug, 'runs', g.runs, 'oldest', g.oldest)
                order by g.oldest, ow.slug) as workflows,
              coalesce(sum(g.runs), 0)::int as runs, min(g.oldest) as oldest
            from (
              select workflow_id, count(*)::int as runs, min(wake_at) as oldest
              from wf.runs
              where status in ('pending', 'sleeping', 'waiting')
                and wake_at < now() - make_interval(secs => ${OVERDUE_SECONDS}::double precision)
              group by workflow_id
            ) g
            join wf.workflows ow on ow.id = g.workflow_id
          ) d,
          (
            select count(*)::int as running,
              count(*) filter (where lease_until <= now())::int as expired
            from wf.runs where status = 'running'
          ) l,
          (
            select json_agg(json_build_object('worker', worker, 'running', running)
              order by running desc, worker) as workers
            from (
              select regexp_replace(lease_owner, ':[^:]*$', '') as worker, count(*)::int as running
              from wf.runs where status = 'running' and lease_owner is not null
              group by 1 order by running desc, worker limit 50
            ) g
          ) w
      `);
      const [row] = rows;
      return {
        now: toDate(row?.now),
        outbox: { pending: row?.pending ?? 0, oldest: toDate(row?.outbox_oldest) },
        overdue: {
          seconds: OVERDUE_SECONDS,
          runs: row?.overdue ?? 0,
          oldest: toDate(row?.overdue_oldest),
          /** The same runs by workflow, the one overdue the longest first. */
          workflows: (row?.overdue_workflows ?? []).map((workflow) => ({
            slug: workflow.slug,
            runs: workflow.runs,
            oldest: toDate(workflow.oldest),
          })),
        },
        leases: { running: row?.running ?? 0, expired: row?.expired ?? 0 },
        workers: row?.workers ?? [],
        openWaits: row?.open_waits ?? 0,
      };
    },
  };
}

export type Admin = ReturnType<typeof createAdmin>;
