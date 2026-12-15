// The sentences a package says to a person, apart from its code: each has a key, and its English
// is in the package (words.json). The console has the same keys in its other languages, and gives
// the way to say them (`speakWith`); a server never does, and speaks English.

type WithoutForm<Key extends string> = Key extends `${infer Base}_${"one" | "other"}` ? Base : Key;

/** The keys of the words, as `step.gone`; a plural is named without its form. */
export type KeysOf<Words, Path extends string = ""> = {
  [Key in keyof Words & string]: Words[Key] extends string
    ? `${Path}${WithoutForm<Key>}`
    : KeysOf<Words[Key], `${Path}${Key}.`>;
}[keyof Words & string];

export type SayValues = Readonly<Record<string, string | number>>;
export type Speaker<Key extends string> = (key: Key, values?: SayValues) => string;

export interface Voice<Key extends string> {
  /** A sentence in the language shown: said when it is needed, never kept by a module. */
  say: Speaker<Key>;
  /** In English whatever the language shown; `count` chooses between one and several. */
  inEnglish: Speaker<Key>;
  /** Gives the way to say the sentences from now on. */
  speakWith: (speaker: Speaker<Key>) => void;
}

export function voiceOf<Words extends object>(english: Words): Voice<KeysOf<Words>> {
  type Key = KeysOf<Words>;
  const textOf = (key: string): string | undefined => {
    let words: unknown = english;
    for (const part of key.split(".")) {
      words = (words as Record<string, unknown> | undefined)?.[part];
    }
    return typeof words === "string" ? words : undefined;
  };
  const inEnglish: Speaker<Key> = (key, values = {}) => {
    const plural = values.count === 1 ? "one" : "other";
    const text = textOf(key) ?? textOf(`${key as string}_${plural}`) ?? key;
    return text.replace(/\{\{(\w+)[^}]*\}\}/g, (whole, name: string) =>
      String(values[name] ?? whole),
    );
  };
  let speaker = inEnglish;
  return {
    say: (key, values) => speaker(key, values),
    inEnglish,
    speakWith: (other) => {
      speaker = other;
    },
  };
}
