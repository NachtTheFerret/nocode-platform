import { speakWith as speakOfCode } from "@repo/element-index/say";
import { speakWith as speakOfForms } from "@repo/schemas/say";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";

import { ofName } from "#src/i18n/formats";
import { type Language, LANGUAGE_CODES, SOURCE_LANGUAGE } from "#src/i18n/languages";
import { SOURCE_WORDS } from "#src/i18n/source";

// The texts of the interface: `src/locales/<language>/<part>.json`, a file per part of the console
// (`settings`), and `common` for the words of several. English comes with the app, any other
// language once it is asked for.

/** The files of the other languages, each a chunk of its own. */
const files = import.meta.glob<Record<string, unknown>>(
  ["../locales/*/*.json", "!../locales/en/*.json"],
  { import: "default" },
);

const i18n = i18next.createInstance();

void i18n.use(initReactI18next).init({
  // At once: the first render reads its texts.
  initAsync: false,
  lng: SOURCE_LANGUAGE,
  fallbackLng: SOURCE_LANGUAGE,
  supportedLngs: LANGUAGE_CODES,
  resources: { [SOURCE_LANGUAGE]: SOURCE_WORDS },
  ns: Object.keys(SOURCE_WORDS),
  defaultNS: "common",
  // React escapes what it renders.
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

// `{{name, of}}`, for the languages that join the two (formats.ts).
i18n.services.formatter?.add("of", (name: unknown) => ofName(String(name)));

// What the packages say, in the language shown: the index of the code and its edits, the checks of
// what is typed.
speakOfCode((key, values) => i18n.t(`code:${key}`, values ?? {}));
speakOfForms((key, values) => i18n.t(`forms:${key}`, values ?? {}));

async function load(language: Language) {
  const folder = `../locales/${language}/`;
  await Promise.all(
    Object.entries(files)
      .filter(([path]) => path.startsWith(folder))
      .map(async ([path, read]) => {
        const part = path.slice(folder.length, -".json".length);
        if (!i18n.hasResourceBundle(language, part)) {
          i18n.addResourceBundle(language, part, await read());
        }
      }),
  );
}

let asked: Language = SOURCE_LANGUAGE;

/**
 * Shows the interface in `language`, once its texts are there. Of two choices in a row, the last
 * one holds, whichever loads first.
 */
export async function showLanguage(language: Language) {
  asked = language;
  await load(language);
  if (asked === language && i18n.language !== language) {
    await i18n.changeLanguage(language);
  }
  document.documentElement.lang = i18n.language;
}

/** The language shown: what dates and numbers are written in. */
export function shownLanguage() {
  return i18n.language as Language;
}

export { i18n };
