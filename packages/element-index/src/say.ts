import { type KeysOf, type SayValues, voiceOf } from "@repo/words";

import ENGLISH from "./words.json" with { type: "json" };

// What the index and its edits say to a person: why an edit is refused, what is wrong in a file.

export type SayKey = KeysOf<typeof ENGLISH>;
export type { SayValues };

export const { say, inEnglish, speakWith } = voiceOf(ENGLISH);

/**
 * A sentence the server gives: its English, and what the console says it with in the language
 * shown. The server knows no language: it never uses `say`.
 */
export interface Said {
  key: SayKey;
  values?: SayValues;
  message: string;
}

export const said = (key: SayKey, values?: SayValues): Said => ({
  key,
  ...(values ? { values } : {}),
  message: inEnglish(key, values),
});
