# @repo/words

The sentences that a package says to a person, kept apart from its code.

A package writes its English in a `words.json` and makes its voice from it:

```ts
import { voiceOf } from "@repo/words";

import ENGLISH from "./words.json" with { type: "json" };

export const { say, inEnglish, speakWith } = voiceOf(ENGLISH);

say("step.gone", { name: "label" });
```

Keys are checked by TypeScript. A server speaks English. The console calls `speakWith` once, so
that the same sentences come out in the language it shows: its translations have the same keys, in
`apps/web/src/locales/<language>`.

Call `say` when the sentence is needed. A constant made as a module loads would keep the language
of that moment.
