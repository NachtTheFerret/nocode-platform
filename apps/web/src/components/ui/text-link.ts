// What a link of the console looks like, wherever it is: the blue of a chosen row, in both themes.
// Whatever reads as a link is one; an address or a path that leads nowhere is code (`<code>`).

/** A link standing on its own (a name in a table, « Tous les runs »): underlined under the pointer. */
export const textLink = "text-selected-border underline-offset-4 hover:underline active:underline";

/**
 * A link in a sentence: underlined as well, which tells it from the words around it without its
 * colour; thicker under the pointer.
 */
export const sentenceLink =
  "text-selected-border underline underline-offset-4 hover:decoration-2 active:decoration-2";
