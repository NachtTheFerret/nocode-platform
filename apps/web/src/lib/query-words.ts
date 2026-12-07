// The words of a query bar, whatever list it filters: `key:value`, `key:"two words"`, words, each
// key and value compared without its accents. The runs (`run-query.ts`) and the workflows
// (`workflow-query.ts`) each say their keys and values with these.

/** A word as the bar compares it: without its accents, in lower case. */
export const plain = (word: string) =>
  word
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

/**
 * What each word names, as the bar reads it: its own word, its name in the code, and the others it
 * also reads, each without its accents. A Map: `constructor` names nothing.
 */
export function wordIndex<T extends string>(
  words: Record<T, string>,
  more: Partial<Record<T, string[]>> = {},
) {
  const index = new Map<string, T>();
  for (const [value, word] of Object.entries(words) as [T, string][]) {
    for (const said of [word, value, ...(more[value] ?? [])]) {
      index.set(plain(said), value);
    }
  }
  return index;
}

/** The pieces of a query: `key:value`, `key:"two words"`, words, `"words in quotes"`. */
export function tokensOf(text: string) {
  const tokens: { key?: string; value: string }[] = [];
  const pattern = /(?:([\p{L}]+):)?(?:"([^"]*)"|(\S+))/gu;
  for (const match of text.matchAll(pattern)) {
    const value = match[2] ?? match[3] ?? "";
    tokens.push(match[1] === undefined ? { value } : { key: match[1], value });
  }
  return tokens;
}

/** A value of the bar, in quotes when it holds a space or a quote. */
export const quoted = (value: string) =>
  /[\s"]/.test(value) ? `"${value.replaceAll('"', "")}"` : value;
