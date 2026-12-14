import { jsonb, text, uuid } from "drizzle-orm/pg-core";

import { createdAt } from "./columns";
import { wf } from "./schema";

/**
 * The processes of the apps that run, one row each: an app is running while one of its rows was
 * seen less than 30 s ago. Any API of the project reads them all, with one key.
 */
export const wfInstances = wf.table("instances", {
  /** The id of the process, as its telemetry names it (`service.instance.id`). */
  id: uuid().primaryKey(),
  /** The app it is: its folder `apps/<id>`. */
  app: text().notNull(),
  /** The commit it runs; none when it was not told. */
  commit: text(),
  /** What its code does seen from outside, as `GET /admin/v1/app` says it: versions included. */
  description: jsonb().notNull(),
  startedAt: createdAt(),
  /** Its last sign of life, every 10 s, by the clock of Postgres. */
  seenAt: createdAt(),
});
