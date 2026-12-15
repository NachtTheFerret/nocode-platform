import { boolean, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { projectsTable } from "./projects";

/**
 * The git repository of a project, which the executor holds (ADR 0020). A row once its workspace
 * exists; its branches and files are the executor's, never copied here.
 */
export const repositoriesTable = snakeCase.table("repositories", {
  projectId: uuid()
    .primaryKey()
    .references(() => projectsTable.id, { onDelete: "cascade" }),
  /** The https address of its remote; none while its code lives in the executor only. */
  remoteUrl: text(),
  /**
   * The token that reads and pushes the remote, sealed with ENVIRONMENT_KEYS_SECRET for this
   * project and this address: opened only to call the executor, never sent to a browser.
   */
  token: text(),
  /** The last 4 characters of the token, to tell which one it is. */
  tokenHint: text(),
  tokenSetAt: timestamp({ withTimezone: true }),
  /** When the branches of the remote were last taken. */
  fetchedAt: timestamp({ withTimezone: true }),
  /**
   * What serves its remote (ADR 0029): `github`, `gitlab`, `gitea`, `forgejo`, whose merge
   * requests the tool mirrors, or `git`, a git server with none, for which the tool keeps its
   * own. Recognized from the address or the host's API; none until then, nor without a remote.
   */
  host: text(),
  /** Its host was chosen by hand, which a recognition never replaces. */
  hostChosen: boolean().notNull().default(false),
  /**
   * The convention the titles of its commits follow (ADR 0020): `conventional` (Conventional
   * Commits) or `pattern` (`commit_pattern`, a regular expression); none by default.
   */
  commitConvention: text(),
  commitPattern: text(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
