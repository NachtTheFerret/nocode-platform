import { integer, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** Uploaded files; the content lives in the S3 storage, under the id as key. */
export const files = snakeCase.table("files", {
  id: uuid().primaryKey(),
  /** The name sent, cleaned (no path, an extension of its type): for the downloads. */
  filename: text().notNull(),
  /** Detected from the content, not taken from the client. */
  contentType: text().notNull(),
  bytes: integer().notNull(),
  /** Images only. */
  width: integer(),
  height: integer(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
