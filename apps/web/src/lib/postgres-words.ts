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

/** The table a write was sent to, whose foreign keys name the columns of a refusal. */
export interface WrittenTable {
  name: string;
  foreignKeys: readonly { columns: string[]; table: string; foreignColumns: string[] }[];
}

/** The longest name of Postgres: a longer one is cut there. */
const NAME_BYTES = 63;

/** A name as Postgres keeps it: cut at 63 bytes, never inside a character. */
function keptName(name: string) {
  const bytes = new TextEncoder().encode(name);
  if (bytes.length <= NAME_BYTES) return name;
  return new TextDecoder().decode(bytes.slice(0, NAME_BYTES)).replace(/\uFFFD$/, "");
}

/**
 * The foreign key of `table` a constraint is named after: as Drizzle names it
 * (`orders_product_id_products_id_fk`), or Postgres (`orders_product_id_fkey`).
 */
function foreignKeyNamed(table: WrittenTable | undefined, constraint: string) {
  return table?.foreignKeys.find((key) => {
    const columns = key.columns.join("_");
    const full = `${table.name}_${columns}_${key.table}_${key.foreignColumns.join("_")}`;
    return [`${full}_fk`, `${full}_fkey`, `${table.name}_${columns}_fkey`]
      .map(keptName)
      .includes(constraint);
  });
}

/** The refusals of Postgres that a form meets most, in French; undefined for the others. */
const POSTGRES: {
  match: RegExp;
  say: (found: RegExpExecArray, table?: WrittenTable) => string;
}[] = [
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
    say: ([, constraint], table) => {
      // Its columns, which the form shows, rather than a name only the migration gave.
      const key = foreignKeyNamed(table, constraint!);
      if (key === undefined) {
        return `Une valeur renvoie à une ligne qui n'existe pas dans la table liée (${constraint}).`;
      }
      return key.columns.length === 1
        ? `${key.columns[0]} ne renvoie à aucune ligne de ${key.table}.`
        : `${key.columns.join(", ")} ne renvoient à aucune ligne de ${key.table}.`;
    },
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

/**
 * A refusal of Postgres said in French, from its message; undefined for one it does not know.
 * Given the table written, a foreign key is said by its columns.
 */
export function frenchPostgres(message: string, table?: WrittenTable) {
  for (const rule of POSTGRES) {
    const found = rule.match.exec(message);
    if (found) return rule.say(found, table);
  }
  return undefined;
}
