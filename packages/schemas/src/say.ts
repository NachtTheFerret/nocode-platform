import { voiceOf } from "@repo/words";

import ENGLISH from "./words.json" with { type: "json" };

// What the checks say of what a person typed. A schema gives a function (`error: () => say(…)`),
// called as a value fails: the sentence is in the language shown then.

export const { say, inEnglish, speakWith } = voiceOf(ENGLISH);
