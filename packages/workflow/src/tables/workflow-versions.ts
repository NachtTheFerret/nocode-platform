import { sql } from "drizzle-orm";
import { index, integer, jsonb, primaryKey, text, uuid } from "drizzle-orm/pg-core";

import { createdAt } from "./columns";
import { wfEvents } from "./events";
import { wf } from "./schema";
import { wfWorkflows } from "./workflows";

/**
 * The deployed versions: a mirror of the code, which the app fills at startup when the hash of a
 * definition is new. Nobody writes to it by hand.
 */
export const wfWorkflowVersions = wf.table(
  "workflow_versions",
  {
    workflowId: uuid()
      .notNull()
      .references(() => wfWorkflows.id),
    version: integer().notNull(),
    definition: jsonb().notNull(),
    hash: text().notNull(),
    triggerType: text({ enum: ["http", "event", "cron", "table", "discord"] }).notNull(),
    triggerEventId: uuid().references(() => wfEvents.id),
    status: text({ enum: ["active", "draining", "retired"] }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.workflowId, table.version] }),
    // Who subscribes to an event.
    index()
      .on(table.triggerEventId)
      .where(sql`${table.status} = 'active'`),
  ],
);
