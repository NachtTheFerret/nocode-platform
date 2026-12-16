import { sql } from "drizzle-orm";
import { index, integer, jsonb, primaryKey, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { instant } from "./columns";
import { wfEventOccurrences } from "./event-occurrences";
import { wfEvents } from "./events";
import { wfRuns } from "./runs";
import { wf } from "./schema";

/** The journal of a run, and what a replay reads its results from. */
export const wfSteps = wf.table(
  "steps",
  {
    runId: uuid()
      .notNull()
      .references(() => wfRuns.id, { onDelete: "cascade" }),
    /** The path of the step: `notify.3.send_mail`, a turn of a loop then the id of the step. */
    stepKey: text().notNull(),
    kind: text({ enum: ["step", "sleep", "wait"] }).notNull(),
    status: text({ enum: ["pending", "running", "completed", "failed", "skipped"] }).notNull(),
    attempts: integer().notNull().default(0),
    /**
     * How many times its function was started again after its execution was cut, whatever the cause:
     * what it did before may have been done twice. Not an attempt, which ends with an answer.
     */
    interruptions: integer().notNull().default(0),
    /** The resolved inputs, for display. */
    input: jsonb(),
    /** What a replay returns: an output over the limit fails its step, it is never truncated. */
    output: jsonb(),
    error: jsonb(),
    /** A sleep: when it wakes. A wait: when it gives up. */
    wakeAt: instant(),
    /** A wait: the event it expects, and what the payload must contain. */
    eventId: uuid().references(() => wfEvents.id),
    match: jsonb(),
    /** A wait: the emission that released it. */
    matchedOccurrenceId: uuid().references(() => wfEventOccurrences.id, { onDelete: "set null" }),
    startedAt: instant(),
    finishedAt: instant(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.stepKey] }),
    // An emission releases one wait of a run, at most.
    uniqueIndex()
      .on(table.runId, table.matchedOccurrenceId)
      .where(sql`${table.matchedOccurrenceId} is not null`),
    // The open waits.
    index()
      .on(table.eventId)
      .where(sql`${table.kind} = 'wait' and ${table.status} = 'pending'`),
  ],
);
