import { snakeCase } from "drizzle-orm/pg-core";

/**
 * The Postgres schema of the engine. It lives in the database of the app, so that a step that
 * writes to the app's tables and its checkpoint share one transaction.
 */
export const wf = snakeCase.schema("wf");
