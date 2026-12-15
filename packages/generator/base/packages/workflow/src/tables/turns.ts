import { primaryKey, text, uuid } from "drizzle-orm/pg-core";

import { instant } from "./columns";
import { wf } from "./schema";

/**
 * Whose turn it is, for the workflows that run one at a time: a row per line where someone is, or
 * was. A line is a workflow and the value its `oneAtATime` reads in the input.
 */
export const wfTurns = wf.table(
  "turns",
  {
    /** Not a reference: a workflow run in the requests of its route is not in `wf.workflows`. */
    slug: text().notNull(),
    /** The value as JSON; empty for a workflow that runs one at a time whatever its input. */
    value: text().notNull(),
    /** The run whose turn it is, until it is over; or the call of a request. */
    holder: uuid().notNull(),
    /** Until when the call of a request holds it, if its process dies; none for a run. */
    until: instant(),
  },
  (table) => [primaryKey({ columns: [table.slug, table.value] })],
);
