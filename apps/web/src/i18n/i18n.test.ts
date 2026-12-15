// The texts of every language: the same keys as in English, the same values in them, every plural
// its language asks for; the language shown is the last one asked for.
import { describe, expect, it, onTestFinished } from "vitest";

import { i18n, showLanguage } from "#src/i18n/i18n";
import { LANGUAGE_CODES, SOURCE_LANGUAGE } from "#src/i18n/languages";
import { SOURCE_WORDS } from "#src/i18n/source";
import { TEST_LANGUAGE } from "#src/test-language";

const files: Record<string, Record<string, unknown> | undefined> = {
  ...import.meta.glob<Record<string, unknown>>("../locales/*/*.json", {
    eager: true,
    import: "default",
  }),
  // Kept with the packages that say them.
  "../locales/en/code.json": SOURCE_WORDS.code,
  "../locales/en/forms.json": SOURCE_WORDS.forms,
};

const PLURAL = /_(?:zero|one|two|few|many|other)$/;

/** Every text of a file by its whole key: « display.themes.dark ». */
function textsOf(value: unknown, path = ""): [string, string][] {
  return typeof value === "object" && value !== null
    ? Object.entries(value).flatMap(([key, inner]) =>
        textsOf(inner, path === "" ? key : `${path}.${key}`),
      )
    : [[path, String(value)]];
}

const sorted = (texts: Iterable<string>) => [...texts].sort((a, b) => a.localeCompare(b));

/** The keys a language must have for those of English: its own plural forms in place of theirs. */
function keysFor(language: string, english: string[]) {
  const forms = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
  return sorted(
    new Set(
      english.flatMap((key) =>
        PLURAL.test(key) ? forms.map((form) => key.replace(PLURAL, `_${form}`)) : [key],
      ),
    ),
  );
}

const valuesIn = (text: string) => [...text.matchAll(/\{\{\s*(\w+)/g)].map((match) => match[1]!);

describe("the texts", () => {
  it("have a folder for each language offered, and no other", () => {
    const folders = new Set(Object.keys(files).map((path) => path.split("/")[2]!));
    expect(sorted(folders)).toEqual(sorted(LANGUAGE_CODES));
  });

  it("are all declared to TypeScript", () => {
    const parts = Object.keys(files)
      .filter((path) => path.startsWith(`../locales/${SOURCE_LANGUAGE}/`))
      .map((path) => path.split("/").at(-1)!.replace(".json", ""));
    expect(sorted(Object.keys(SOURCE_WORDS))).toEqual(sorted(parts));
  });

  for (const language of LANGUAGE_CODES) {
    for (const [part, words] of Object.entries(SOURCE_WORDS)) {
      it(`of ${part} are complete in ${language}`, () => {
        const english = textsOf(words);
        const texts = textsOf(files[`../locales/${language}/${part}.json`]);
        expect(sorted(texts.map(([key]) => key))).toEqual(
          keysFor(
            language,
            english.map(([key]) => key),
          ),
        );
        for (const [key, text] of texts) {
          expect(text.trim(), key).not.toBe("");
          // A value a translation forgets is one its reader never sees. « One run » may say no count.
          const base = key.replace(PLURAL, "");
          const expected = english
            .filter(([other]) => other.replace(PLURAL, "") === base)
            .flatMap(([, other]) => valuesIn(other))
            .filter((value) => value !== "count");
          const shown = valuesIn(text).filter((value) => value !== "count");
          expect(sorted(new Set(shown)), key).toEqual(sorted(new Set(expected)));
        }
      });
    }
  }
});

/** The formats a text asks for: « number » of `{{count, number}}`. */
const formatsIn = (text: string) =>
  [...text.matchAll(/\{\{\s*\w+\s*,\s*(\w+)/g)].map((match) => match[1]!);

/** The elements a text places: `<link>`, `<when/>`, without their values. */
const elementsIn = (text: string) =>
  [...text.matchAll(/<([a-z]\w*)\s*\/?>/gi)].map((match) => match[1]!);

describe("the elements placed in a text", () => {
  it("are those of the English one in every language", () => {
    for (const [part, words] of Object.entries(SOURCE_WORDS)) {
      const english = new Map(textsOf(words));
      for (const language of LANGUAGE_CODES) {
        for (const [key, text] of textsOf(files[`../locales/${language}/${part}.json`])) {
          // A plural form English has not is read beside its « other ».
          const source = english.get(key) ?? english.get(key.replace(PLURAL, "_other")) ?? "";
          expect(sorted(elementsIn(text)), `${language} ${part}:${key}`).toEqual(
            sorted(elementsIn(source)),
          );
        }
      }
    }
  });

  it("have no name HTML keeps for an element without content: it would lose its words", () => {
    const empty = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i;
    const lost = Object.entries(files).flatMap(([path, words]) =>
      textsOf(words)
        .filter(([, text]) => elementsIn(text).some((name) => empty.test(name)))
        .map(([key]) => `${path} ${key}`),
    );
    expect(lost).toEqual([]);
  });
});

describe("the formats of the values", () => {
  it("are all known: i18next writes the value as it is for one it does not know", () => {
    const asked = new Set(
      Object.values(files).flatMap((words) =>
        textsOf(words).flatMap(([, text]) => formatsIn(text)),
      ),
    );
    expect(sorted(asked)).toEqual(["number", "of"]);
  });

  it("join « de » to a name in French, and not in English", async () => {
    onTestFinished(() => showLanguage(TEST_LANGUAGE));
    const said = (application: string) =>
      i18n.t("projects:matrix.replaceKey", { application, environment: "Local" });

    await showLanguage("fr");
    expect(said("Boutique")).toContain("de Boutique dans Local");
    expect(said("Atelier")).toContain("d'Atelier dans Local");
    await showLanguage("en");
    expect(said("Atelier")).toContain("of Atelier in Local");
  });
});

describe("the language shown", () => {
  it("is the last one asked for, and the page says it", async () => {
    onTestFinished(() => showLanguage(TEST_LANGUAGE));

    await Promise.all([showLanguage("fr"), showLanguage("en")]);
    expect(i18n.t("nav.settings")).toBe("Settings");
    expect(document.documentElement.lang).toBe("en");

    await Promise.all([showLanguage("en"), showLanguage("fr")]);
    expect(i18n.t("nav.settings")).toBe("Réglages");
    expect(document.documentElement.lang).toBe("fr");
  });
});
