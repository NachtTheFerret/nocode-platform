// The refusals of Postgres in words: the tab Données says them of a write, the page of a run
// of a step that failed on one.

import { i18n } from "#src/i18n/i18n";

/** What a value refused is not, by the type Postgres names. */
function notOfType(type: string) {
  if (/^(?:smallint|integer|bigint)$/.test(type)) return i18n.t("errors:postgres.type.integer");
  if (/^(?:real|double precision|numeric|decimal)/.test(type))
    return i18n.t("errors:postgres.type.number");
  if (type === "uuid") return i18n.t("errors:postgres.type.uuid");
  if (type === "boolean") return i18n.t("errors:postgres.type.boolean");
  if (/^jsonb?$/.test(type)) return i18n.t("errors:postgres.type.json");
  if (/^(?:date|time|timestamp)/.test(type)) return i18n.t("errors:postgres.type.date");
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

/** The refusals of Postgres that a form meets most, in words; undefined for the others. */
const POSTGRES: {
  match: RegExp;
  say: (found: RegExpExecArray, table?: WrittenTable) => string;
}[] = [
  {
    match: /^null value in column "([^"]+)"(?: of relation "[^"]+")? violates not-null constraint/,
    say: ([, column]) => i18n.t("errors:postgres.required", { column }),
  },
  {
    match: /^invalid input syntax for type ([^:]+): "(.*)"$/s,
    say: ([, type, value]) => {
      const not = notOfType(type!);
      return not
        ? i18n.t("errors:postgres.notOfType", { value, type: not })
        : i18n.t("errors:postgres.unreadable", { value, type });
    },
  },
  {
    match: /^invalid input value for enum ([^:]+): "(.*)"$/s,
    say: ([, list, value]) => i18n.t("errors:postgres.notInList", { value, list }),
  },
  {
    match: /^duplicate key value violates unique constraint "([^"]+)"/,
    say: ([, constraint]) => i18n.t("errors:postgres.duplicate", { constraint }),
  },
  {
    match: /^insert or update on table "[^"]+" violates foreign key constraint "([^"]+)"/,
    say: ([, constraint], table) => {
      // Its columns, which the form shows, rather than a name only the migration gave.
      const key = foreignKeyNamed(table, constraint!);
      if (key === undefined) {
        return i18n.t("errors:postgres.noLinkedRow", { constraint });
      }
      return i18n.t(
        key.columns.length === 1 ? "errors:postgres.noRow" : "errors:postgres.noRowMany",
        { columns: key.columns.join(", "), table: key.table },
      );
    },
  },
  {
    match:
      /^update or delete on table "[^"]+" violates foreign key constraint "[^"]+" on table "([^"]+)"/,
    say: ([, table]) => i18n.t("errors:postgres.pointedBy", { table }),
  },
  {
    match: /^value too long for type (.+)$/,
    say: ([, type]) => i18n.t("errors:postgres.tooLong", { type }),
  },
  {
    match: /^new row for relation "[^"]+" violates check constraint "([^"]+)"/,
    say: ([, constraint]) => i18n.t("errors:postgres.check", { constraint }),
  },
  {
    match: /^(?:numeric field overflow|value "[^"]*" is out of range for type .+)/,
    say: () => i18n.t("errors:postgres.overflow"),
  },
];

/**
 * A refusal of Postgres in words, from its message; undefined for one it does not know.
 * Given the table written, a foreign key is said by its columns.
 */
export function postgresRefusal(message: string, table?: WrittenTable) {
  for (const rule of POSTGRES) {
    const found = rule.match.exec(message);
    if (found) return rule.say(found, table);
  }
  return undefined;
}
