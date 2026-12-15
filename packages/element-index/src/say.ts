import ENGLISH from "./words.json" with { type: "json" };

// What the index and its edits say to a person: why an edit is refused, what is wrong in a file.
// Each sentence has a key. Its English is here (words.json); the console has the same keys in its
// other languages, and gives the way to say them (`speakWith`).

/** The keys of the words, as `step.gone`; a plural is named without its form. */
type KeysOf<Words, Path extends string = ""> = {
  [Key in keyof Words & string]: Words[Key] extends string
    ? `${Path}${Key extends `${infer Base}_${"one" | "other"}` ? Base : Key}`
    : KeysOf<Words[Key], `${Path}${Key}.`>;
}[keyof Words & string];

export type SayKey = KeysOf<typeof ENGLISH>;
export type SayValues = Readonly<Record<string, string | number>>;
export type Speaker = (key: SayKey, values?: SayValues) => string;

function textOf(key: string): string | undefined {
  let words: unknown = ENGLISH;
  for (const part of key.split(".")) words = (words as Record<string, unknown> | undefined)?.[part];
  return typeof words === "string" ? words : undefined;
}

/** A sentence in English, its values in it; `count` chooses between one and several. */
export const inEnglish: Speaker = (key, values = {}) => {
  const text = textOf(key) ?? textOf(`${key}_${values.count === 1 ? "one" : "other"}`) ?? key;
  return text.replace(/\{\{(\w+)[^}]*\}\}/g, (whole, name: string) =>
    String(values[name] ?? whole),
  );
};

let speaker = inEnglish;

/** Gives the way to say the sentences from now on: the console's, in the language it shows. */
export function speakWith(other: Speaker) {
  speaker = other;
}

/** A sentence in the language shown: said when it is needed, never kept by a module. */
export const say: Speaker = (key, values) => speaker(key, values);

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
