import { PROBLEM, problemOf, statusOf } from "#src/lib/runs";

/** What the tool adds before the words of the project when it relays a refusal. */
const RELAYED =
  /^The admin API (refuses this request|does not write the data in this environment): /;

/** The message of a failed request, as the tool or the browser's relay answered it. */
function messageOf(error: unknown) {
  const message = (error as { info?: { message?: unknown } } | null)?.info?.message;
  return typeof message === "string" ? message.replace(RELAYED, "") : "";
}

/** What a value refused is not, by the type Postgres names. */
function notOfType(type: string) {
  if (/^(?:smallint|integer|bigint)$/.test(type)) return "un nombre entier";
  if (/^(?:real|double precision|numeric|decimal)/.test(type)) return "un nombre";
  if (type === "uuid") return "un uuid";
  if (type === "boolean") return "vrai ou faux";
  if (/^jsonb?$/.test(type)) return "du JSON";
  if (/^(?:date|time|timestamp)/.test(type)) return "une date ou une heure";
  return undefined;
}

/** The refusals of Postgres that a form meets most, in French; undefined for the others. */
const POSTGRES: { match: RegExp; say: (found: RegExpExecArray) => string }[] = [
  {
    match: /^null value in column "([^"]+)"(?: of relation "[^"]+")? violates not-null constraint/,
    say: ([, column]) => `${column} est obligatoire : donnez-lui une valeur.`,
  },
  {
    match: /^invalid input syntax for type ([^:]+): "(.*)"$/s,
    say: ([, type, value]) => {
      const not = notOfType(type!);
      return not ? `« ${value} » n'est pas ${not}.` : `« ${value} » ne se lit pas en ${type}.`;
    },
  },
  {
    match: /^invalid input value for enum ([^:]+): "(.*)"$/s,
    say: ([, list, value]) => `« ${value} » n'est pas une des valeurs de ${list}.`,
  },
  {
    match: /^duplicate key value violates unique constraint "([^"]+)"/,
    say: ([, constraint]) =>
      `Une autre ligne a déjà cette valeur, que la table veut unique (${constraint}).`,
  },
  {
    match: /^insert or update on table "[^"]+" violates foreign key constraint "([^"]+)"/,
    say: ([, constraint]) =>
      `Une valeur renvoie à une ligne qui n'existe pas dans la table liée (${constraint}).`,
  },
  {
    match:
      /^update or delete on table "[^"]+" violates foreign key constraint "[^"]+" on table "([^"]+)"/,
    say: ([, table]) =>
      `Des lignes de ${table} renvoient à celle-ci : changez-les ou supprimez-les d'abord.`,
  },
  {
    match: /^value too long for type (.+)$/,
    say: ([, type]) => `Une valeur est trop longue pour sa colonne (${type}).`,
  },
  {
    match: /^new row for relation "[^"]+" violates check constraint "([^"]+)"/,
    say: ([, constraint]) => `Une valeur ne respecte pas une règle de la table (${constraint}).`,
  },
  {
    match: /^(?:numeric field overflow|value "[^"]*" is out of range for type .+)/,
    say: () => "Un nombre dépasse ce que sa colonne peut tenir.",
  },
];

function frenchPostgres(message: string) {
  for (const rule of POSTGRES) {
    const found = rule.match.exec(message);
    if (found) return rule.say(found);
  }
  return undefined;
}

/**
 * What to say of a write of rows that failed: the words of Postgres for values it refuses, said
 * in French for the common ones (they came in English, test of 2026-12-13), why the
 * data is read only here, a row gone. A write without an answer may have been made: sent again, it
 * could be made twice, so the page says to read the table first.
 */
export function writeFailure(error: unknown) {
  const status = statusOf(error);
  if (status === 400) {
    const message = messageOf(error);
    if (message === "") return "Le projet refuse ces valeurs.";
    return `Le projet refuse : ${frenchPostgres(message) ?? message}`;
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
  if (problem === "unreachable") {
    return `${PROBLEM.unreachable}. L'écriture a pu se faire : relisez la table avant de recommencer.`;
  }
  return problem ? `${PROBLEM[problem]}.` : "L'outil n'a pas pu écrire dans cet environnement.";
}
