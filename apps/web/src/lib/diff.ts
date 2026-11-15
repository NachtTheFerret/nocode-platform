// The difference between two texts, line by line, as the Changements dialog shows it.

export interface DiffLine {
  kind: "same" | "added" | "removed";
  text: string;
  /** Its number in the text before, and in the text after; null where it is not there. */
  before: number | null;
  after: number | null;
}

/** Past this many cells (lines before × lines after, in the part that differs), no diff. */
const MAX_CELLS = 4_000_000;

const linesOf = (text: string) => {
  if (text === "") return [];
  const lines = text.split("\n");
  // A final line break ends the last line, it does not start an empty one.
  if (lines.at(-1) === "") lines.pop();
  return lines;
};

/**
 * The lines of `before` and `after`, each kept, added or removed: their common start and end set
 * aside, the longest common subsequence of the rest. Null when the part that differs is too large
 * to compare in the page.
 */
export function diffLines(before: string, after: string): DiffLine[] | null {
  const a = linesOf(before);
  const b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  ) {
    end += 1;
  }
  const midA = a.slice(start, a.length - end);
  const midB = b.slice(start, b.length - end);
  if (midA.length * midB.length > MAX_CELLS) return null;

  // lengths[i][j]: the longest common subsequence of midA[i..] and midB[j..].
  const width = midB.length + 1;
  const lengths = new Uint32Array((midA.length + 1) * width);
  for (let i = midA.length - 1; i >= 0; i -= 1) {
    for (let j = midB.length - 1; j >= 0; j -= 1) {
      lengths[i * width + j] =
        midA[i] === midB[j]
          ? lengths[(i + 1) * width + j + 1]! + 1
          : Math.max(lengths[(i + 1) * width + j]!, lengths[i * width + j + 1]!);
    }
  }

  const result: DiffLine[] = [];
  let before_ = 1;
  let after_ = 1;
  const same = (text: string) =>
    result.push({ kind: "same", text, before: before_++, after: after_++ });
  for (const text of a.slice(0, start)) same(text);
  let i = 0;
  let j = 0;
  // On a tie, what goes before what comes: removed lines first, as git shows them.
  while (i < midA.length || j < midB.length) {
    if (i < midA.length && j < midB.length && midA[i] === midB[j]) {
      same(midA[i]!);
      i += 1;
      j += 1;
    } else if (
      j < midB.length &&
      (i === midA.length || lengths[i * width + j + 1]! > lengths[(i + 1) * width + j]!)
    ) {
      result.push({ kind: "added", text: midB[j]!, before: null, after: after_++ });
      j += 1;
    } else {
      result.push({ kind: "removed", text: midA[i]!, before: before_++, after: null });
      i += 1;
    }
  }
  for (const text of a.slice(a.length - end)) same(text);
  return result;
}

/** How many lines a diff adds and removes. */
export function countChanges(lines: DiffLine[]) {
  return {
    added: lines.filter((line) => line.kind === "added").length,
    removed: lines.filter((line) => line.kind === "removed").length,
  };
}
