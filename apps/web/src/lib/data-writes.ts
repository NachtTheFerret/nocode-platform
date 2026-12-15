import { i18n } from "#src/i18n/i18n";
import { postgresRefusal, type WrittenTable } from "#src/lib/postgres-words";
import { PROBLEM, problemOf, statusOf } from "#src/lib/runs";

/** What the tool adds before the words of the project when it relays a refusal. */
const RELAYED =
  /^The admin API (refuses this request|does not write the data in this environment): /;

/** The message of a failed request, as the tool or the browser's relay answered it. */
function messageOf(error: unknown) {
  const message = (error as { info?: { message?: unknown } } | null)?.info?.message;
  return typeof message === "string" ? message.replace(RELAYED, "") : "";
}

/**
 * What to say of a write of rows that failed: the words of Postgres for values it refuses, said
 * in the language shown for the common ones (they came in English, test of 2026-12-13), why the
 * data is read only here, a row gone. A write without an answer may have been made: sent again, it
 * could be made twice, so the page says to read the table first.
 *
 * Rows added by the hundred (K18) give `sending`: those added `before` these, which stay.
 */
export function writeFailure(
  error: unknown,
  table?: WrittenTable,
  sending: { before: number; count: number } = { before: 0, count: 0 },
) {
  const status = statusOf(error);
  const { before, count } = sending;
  if (status === 400) {
    const message = messageOf(error);
    if (message === "") return i18n.t("database:writes.refused");
    // Rows added together: the refusal says which, numbered from 1 (revision 15).
    const numbered = /^Row (\d+): ([\s\S]*)$/.exec(message);
    if (numbered) {
      const [, row, why] = numbered as unknown as [string, string, string];
      const said = postgresRefusal(why, table) ?? why;
      return before === 0
        ? i18n.t("database:writes.rowRefused", { row, why: said })
        : i18n.t("database:writes.laterRowRefused", {
            row: before + Number(row),
            left: row,
            why: said,
          });
    }
    return i18n.t("database:writes.refusedWhy", {
      why: postgresRefusal(message, table) ?? message,
    });
  }
  if (status === 403) {
    return /protected/.test(messageOf(error))
      ? i18n.t("database:writes.protected")
      : i18n.t("database:writes.closed");
  }
  if (status === 404) {
    return i18n.t("database:writes.gone");
  }
  const problem = problemOf(error);
  if (before > 0 && answerLost(error)) {
    const why = problem ? PROBLEM[problem] : i18n.t("database:writes.noAnswer");
    return i18n.t("database:writes.nextMaybe", { why, count });
  }
  if (problem === "unreachable") {
    return i18n.t("database:writes.maybe", { why: PROBLEM.unreachable });
  }
  return problem ? `${PROBLEM[problem]}.` : i18n.t("database:writes.failed");
}

/**
 * Whether a write failed with no answer from the project: it may have been made. Any answer, a
 * refusal or a failure of its API, means the statement did nothing.
 */
export function answerLost(error: unknown) {
  return statusOf(error) === undefined || problemOf(error) === "unreachable";
}
