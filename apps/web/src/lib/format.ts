import { i18n, shownLanguage } from "#src/i18n/i18n";
import type { Language } from "#src/i18n/languages";

// Numbers, plurals, sizes, durations and ids as the console writes them, in one place.

/** What `make` gives for the language shown, made once for each. */
export function perLanguage<T>(make: (language: Language) => T) {
  const made = new Map<Language, T>();
  return () => {
    const language = shownLanguage();
    let found = made.get(language);
    if (found === undefined) {
      found = make(language);
      made.set(language, found);
    }
    return found;
  };
}

const counts = perLanguage((language) => new Intl.NumberFormat(language));
const tenths = perLanguage(
  (language) => new Intl.NumberFormat(language, { maximumFractionDigits: 1 }),
);

/** « 12 345 »: a count, its digits grouped. */
export function formatCount(n: number) {
  return counts().format(n);
}

/** « 12,3 »: to the tenth, as it shows. */
export function formatTenths(n: number) {
  return tenths().format(n);
}

/**
 * The form of a word for `n`: plural from 2, as French writes « 0 run », « 1 run », « 2 runs ».
 * Not Intl.PluralRules, which gives « many » for 1 000 000 in French.
 */
export function plural(n: number, one: string, many = `${one}s`) {
  return Math.abs(n) > 1 ? many : one;
}

/** « 3 runs », « 1 run », « 12 345 étapes »: a count and its word. */
export function countOf(n: number, one: string, many = `${one}s`) {
  return `${formatCount(n)} ${plural(n, one, many)}`;
}

export { ofName } from "#src/i18n/formats";

const lists = perLanguage((language) => new Intl.ListFormat(language));

/** « a », « a et b », « a, b et c ». */
export function listOf(items: string[]) {
  return lists().format(items);
}

const choices = perLanguage((language) => new Intl.ListFormat(language, { type: "disjunction" }));

/** « a », « a ou b », « a, b ou c ». */
export function eitherOf(items: string[]) {
  return choices().format(items);
}

/** The same as `listOf` for what is not text: each item, and the words that join them. */
export function listOfNodes<Item>(items: readonly Item[]): (Item | string)[] {
  return lists()
    .formatToParts(items.map((_, index) => String(index)))
    .map((part) => (part.type === "element" ? items[Number(part.value)]! : part.value));
}

/** « 812 o », « 4,2 ko »: never « 0 ko » for a value that has bytes. */
export function sizeOf(bytes: number) {
  return bytes < 1000
    ? i18n.t("units.bytes", { value: formatCount(bytes) })
    : i18n.t("units.kilobytes", { value: formatTenths(bytes / 1000) });
}

/** « 40 ms », « 1,2 s », « 3 min », « 1 h 5 min ». */
export function formatMs(ms: number) {
  if (ms < 1000) {
    return `${Math.max(0, Math.round(ms))} ms`;
  }
  // To the tenth, as it shows: 59.96 seconds is a minute, not « 60 s ».
  const seconds = Math.round(ms / 100) / 10;
  if (seconds < 60) {
    return `${tenths().format(seconds)} s`;
  }
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const rest = minutes % 60;
  return rest === 0 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 60)} h ${rest} min`;
}

/** « 0198f0b2…0004 »: an id cut to its ends, which tell two ids apart. */
export function shortId(id: string) {
  return id.length <= 13 ? id : `${id.slice(0, 8)}…${id.slice(-4)}`;
}
