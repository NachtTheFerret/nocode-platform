/**
 * A word per key, each read in the language shown at the moment it is used: a table made once as
 * its file loads would keep the language of then.
 */
export function wordsOf<Key extends string>(keys: readonly Key[], word: (key: Key) => string) {
  const words = {} as Record<Key, string>;
  for (const key of keys) {
    Object.defineProperty(words, key, { enumerable: true, get: () => word(key) });
  }
  return words as Readonly<Record<Key, string>>;
}
