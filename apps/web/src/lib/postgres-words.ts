// The refusals of Postgres in French: the tab Données says them of a write, the page of a run
// of a step that failed on one.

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

/** A refusal of Postgres said in French, from its message; undefined for one it does not know. */
export function frenchPostgres(message: string) {
  for (const rule of POSTGRES) {
    const found = rule.match.exec(message);
    if (found) return rule.say(found);
  }
  return undefined;
}
