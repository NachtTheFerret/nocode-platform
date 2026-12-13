// The errors TypeScript gives the Code view, said in French when they are among the common ones:
// they came raw, in English, and a wrong insert of Drizzle was underlined on a column that was
// right (test of 2026-12-13). The original stays under the French, as it is searched for.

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

const PRIMITIVES: Record<string, string> = {
  string: "un texte",
  number: "un nombre",
  bigint: "un grand nombre",
  boolean: "un booléen",
  Date: "une date",
  null: "null",
  undefined: "undefined",
};

/** A type in words: `string` is « un texte », `"douze"` « le texte "douze" ». */
function typeWords(type: string) {
  const plain = plainType(type);
  if (Object.hasOwn(PRIMITIVES, plain)) return PRIMITIVES[plain]!;
  if (/^"[^"]*"$/.test(plain)) return `le texte ${plain}`;
  if (/^-?\d+(?:\.\d+)?$/.test(plain)) return `le nombre ${plain}`;
  if (plain === "true" || plain === "false") return `le booléen ${plain}`;
  return plain.length > 60 ? "une valeur d'un autre type" : `une valeur de type ${plain}`;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** « Un texte ne va pas où un nombre est attendu », « … où une date est attendue ». */
function mismatch(given: string, expected: string) {
  const words = typeWords(expected);
  const feminine = words.startsWith("une ");
  return `${capital(typeWords(given))} ne va pas où ${words} est ${feminine ? "attendue" : "attendu"}.`;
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
    say: ([, column]) =>
      `Ces valeurs ne vont pas dans la table : une colonne obligatoire manque, une colonne n'existe pas, ou une valeur n'a pas le type de sa colonne. TypeScript souligne la première, ${column}, qui n'est pas forcément en faute.`,
  },
  {
    match:
      /^Object literal may only specify known properties, (?:and|but) '([^']+)' does not exist in type '.*?'\.(?: Did you mean to write '([^']+)'\?)?/s,
    say: ([, name, meant]) =>
      `${name} n'existe pas ici.${meant ? ` Vouliez-vous écrire ${meant} ?` : ""}`,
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
    say: ([, name]) => `Il manque ${name}, obligatoire.`,
  },
  {
    match: /^Cannot find name '([^']+)'\.(?: Did you mean '([^']+)'\?)?/,
    say: ([, name, meant]) =>
      `Le nom ${name} n'existe pas ici.${meant ? ` Vouliez-vous écrire ${meant} ?` : ""}`,
  },
  {
    match: /^Property '([^']+)' does not exist on type '(.+)'\./,
    say: ([, name, type]) =>
      plainType(type!).length > 40
        ? `${name} n'existe pas sur cette valeur.`
        : `${name} n'existe pas sur ${plainType(type!)}.`,
  },
  {
    match: /^Expected (\d+) arguments?, but got (\d+)\./,
    say: ([, expected, given]) =>
      `${expected} ${expected === "1" ? "argument attendu" : "arguments attendus"}, ${given} ${Number(given) > 1 ? "donnés" : "donné"}.`,
  },
  {
    match: /^'([^']+)' is declared but its value is never read\./,
    say: ([, name]) => `${name} n'est jamais lu.`,
  },
  {
    match: /^Parameter '([^']+)' implicitly has an 'any' type\./,
    say: ([, name]) => `Le paramètre ${name} n'a pas de type.`,
  },
  {
    match: /^'([^']+)' is possibly '(null|undefined)'\./,
    say: ([, name, what]) => `${name} peut être ${what}.`,
  },
  {
    match: /^Object is possibly '(null|undefined)'\./,
    say: ([, what]) => `Cette valeur peut être ${what}.`,
  },
  { match: /^Unreachable code detected\./, say: () => "Ce code n'est jamais atteint." },
];

/** An error of TypeScript in French, when it is a common one; undefined for the others. */
export function frenchMessage(message: string): string | undefined {
  for (const rule of RULES) {
    const found = rule.match.exec(message);
    if (found) return rule.say(found);
  }
  return undefined;
}
