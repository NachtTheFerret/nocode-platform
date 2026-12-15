import { formatCount } from "#src/lib/format";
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
 * in French for the common ones (they came in English, test of 2026-12-13), why the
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
    if (message === "") return "Le projet refuse ces valeurs.";
    // Rows added together: the refusal says which, numbered from 1 (revision 15).
    const numbered = /^Row (\d+): ([\s\S]*)$/.exec(message);
    if (numbered) {
      const [, row, why] = numbered as unknown as [string, string, string];
      const said = postgresRefusal(why, table) ?? why;
      return before === 0
        ? `Le projet refuse la ligne ${row} : ${said} Aucune ligne n'est ajoutée.`
        : `Le projet refuse la ligne ${formatCount(before + Number(row))}, la ${row} de celles qui restent : ${said}`;
    }
    return `Le projet refuse : ${postgresRefusal(message, table) ?? message}`;
  }
  if (status === 403) {
    return /protected/.test(messageOf(error))
      ? "Cet environnement est protégé : ses données se lisent seulement."
      : "L'API de ce projet n'écrit pas ses données ici : ADMIN_DATA_WRITES les ferme.";
  }
  if (status === 404) {
    return "Cette ligne n'est plus là, ou sa table : relisez la table.";
  }
  const problem = problemOf(error);
  if (before > 0 && answerLost(error)) {
    const why = problem ? PROBLEM[problem] : "L'outil n'a pas répondu";
    return `${why}. ${
      count === 1 ? "La suivante a pu l'être" : `Les ${count} suivantes ont pu l'être`
    } aussi : relisez la table avant de recommencer.`;
  }
  if (problem === "unreachable") {
    return `${PROBLEM.unreachable}. L'écriture a pu se faire : relisez la table avant de recommencer.`;
  }
  return problem ? `${PROBLEM[problem]}.` : "L'outil n'a pas pu écrire dans cet environnement.";
}

/**
 * Whether a write failed with no answer from the project: it may have been made. Any answer, a
 * refusal or a failure of its API, means the statement did nothing.
 */
export function answerLost(error: unknown) {
  return statusOf(error) === undefined || problemOf(error) === "unreachable";
}
