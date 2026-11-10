import { boolean, integer, text } from "drizzle-orm/pg-core";

import { createdAt, id } from "./columns";
import { wf } from "./schema";

/** A workflow, whatever its versions. */
export const wfWorkflows = wf.table("workflows", {
  id: id(),
  slug: text().notNull().unique(),
  name: text().notNull(),
  /** Off: the workflow takes no new run, and nothing is deleted. */
  enabled: boolean().notNull().default(true),
  /** The version that receives the new runs. */
  currentVersion: integer().notNull(),
  createdAt: createdAt(),
  updatedAt: createdAt(),
});
