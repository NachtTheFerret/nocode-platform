import { shownLanguage } from "#src/i18n/i18n";
import { LANGUAGE_CODES, SOURCE_LANGUAGE } from "#src/i18n/languages";
import { perLanguage } from "#src/lib/format";

// The words of a query bar, whatever list it filters: `key:value`, `key:"two words"`, words, each
// key and value compared without its accents. The runs (`run-query.ts`) and the workflows
// (`workflow-query.ts`) each say their keys and values with these.

/** A word as the bar compares it: without its accents, in lower case. */
export const plain = (word: string) =>
  word
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

type SearchWords = typeof import("../locales/en/search.json");

/** The words of every language: a bar reads them all, and writes those of the language shown. */
const files = import.meta.glob<SearchWords>("../locales/*/search.json", {
  eager: true,
  import: "default",
});
const wordsIn = (language: string) => files[`../locales/${language}/search.json`];

/** The words of a table as the bar writes them, in the language shown: `status: "statut"`. */
export function barWords<Table extends keyof SearchWords>(table: Table): SearchWords[Table] {
  return { ...wordsIn(SOURCE_LANGUAGE)![table], ...wordsIn(shownLanguage())?.[table] };
}

/**
 * What each word of a table names, as the bar reads it: its name in the code, its word in every
 * language (the one shown last: it wins), and the others it also reads, each without its accents.
 * A Map: `constructor` names nothing.
 */
export function wordIndex<Table extends keyof SearchWords>(
  table: Table,
  more: Partial<Record<keyof SearchWords[Table], string[]>> = {},
) {
  type Value = keyof SearchWords[Table] & string;
  return perLanguage((shown) => {
    const index = new Map<string, Value>();
    const read = (words: object | undefined) => {
      for (const [value, word] of Object.entries(words ?? {}) as [Value, string][]) {
        index.set(plain(word), value);
      }
    };
    for (const value of Object.keys(wordsIn(SOURCE_LANGUAGE)![table]) as Value[]) {
      for (const said of [value, ...(more[value] ?? [])]) {
        index.set(plain(said), value);
      }
    }
    for (const language of LANGUAGE_CODES) {
      read(wordsIn(language)?.[table]);
    }
    read(wordsIn(shown)?.[table]);
    return index;
  });
}

/** The pieces of a query: `key:value`, `key:"two words"`, words, `"words in quotes"`. */
export function tokensOf(text: string) {
  const tokens: { key?: string; value: string }[] = [];
  const pattern = /(?:([\p{L}]+):)?(?:"([^"]*)"|(\S+))/gu;
  for (const match of text.matchAll(pattern)) {
    const value = match[2] ?? match[3] ?? "";
    tokens.push(match[1] === undefined ? { value } : { key: match[1], value });
  }
  return tokens;
}

/** A value of the bar, in quotes when it holds a space or a quote. */
export const quoted = (value: string) =>
  /[\s"]/.test(value) ? `"${value.replaceAll('"', "")}"` : value;
