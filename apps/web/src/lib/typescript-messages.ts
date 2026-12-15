// The errors TypeScript gives the Code view, said in plain words, in the language shown, when they are among
// the common ones: they came raw, and a wrong insert of Drizzle was underlined on a column that was
// right (test of 2026-12-13). The original stays under them, as it is searched for.

import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";

/** The members of a union, split at its top level: `A<B | C> | D` gives `A<B | C>` and `D`. */
function unionMembers(type: string) {
  const members: string[] = [];
  let depth = 0;
  let start = 0;
  for (let at = 0; at < type.length; at += 1) {
    const char = type[at];
    if (char === "<" || char === "(" || char === "{" || char === "[") depth += 1;
    else if (char === ">" || char === ")" || char === "}" || char === "]") depth -= 1;
    else if (depth === 0 && type.startsWith(" | ", at)) {
      members.push(type.slice(start, at));
      start = at + 3;
      at += 2;
    }
  }
  members.push(type.slice(start));
  return members.map((member) => member.trim());
}

/**
 * What Drizzle adds to the type of a value it writes, which says nothing of the column: what the
 * value of an optional one may also be (undefined), and SQL, a placeholder, another column.
 */
const DRIZZLE_EXTRA =
  /^(?:undefined|SQL(?:<.*>)?|Placeholder<.*>|PgColumn<.*>|\.\.\. \d+ more \.\.\.)$/;

/** A type as the column has it: `number | SQL<unknown> | undefined` is `number`. */
function plainType(type: string) {
  const members = unionMembers(type);
  const kept = members.filter((member) => !DRIZZLE_EXTRA.test(member));
  return (kept.length > 0 ? kept : members).join(" | ");
}

const PRIMITIVES = wordsOf(["string", "number", "bigint", "boolean", "Date"], (type) =>
  i18n.t(`editor:typescript.types.${type}`),
);

/** A type in words: `string` is « un texte », `"douze"` « le texte "douze" ». */
function typeWords(type: string) {
  const plain = plainType(type);
  if (plain === "null" || plain === "undefined") return plain;
  if (Object.hasOwn(PRIMITIVES, plain)) return PRIMITIVES[plain as keyof typeof PRIMITIVES];
  if (/^"[^"]*"$/.test(plain)) return i18n.t("editor:typescript.text", { value: plain });
  if (/^-?\d+(?:\.\d+)?$/.test(plain)) return i18n.t("editor:typescript.number", { value: plain });
  if (plain === "true" || plain === "false")
    return i18n.t("editor:typescript.boolean", { value: plain });
  return plain.length > 60
    ? i18n.t("editor:typescript.otherType")
    : i18n.t("editor:typescript.ofType", { type: plain });
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** « Un texte ne va pas où un nombre est attendu », « … où une date est attendue ». */
function mismatch(given: string, expected: string) {
  const plain = plainType(expected);
  const values = { given: capital(typeWords(given)), expected: typeWords(expected) };
  // « une date », « une valeur de type… »: French agrees with them.
  const feminine =
    plain === "Date" ||
    !(
      Object.hasOwn(PRIMITIVES, plain) ||
      /^(?:"[^"]*"|-?\d+(?:\.\d+)?|true|false|null|undefined)$/.test(plain)
    );
  return feminine
    ? i18n.t("editor:typescript.mismatchValue", values)
    : i18n.t("editor:typescript.mismatch", values);
}

/** One common error: what it matches, and how it is said. */
interface Rule {
  match: RegExp;
  say: (found: RegExpExecArray) => string;
}

const RULES: Rule[] = [
  // Drizzle's insert takes one row or a list: TypeScript 7 says only the error of the list, on the
  // first column, whatever is wrong (a missing column, an unknown one, a value of another type).
  {
    match:
      /^No overload matches this call\.\s+The last overload gave the following error\.\s+Object literal may only specify known properties, and '([^']+)' does not exist in type '.*\[\]'/s,
    say: ([, column]) => i18n.t("editor:typescript.wrongRow", { column }),
  },
  {
    match:
      /^Object literal may only specify known properties, (?:and|but) '([^']+)' does not exist in type '.*?'\.(?: Did you mean to write '([^']+)'\?)?/s,
    say: ([, name, meant]) =>
      meant
        ? i18n.t("editor:typescript.unknownMeant", { name, meant })
        : i18n.t("editor:typescript.unknown", { name }),
  },
  {
    match: /^Type '(.+)' is not assignable to type '(.+)'\.$/m,
    say: ([, given, expected]) => mismatch(given!, expected!),
  },
  {
    match: /^Argument of type '(.+)' is not assignable to parameter of type '(.+)'\.$/m,
    say: ([, given, expected]) => mismatch(given!, expected!),
  },
  {
    match: /^Property '([^']+)' is missing in type '.*' but required in type '.*'\./s,
    say: ([, name]) => i18n.t("editor:typescript.missing", { name }),
  },
  {
    match: /^Cannot find name '([^']+)'\.(?: Did you mean '([^']+)'\?)?/,
    say: ([, name, meant]) =>
      meant
        ? i18n.t("editor:typescript.noNameMeant", { name, meant })
        : i18n.t("editor:typescript.noName", { name }),
  },
  {
    match: /^Property '([^']+)' does not exist on type '(.+)'\./,
    say: ([, name, type]) =>
      plainType(type!).length > 40
        ? i18n.t("editor:typescript.notOnValue", { name })
        : i18n.t("editor:typescript.notOn", { name, type: plainType(type!) }),
  },
  {
    match: /^Expected (\d+) arguments?, but got (\d+)\./,
    say: ([, expected, given]) =>
      i18n.t("editor:typescript.arguments", {
        count: Number(expected),
        given: i18n.t("editor:typescript.given", { count: Number(given) }),
      }),
  },
  {
    match: /^'([^']+)' is declared but its value is never read\./,
    say: ([, name]) => i18n.t("editor:typescript.neverRead", { name }),
  },
  {
    match: /^Parameter '([^']+)' implicitly has an 'any' type\./,
    say: ([, name]) => i18n.t("editor:typescript.noType", { name }),
  },
  {
    match: /^'([^']+)' is possibly '(null|undefined)'\./,
    say: ([, name, what]) => i18n.t("editor:typescript.maybe", { name, what }),
  },
  {
    match: /^Object is possibly '(null|undefined)'\./,
    say: ([, what]) => i18n.t("editor:typescript.valueMaybe", { what }),
  },
  { match: /^Unreachable code detected\./, say: () => i18n.t("editor:typescript.unreachable") },
];

/** An error of TypeScript in plain words, when it is a common one; undefined for the others. */
export function plainMessage(message: string): string | undefined {
  for (const rule of RULES) {
    const found = rule.match.exec(message);
    if (found) return rule.say(found);
  }
  return undefined;
}
