/** Discord refuses a message longer than this, and the command that sent it fails. */
export const MESSAGE_LIMIT = 2000;

/** Cuts a text to `max` characters, the last one an ellipsis when it is cut. */
export function shorten(text: string, max: number) {
  // Without the first half of a pair, such as an emoji, cut in two.
  return text.length <= max ? text : `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
}

const more = (count: number) => `…and ${count} more`;

/** As many lines as fit in one Discord message, then how many were left out. */
export function fitLines(lines: string[]) {
  const limit = MESSAGE_LIMIT;
  const all = lines.join("\n");
  if (all.length <= limit) {
    return all;
  }
  // Some are left out: as many lines as fit with the note that counts the others.
  let kept = 0;
  let length = 0;
  for (const line of lines) {
    if (length + line.length + 1 + more(lines.length - kept - 1).length > limit) {
      break;
    }
    length += line.length + 1;
    kept++;
  }
  if (kept === 0) {
    // Not even the first line fits: shorten it, keeping room for what is left out.
    const left = lines.length - 1;
    const note = left > 0 ? `\n${more(left)}` : "";
    return `${shorten(lines[0]!, limit - note.length)}${note}`;
  }
  return [...lines.slice(0, kept), more(lines.length - kept)].join("\n");
}
