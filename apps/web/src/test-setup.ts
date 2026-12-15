import { showLanguage } from "#src/i18n/i18n";
import { DEFAULT_LANGUAGE } from "#src/i18n/languages";
import { PREFERENCES_KEY, resetPreferences } from "#src/lib/preferences";

// A test reads what a new viewer does, also where it renders one component without the app. The
// files share the storage of the browser: what the one before chose, its language too, is not kept.
resetPreferences();
localStorage.removeItem(PREFERENCES_KEY);
await showLanguage(DEFAULT_LANGUAGE);
