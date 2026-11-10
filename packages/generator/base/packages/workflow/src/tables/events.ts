import { jsonb, text } from "drizzle-orm/pg-core";

import { createdAt, id } from "./columns";
import { wf } from "./schema";

/** The catalog of the events the apps of the project declare. */
export const wfEvents = wf.table("events", {
  id: id(),
  name: text().notNull().unique(),
  source: text({ enum: ["table", "http", "discord", "custom"] }).notNull(),
  /** A copy of the schema of the payload, as JSON Schema, for the editor. */
  payloadSchema: jsonb().notNull(),
  description: text(),
  createdAt: createdAt(),
});
