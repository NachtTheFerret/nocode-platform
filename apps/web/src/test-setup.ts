import { showLanguage } from "#src/i18n/i18n";
import { resetTestPreferences, TEST_LANGUAGE } from "#src/test-language";

// Also where a test renders one component without the app. The files share the storage of the
// browser: what the one before chose, its language too, is not kept.
resetTestPreferences();
await showLanguage(TEST_LANGUAGE);
