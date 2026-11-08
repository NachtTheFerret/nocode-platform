import { createHash } from "node:crypto";

import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { z } from "zod";

import type { Json } from "./codec";
import type { WorkflowDb } from "./context";
import type { EventDefinition, WorkflowDefinition } from "./registry";
import {
  wfEventOccurrences,
  wfEvents,
  wfRuns,
  wfSteps,
  wfWorkflows,
  wfWorkflowVersions,
} from "./tables";

export type RunRow = typeof wfRuns.$inferSelect;
export type StepRow = typeof wfSteps.$inferSelect;

/** The channel the dispatcher listens on. */
export const EMISSIONS_CHANNEL = "wf_emissions";

/**
 * The clock of every decision. Not `now()`: that is the start of the transaction, and a step in
 * the transaction of its checkpoint may have been running for longer than its lease.
 */
const CLOCK = sql`clock_timestamp()`;

function inMilliseconds(milliseconds: number): SQL {
  return sql`clock_timestamp() + ${milliseconds}::double precision * interval '1 millisecond'`;
}

/** The checkpoint found that its worker no longer holds the lease. */
export class LeaseLost extends Error {
  constructor() {
    super("The lease of the run was lost");
    this.name = "LeaseLost";
  }
}

export interface StepWrite {
  status: StepRow["status"];
  kind?: StepRow["kind"];
  attempts?: number;
  output?: Json;
  error?: Json;
  wakeAt?: SQL;
  finishedAt?: SQL;
}

/** Every statement of the engine. Whatever writes for a run is given the transaction to use. */
export class Store {
  readonly db: WorkflowDb;
  private readonly workerId: string;
  private readonly leaseMs: number;

  constructor(db: WorkflowDb, workerId: string, leaseMs: number) {
    this.db = db;
    this.workerId = workerId;
    this.leaseMs = leaseMs;
  }

  transaction<T>(work: (tx: WorkflowDb) => Promise<T>): Promise<T> {
    return this.db.transaction(work);
  }

  // The catalog.

  /** Mirrors the code. In a fixed order, as several processes may do it at once. */
  async sync(workflows: readonly WorkflowDefinition[], events: readonly EventDefinition[]) {
    await this.transaction(async (tx) => {
      for (const event of events.toSorted((a, b) => a.name.localeCompare(b.name))) {
        const values = {
          source: event.source,
          payloadSchema: z.toJSONSchema(event.schema, { unrepresentable: "any" }) as Json,
          description: event.description,
        };
        await tx
          .insert(wfEvents)
          .values({ name: event.name, ...values })
          .onConflictDoUpdate({ target: wfEvents.name, set: values });
      }
      const ordered = workflows.toSorted(
        (a, b) => a.slug.localeCompare(b.slug) || a.version - b.version,
      );
      for (const workflow of ordered) {
        await this.syncWorkflow(tx, workflow);
      }
    });
  }

  private async syncWorkflow(tx: WorkflowDb, workflow: WorkflowDefinition) {
    const [row] = await tx
      .insert(wfWorkflows)
      .values({ slug: workflow.slug, name: workflow.name, currentVersion: workflow.version })
      .onConflictDoUpdate({
        target: wfWorkflows.slug,
        // `ordered` ends with the highest version of a slug: it is the one that gets new runs.
        set: { name: workflow.name, currentVersion: workflow.version, updatedAt: CLOCK },
      })
      .returning({ id: wfWorkflows.id });
    const version = {
      definition: workflow.definition as Json,
      hash: createHash("sha256")
        .update(JSON.stringify([workflow.definition, workflow.trigger]))
        .digest("hex"),
      triggerType: workflow.trigger.type,
      triggerEventId:
        workflow.trigger.type === "event" ? await this.eventId(tx, workflow.trigger.event) : null,
    };
    await tx
      .insert(wfWorkflowVersions)
      .values({
        workflowId: row?.id ?? "",
        version: workflow.version,
        status: "active",
        ...version,
      })
      .onConflictDoUpdate({
        target: [wfWorkflowVersions.workflowId, wfWorkflowVersions.version],
        set: version,
      });
  }

  async eventId(db: WorkflowDb, name: string): Promise<string> {
    const [event] = await db
      .select({ id: wfEvents.id })
      .from(wfEvents)
      .where(eq(wfEvents.name, name));
    if (!event) {
      throw new UnknownEvent(name);
    }
    return event.id;
  }

  // Runs.

  /** A new run is due at once: the catch-up task sees it, should its wake-up never arrive. */
  async createRun(slug: string, input: Json, idempotencyKey?: string): Promise<string> {
    const { rows } = await this.db.execute<{ id: string }>(sql`
      insert into wf.runs (workflow_id, version, status, input, idempotency_key, wake_at)
      select id, current_version, 'pending', ${JSON.stringify(input)}::jsonb, ${idempotencyKey ?? null}, ${CLOCK}
      from wf.workflows where slug = ${slug} and enabled
      on conflict (idempotency_key) do nothing
      returning id
    `);
    if (rows[0]) {
      return rows[0].id;
    }
    const [existing] = idempotencyKey
      ? await this.db
          .select({ id: wfRuns.id })
          .from(wfRuns)
          .where(eq(wfRuns.idempotencyKey, idempotencyKey))
      : [];
    if (!existing) {
      throw new Error(`Workflow ${slug} is unknown or disabled`);
    }
    return existing.id;
  }

  async workflowOf(runId: string) {
    const [row] = await this.db
      .select({ slug: wfWorkflows.slug, version: wfRuns.version })
      .from(wfRuns)
      .innerJoin(wfWorkflows, eq(wfWorkflows.id, wfRuns.workflowId))
      .where(eq(wfRuns.id, runId));
    return row;
  }

  /** Takes a run that is due, or whose lease has expired. Of two workers, one gets it. */
  async claim(runId: string): Promise<RunRow | undefined> {
    const [run] = await this.db
      .update(wfRuns)
      .set({
        status: "running",
        leaseOwner: this.workerId,
        leaseUntil: inMilliseconds(this.leaseMs),
        wakeAt: null,
      })
      .where(
        and(
          eq(wfRuns.id, runId),
          sql`(
            (${wfRuns.status} in ('pending', 'sleeping', 'waiting') and ${wfRuns.wakeAt} <= ${CLOCK})
            or (${wfRuns.status} = 'running' and ${wfRuns.leaseUntil} <= ${CLOCK})
          )`,
        ),
      )
      .returning();
    return run;
  }

  private holdsLease(runId: string) {
    return and(
      eq(wfRuns.id, runId),
      eq(wfRuns.status, "running"),
      eq(wfRuns.leaseOwner, this.workerId),
      sql`${wfRuns.leaseUntil} > ${CLOCK}`,
    );
  }

  /** Whether the lease was still held, and is now renewed. */
  async renewLease(runId: string, db: WorkflowDb = this.db): Promise<boolean> {
    const held = await db
      .update(wfRuns)
      .set({ leaseUntil: inMilliseconds(this.leaseMs) })
      .where(this.holdsLease(runId))
      .returning({ id: wfRuns.id });
    return held.length > 0;
  }

  /**
   * The guard against zombies, first in the transaction of every write of a run. It locks the
   * row of the run: until the commit, nobody can take the lease.
   */
  async guard(tx: WorkflowDb, runId: string) {
    if (!(await this.renewLease(runId, tx))) {
      throw new LeaseLost();
    }
  }

  /** Gives the run back until its step `stepKey` is due. */
  async suspend(tx: WorkflowDb, runId: string, status: "sleeping" | "waiting", stepKey: string) {
    await tx
      .update(wfRuns)
      .set({
        status,
        wakeAt: sql`(select ${wfSteps.wakeAt} from ${wfSteps} where ${wfSteps.runId} = ${runId} and ${wfSteps.stepKey} = ${stepKey})`,
        leaseOwner: null,
        leaseUntil: null,
      })
      .where(eq(wfRuns.id, runId));
  }

  private async finishRun(
    runId: string,
    values: { status: "completed"; output: Json } | { status: "failed"; error: Json },
  ): Promise<boolean> {
    const finished = await this.db
      .update(wfRuns)
      .set({ ...values, finishedAt: CLOCK, leaseOwner: null, leaseUntil: null })
      .where(this.holdsLease(runId))
      .returning({ id: wfRuns.id });
    return finished.length > 0;
  }

  completeRun(runId: string, output: Json) {
    return this.finishRun(runId, { status: "completed", output });
  }

  failRun(runId: string, error: Json) {
    return this.finishRun(runId, { status: "failed", error });
  }

  /** What the catch-up task has to wake: runs that are due, and runs left by a dead worker. */
  async dueRuns(limit: number): Promise<string[]> {
    const { rows } = await this.db.execute<{ id: string }>(sql`
      (select id from wf.runs
        where status in ('pending', 'sleeping', 'waiting') and wake_at <= ${CLOCK}
        order by wake_at limit ${limit})
      union all
      (select id from wf.runs
        where status = 'running' and lease_until <= ${CLOCK}
        order by lease_until limit ${limit})
    `);
    return rows.map((row) => row.id);
  }

  // Steps.

  async loadSteps(runId: string): Promise<StepRow[]> {
    return this.db.select().from(wfSteps).where(eq(wfSteps.runId, runId));
  }

  /** Creates or updates the row of a step, and keeps when it started. */
  async writeStep(tx: WorkflowDb, runId: string, stepKey: string, write: StepWrite) {
    const { kind = "step", ...values } = write;
    const [row] = await tx
      .insert(wfSteps)
      .values({ runId, stepKey, kind, startedAt: CLOCK, ...values })
      .onConflictDoUpdate({ target: [wfSteps.runId, wfSteps.stepKey], set: values })
      .returning();
    return row as StepRow;
  }

  /** A sleep or a retry that starts counting from now. */
  delay(milliseconds: number) {
    return inMilliseconds(milliseconds);
  }

  readonly now = CLOCK;

  /** Ends a sleep whose time has come. Nothing if it has not: Postgres decides. */
  async finishSleepIfDue(tx: WorkflowDb, runId: string, stepKey: string) {
    const [row] = await tx
      .update(wfSteps)
      .set({ status: "completed", finishedAt: CLOCK })
      .where(
        and(
          eq(wfSteps.runId, runId),
          eq(wfSteps.stepKey, stepKey),
          eq(wfSteps.status, "pending"),
          sql`${wfSteps.wakeAt} <= ${CLOCK}`,
        ),
      )
      .returning();
    return row;
  }

  // Waits.

  async registerWait(
    tx: WorkflowDb,
    runId: string,
    stepKey: string,
    wait: { eventId: string; match: Record<string, unknown> | undefined; timeoutMs: number },
  ) {
    await tx.insert(wfSteps).values({
      runId,
      stepKey,
      kind: "wait",
      status: "pending",
      eventId: wait.eventId,
      match: (wait.match ?? null) as Json,
      wakeAt: inMilliseconds(wait.timeoutMs),
      startedAt: CLOCK,
    });
  }

  private async lockStep(tx: WorkflowDb, runId: string, stepKey: string) {
    const [row] = await tx
      .select()
      .from(wfSteps)
      .where(and(eq(wfSteps.runId, runId), eq(wfSteps.stepKey, stepKey)))
      .for("update");
    return row;
  }

  /**
   * Settles a wait if it can be: released in the meantime by the dispatcher, released by an
   * emission already there, or out of time. Nothing if it must go on waiting. Its row is
   * registered before this looks, so an emission is either seen here or by the dispatcher.
   */
  async settleWait(tx: WorkflowDb, runId: string, stepKey: string): Promise<StepRow | undefined> {
    const row = await this.lockStep(tx, runId, stepKey);
    if (!row || row.status === "completed") {
      return row;
    }
    const { rows } = await tx.execute<{ id: string }>(sql`
      select o.id
      from wf.steps s
      join wf.runs r on r.id = s.run_id
      join wf.event_occurrences o on o.event_id = s.event_id
      where s.run_id = ${runId} and s.step_key = ${stepKey}
        and o.created_at >= r.created_at
        and o.created_at <= s.wake_at
        and (s.match is null or o.payload @> s.match)
        and not exists (
          select 1 from wf.steps used
          where used.run_id = s.run_id and used.matched_occurrence_id = o.id
        )
      order by o.created_at, o.id
      limit 1
    `);
    const key = and(eq(wfSteps.runId, runId), eq(wfSteps.stepKey, stepKey));
    if (rows[0]) {
      const occurrenceId = rows[0].id;
      const [released] = await tx
        .update(wfSteps)
        .set({
          status: "completed",
          matchedOccurrenceId: occurrenceId,
          output: sql`(select ${wfEventOccurrences.payload} from ${wfEventOccurrences} where ${wfEventOccurrences.id} = ${occurrenceId})`,
          finishedAt: CLOCK,
        })
        .where(key)
        .returning();
      return released;
    }
    const [expired] = await tx
      .update(wfSteps)
      .set({ status: "completed", output: null, finishedAt: CLOCK })
      .where(and(key, sql`${wfSteps.wakeAt} <= ${CLOCK}`))
      .returning();
    return expired;
  }

  /** Suspends the run on its wait, unless the dispatcher released it just before. */
  async suspendOnWait(tx: WorkflowDb, runId: string, stepKey: string) {
    const row = await this.lockStep(tx, runId, stepKey);
    if (row?.status === "completed") {
      return row;
    }
    await this.suspend(tx, runId, "waiting", stepKey);
    return undefined;
  }

  // Emissions.

  /** In the transaction of the caller; the notification leaves when it commits. */
  async insertOccurrence(
    tx: WorkflowDb,
    event: string,
    payload: Json,
    source: { runId: string; stepKey: string } | undefined,
  ): Promise<string> {
    const [occurrence] = await tx
      .insert(wfEventOccurrences)
      .values({
        eventId: await this.eventId(tx, event),
        payload,
        sourceRunId: source?.runId,
        sourceStepKey: source?.stepKey,
      })
      .returning({ id: wfEventOccurrences.id });
    await tx.execute(sql`select pg_notify(${EMISSIONS_CHANNEL}, '')`);
    return occurrence?.id ?? "";
  }

  /**
   * The oldest emission not dispatched, locked; another dispatcher moves on to the next. Not
   * `for update`: a wait that consumes this emission needs a key share on it for its foreign
   * key, with the row of its run locked, which is what the dispatcher would be waiting for.
   */
  async lockNextOccurrence(tx: WorkflowDb) {
    const [occurrence] = await tx
      .select({ id: wfEventOccurrences.id })
      .from(wfEventOccurrences)
      .where(sql`${wfEventOccurrences.dispatchedAt} is null`)
      .orderBy(asc(wfEventOccurrences.createdAt), asc(wfEventOccurrences.id))
      .limit(1)
      .for("no key update", { skipLocked: true });
    return occurrence?.id;
  }

  /** The runs of the workflows subscribed to an emission, once each whatever happens. */
  async createSubscribedRuns(tx: WorkflowDb, occurrenceId: string): Promise<string[]> {
    const { rows } = await tx.execute<{ id: string }>(sql`
      insert into wf.runs
        (workflow_id, version, status, input, trigger_occurrence_id, idempotency_key, wake_at)
      select w.id, w.current_version, 'pending', o.payload, o.id, o.id::text || ':' || w.id::text, ${CLOCK}
      from wf.event_occurrences o
      join wf.workflow_versions v on v.trigger_event_id = o.event_id and v.status = 'active'
      join wf.workflows w on w.id = v.workflow_id and w.current_version = v.version and w.enabled
      where o.id = ${occurrenceId}
      on conflict (idempotency_key) do nothing
      returning id
    `);
    return rows.map((row) => row.id);
  }

  /**
   * Releases the waits an emission answers, one per run. The runs are locked first, in order, as
   * a worker does in its guard, so that the two cannot deadlock. Gives the runs to wake.
   */
  async releaseWaits(tx: WorkflowDb, occurrenceId: string): Promise<string[]> {
    const { rows: waits } = await tx.execute<{ run_id: string; step_key: string }>(sql`
      select distinct on (s.run_id) s.run_id, s.step_key
      from wf.event_occurrences o
      join wf.steps s on s.event_id = o.event_id
      join wf.runs r on r.id = s.run_id
      where o.id = ${occurrenceId}
        and s.kind = 'wait' and s.status = 'pending'
        and r.status in ('running', 'waiting')
        and o.created_at >= r.created_at
        and o.created_at <= s.wake_at
        and (s.match is null or o.payload @> s.match)
      order by s.run_id, s.started_at, s.step_key
    `);
    if (waits.length === 0) {
      return [];
    }
    await tx
      .select({ id: wfRuns.id })
      .from(wfRuns)
      .where(
        inArray(
          wfRuns.id,
          waits.map((wait) => wait.run_id),
        ),
      )
      .orderBy(asc(wfRuns.id))
      .for("no key update");

    const toWake: string[] = [];
    for (const wait of waits) {
      const released = await tx
        .update(wfSteps)
        .set({
          status: "completed",
          matchedOccurrenceId: occurrenceId,
          output: sql`(select ${wfEventOccurrences.payload} from ${wfEventOccurrences} where ${wfEventOccurrences.id} = ${occurrenceId})`,
          finishedAt: CLOCK,
        })
        .where(
          and(
            eq(wfSteps.runId, wait.run_id),
            eq(wfSteps.stepKey, wait.step_key),
            eq(wfSteps.status, "pending"),
            // Already consumed by this run, when its waitFor found it first.
            sql`not exists (
              select 1 from wf.steps used
              where used.run_id = ${wait.run_id} and used.matched_occurrence_id = ${occurrenceId}
            )`,
          ),
        )
        .returning({ runId: wfSteps.runId });
      if (released.length > 0) {
        // A run still `running` is about to suspend, and checks its wait under this same lock.
        const woken = await tx
          .update(wfRuns)
          .set({ wakeAt: CLOCK })
          .where(and(eq(wfRuns.id, wait.run_id), eq(wfRuns.status, "waiting")))
          .returning({ id: wfRuns.id });
        toWake.push(...woken.map((run) => run.id));
      }
    }
    return toWake;
  }

  async markDispatched(tx: WorkflowDb, occurrenceId: string) {
    await tx
      .update(wfEventOccurrences)
      .set({ dispatchedAt: CLOCK })
      .where(eq(wfEventOccurrences.id, occurrenceId));
  }
}

export class UnknownEvent extends Error {
  constructor(name: string) {
    super(`Unknown event: ${name}`);
    this.name = "UnknownEvent";
  }
}
