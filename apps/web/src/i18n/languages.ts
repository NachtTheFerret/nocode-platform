/**
 * The languages of the interface, each by its own name. To add one:
 * 1. copy `src/locales/en` to `src/locales/<code>` and translate its files;
 * 2. add its line here: the settings offer it;
 * 3. run the tests: they list what is missing. Until it is there, a text shows in English.
 */
export const LANGUAGES = {
  en: "English",
  fr: "Français",
} as const;

export type Language = keyof typeof LANGUAGES;

export const LANGUAGE_CODES = Object.keys(LANGUAGES) as [Language, ...Language[]];

/** The language the texts are first written in, and the one shown for a text not translated. */
export const SOURCE_LANGUAGE: Language = "en";

/** What a new viewer reads. French until every page is translated, then English. */
export const DEFAULT_LANGUAGE: Language = "fr";
