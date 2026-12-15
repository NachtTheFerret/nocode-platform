import type { SaidSummary } from "@repo/schemas";

import { i18n } from "#src/i18n/i18n";

/**
 * What the server says of the code, in the language shown. A server newer than the console may
 * have a sentence it does not know: it stays in English.
 */
export function saidText(said: SaidSummary & { reasons?: SaidSummary[] }): string {
  const key = `code:${said.key}`;
  if (!i18n.exists(key)) return said.message;
  const values = {
    ...said.values,
    ...(said.reasons ? { reasons: said.reasons.map(saidText).join(", ") } : {}),
  };
  // The keys come from the server: TypeScript knows none of them here.
  return i18n.t(key as "code:change.trigger", values);
}
