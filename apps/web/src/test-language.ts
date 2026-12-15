import { type Language } from "#src/i18n/languages";
import { PREFERENCES_KEY, resetPreferences, setPreferences } from "#src/lib/preferences";

// Apart from testing.tsx, which loads the whole app: the setup file reads this one, and what a
// setup file loads, a test can no longer replace (`vi.mock`).

/**
 * The language the tests read the pages in, unless they say another: French, the one a person
 * translated, so that both languages are read. `english.test.tsx` opens the pages as a new viewer.
 */
export const TEST_LANGUAGE: Language = "fr";

/** The preferences of a new viewer, who chose only the language of the tests. */
export function resetTestPreferences() {
  localStorage.removeItem(PREFERENCES_KEY);
  resetPreferences();
  setPreferences({ language: TEST_LANGUAGE });
}
