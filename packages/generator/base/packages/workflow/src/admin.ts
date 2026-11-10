import { and, asc, count, desc, eq, type SQL, sql } from "drizzle-orm";

import { type Json, readable } from "./codec";
import type { WorkflowDb } from "./context";
import { wfEvents, wfRuns, wfSteps, wfWorkflows, wfWorkflowVersions } from "./tables";

// What an operator reads of the runs, to follow them from outside: the admin API of an app, or
// any tool of the project. Reads only, on the indexes the engine has; values come out as plain
// JSON (`readable`), never in the encoding a replay needs.

export type RunStatus = (typeof wfRuns.$inferSelect)["status"];

/** The statuses of a run, in the order of its life. */
export const RUN_STATUSES = wfRuns.status.enumValues;

/** At most this many steps in a run: a loop of thousands of turns is read step by step. */
export const MAX_STEPS = 2000;

export interface RunFilter {
  workflow?: string | undefined;
  status?: RunStatus | undefined;
  /** The id of the last run of the previous page. */
  after?: string | undefined;
  limit: number;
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

/** The reads of the admin API, on the database of the app. */
export function createAdmin(db: WorkflowDb) {
  return {
    /** Every workflow the apps of the project synced, with its versions and its runs by status. */
    async workflows() {
      const [workflows, versions, counts] = await Promise.all([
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
        db
          .select({ workflowId: wfRuns.workflowId, status: wfRuns.status, runs: count() })
          .from(wfRuns)
          .groupBy(wfRuns.workflowId, wfRuns.status),
      ]);
      return workflows.map((workflow) => ({
        slug: workflow.slug,
        name: workflow.name,
        enabled: workflow.enabled,
        currentVersion: workflow.currentVersion,
        versions: versions
          .filter((version) => version.workflowId === workflow.id)
          .map(({ workflowId: _workflow, ...version }) => version),
        runs: Object.fromEntries(
          counts
            .filter((row) => row.workflowId === workflow.id)
            .map((row) => [row.status, row.runs]),
        ) as Partial<Record<RunStatus, number>>,
      }));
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
     * `step` reads one at a time.
     */
    async run(id: string) {
      const [row] = await db
        .select({ run: wfRuns, workflow: wfWorkflows.slug })
        .from(wfRuns)
        .innerJoin(wfWorkflows, eq(wfWorkflows.id, wfRuns.workflowId))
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
        })
        .from(wfSteps)
        .where(eq(wfSteps.runId, id))
        .orderBy(sql`${wfSteps.startedAt} asc nulls last`, asc(wfSteps.stepKey))
        .limit(MAX_STEPS + 1);
      return {
        ...runOf({ ...row.run, workflow: row.workflow }),
        input: readable(row.run.input),
        output: readable(row.run.output),
        error: readable(row.run.error),
        /** Running: the worker holds it until then, and another takes it over after. */
        leaseUntil: row.run.leaseUntil,
        steps: steps.slice(0, MAX_STEPS),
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
  };
}

export type Admin = ReturnType<typeof createAdmin>;
