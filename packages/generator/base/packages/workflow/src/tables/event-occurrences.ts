import { sql } from "drizzle-orm";
import { type AnyPgColumn, index, jsonb, text, uuid } from "drizzle-orm/pg-core";

import { createdAt, id, instant } from "./columns";
import { wfEvents } from "./events";
import { wfRuns } from "./runs";
import { wf } from "./schema";

/** The emissions: the outbox of the dispatcher, then their history. */
export const wfEventOccurrences = wf.table(
  "event_occurrences",
  {
    id: id(),
    eventId: uuid()
      .notNull()
      .references(() => wfEvents.id),
    payload: jsonb().notNull(),
    sourceRunId: uuid().references((): AnyPgColumn => wfRuns.id, { onDelete: "set null" }),
    sourceStepKey: text(),
    createdAt: createdAt(),
    /** Empty until the dispatcher has handled the emission. */
    dispatchedAt: instant(),
  },
  (table) => [
    // The queue of the dispatcher.
    index()
      .on(table.createdAt)
      .where(sql`${table.dispatchedAt} is null`),
    // The emissions that arrived before their wait.
    index().on(table.eventId, table.createdAt),
    // The correlation of the waits: `payload @> match`.
    index().using("gin", table.payload),
  ],
);
