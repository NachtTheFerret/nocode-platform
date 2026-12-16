import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  uuid,
} from "drizzle-orm/pg-core";

import { createdAt, id, instant } from "./columns";
import { wfEventOccurrences } from "./event-occurrences";
import { wf } from "./schema";
import { wfWorkflowVersions } from "./workflow-versions";
import { wfWorkflows } from "./workflows";

/** A step a retry started again, as it was before: its attempts, its times and its error. */
export interface RetriedStep {
  key: string;
  attempts: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: { name: string | null; message: string | null } | null;
}

/** The executions. Postgres is their source of truth; BullMQ only wakes them. */
export const wfRuns = wf.table(
  "runs",
  {
    id: id(),
    workflowId: uuid()
      .notNull()
      .references(() => wfWorkflows.id),
    version: integer().notNull(),
    /**
     * `paused`: stopped before a step, at a breakpoint of the test mode, until it is let go on.
     * `blocked`: due, but its version is in the code of no process alive; due again when one
     * with it says it is alive. A text column without a check: a status adds no migration.
     */
    status: text({
      enum: [
        "pending",
        "running",
        "sleeping",
        "waiting",
        "paused",
        "blocked",
        "completed",
        "failed",
        "cancelled",
      ],
    }).notNull(),
    input: jsonb().notNull(),
    output: jsonb(),
    error: jsonb(),
    /** The emission that started the run. Runs and emissions reference each other on purpose. */
    triggerOccurrenceId: uuid().references((): AnyPgColumn => wfEventOccurrences.id, {
      onDelete: "set null",
    }),
    /**
     * The run « Relancer avec la même entrée » made it from; null for a run started otherwise, or
     * relaunched before the column. Its run gone, it is said no more.
     */
    relaunchOf: uuid().references((): AnyPgColumn => wfRuns.id, { onDelete: "set null" }),
    idempotencyKey: text().unique(),
    leaseOwner: text(),
    leaseUntil: instant(),
    /**
     * How many times in a row its execution was cut before it recorded anything: its lease expired,
     * the app gone, frozen, or without its database. At the third the run fails instead of cutting
     * the app again. An app that says it stops takes one off first: a deploy does not count.
     */
    cuts: integer().notNull().default(0),
    /** When the run is next due: at once for a new run, then a sleep or the end of a wait. */
    wakeAt: instant(),
    /**
     * The last `seq` of the emissions when the run was created: those after it came since its
     * start. Empty for a run older than the column, which `created_at` judges.
     */
    emissionsAfter: bigint({ mode: "number" }),
    /**
     * The line the run waits its turn in, for a workflow that runs one at a time: the value its
     * `oneAtATime` reads in the input (`wf.turns`). Written when it first asks for its turn.
     * `pending` with no `wake_at`, the run waits for it: the one before wakes it.
     */
    turnKey: text(),
    createdAt: createdAt(),
    finishedAt: instant(),
    /**
     * Its retries, the oldest first: when each came, and the steps it started again as they were,
     * since it deletes them to do them again. Empty for a run never retried, or retried before
     * the column.
     */
    retries: jsonb().$type<{ at: string; steps: RetriedStep[] }[]>(),
  },
  (table) => [
    // Named by hand: the generated name is over the 63 characters of Postgres.
    foreignKey({
      name: "runs_workflow_version_fkey",
      columns: [table.workflowId, table.version],
      foreignColumns: [wfWorkflowVersions.workflowId, wfWorkflowVersions.version],
    }),
    // The catch-up task. A new run is in it too: its wake-up may never have reached Valkey.
    index()
      .on(table.wakeAt)
      .where(sql`${table.status} in ('pending', 'sleeping', 'waiting')`),
    // The blocked runs a process with their version sets off again, at each of its signs of life.
    index()
      .on(table.workflowId, table.version)
      .where(sql`${table.status} = 'blocked'`),
    // Those that wait for their turn, the first of each line first.
    index()
      .on(table.workflowId, table.turnKey, table.createdAt, table.id)
      .where(sql`${table.status} = 'pending' and ${table.turnKey} is not null`),
    // Expired leases.
    index()
      .on(table.leaseUntil)
      .where(sql`${table.status} = 'running'`),
    // The list of the runs in the editor. `nullsFirst`, as a plain `order by ... desc` sorts:
    // Drizzle's own default, NULLS LAST, would keep Postgres from reading the order off the index.
    index().on(table.workflowId, table.createdAt.desc().nullsFirst()),
    // The runs of every workflow in the admin API, the most recent first, a page at a time: the
    // order and the `(created_at, id) <` of the next page both read off it.
    index().on(table.createdAt.desc().nullsFirst(), table.id.desc().nullsFirst()),
    // The failures of the last 24 h in the admin API, by when they failed: a run that slept for
    // days started long before, so its `created_at` cannot bound them.
    index()
      .on(table.workflowId, table.finishedAt)
      .where(sql`${table.status} = 'failed'`),
    // The runs that relaunch a run, in the admin API; and its own deletion, that sets theirs to
    // null. Few runs are relaunched.
    index()
      .on(table.relaunchOf)
      .where(sql`${table.relaunchOf} is not null`),
  ],
);
