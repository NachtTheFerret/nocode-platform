import "i18next";
import type { SOURCE_WORDS } from "#src/i18n/source";

// A key that no English file has does not compile.
declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "common";
    resources: typeof SOURCE_WORDS;
  }
}
