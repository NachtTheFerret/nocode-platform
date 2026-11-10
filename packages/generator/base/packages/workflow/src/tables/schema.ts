import { snakeCase } from "drizzle-orm/pg-core";

/**
 * The Postgres schema of the engine. It lives in the database the apps share, so that a step that
 * writes to their tables and its checkpoint share one transaction.
 */
export const wf = snakeCase.schema("wf");
