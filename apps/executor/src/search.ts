/**
 * The search in the files of a branch (Ctrl Maj F in the editor): its text, or a regular
 * expression of JavaScript, matched line by line in JavaScript rather than by `git grep`, so that
 * a pattern means what it means in the code of the project, and a match is counted in UTF-16, as
 * the editor counts.
 *
 * The process apart that matches (`search-worker.ts`) runs this module as it is, from the sources
 * too: it imports nothing.
 */

export interface SearchQuery {
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

export interface SearchInput extends SearchQuery {
  /** By path, in the order of the answer. */
  files: { path: string; text: string; draft: boolean }[];
  /** The most lines found: past it, the search stops, `truncated`. */
  limit: number;
}

export interface SearchLine {
  /** From 1. */
  line: number;
  /** The line, or a part of it around its first match when it is long. */
  text: string;
  /** Where `text` starts in the line, in UTF-16 units: 0 unless the line was cut. */
  offset: number;
  /** The matches in `text`, in UTF-16 units, `to` excluded. */
  ranges: { from: number; to: number }[];
}

export interface SearchOutput {
  files: { path: string; draft: boolean; lines: SearchLine[] }[];
  /** The lines found. */
  total: number;
  /** The search stopped at its limit of lines. */
  truncated: boolean;
}

/** The longest part of a line a result shows. */
export const LINE_SHOWN = 300;
/** What is shown of a long line before its first match. */
const BEFORE_MATCH = 40;

/** A letter of a name: what a whole word stops at, as in TypeScript. */
const WORD = String.raw`[\p{L}\p{N}_$]`;

/** The pattern of a query; a regular expression that does not read throws its `SyntaxError`. */
export function patternOf({ query, caseSensitive, wholeWord, regex }: SearchQuery) {
  const source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const whole = wholeWord ? `(?<!${WORD})(?:${source})(?!${WORD})` : source;
  return new RegExp(whole, caseSensitive ? "gu" : "giu");
}

/** The lines of the files that match, file by file, until `limit` of them. */
export function searchFiles(input: SearchInput): SearchOutput {
  const pattern = patternOf(input);
  const files: SearchOutput["files"] = [];
  let total = 0;
  for (const [index, file] of input.files.entries()) {
    const left = input.limit - total;
    const lines = searchText(file.text, pattern, left);
    if (lines.length === 0) continue;
    if (lines.length > left) {
      files.push({ path: file.path, draft: file.draft, lines: lines.slice(0, left) });
      return { files, total: input.limit, truncated: true };
    }
    files.push({ path: file.path, draft: file.draft, lines });
    total += lines.length;
    if (total === input.limit) {
      // Full: truncated only if a file after this one has a line to show.
      const more = input.files
        .slice(index + 1)
        .some((next) => searchText(next.text, pattern, 0).length > 0);
      return { files, total, truncated: more };
    }
  }
  return { files, total, truncated: false };
}

/** The lines of a text that match, up to `most` of them and one more: whether there are more. */
function searchText(text: string, pattern: RegExp, most: number): SearchLine[] {
  const found: SearchLine[] = [];
  let start = 0;
  let number = 1;
  while (found.length <= most) {
    const end = text.indexOf("\n", start);
    const stop = end === -1 ? text.length : end;
    const line = text.slice(start, text[stop - 1] === "\r" ? stop - 1 : stop);
    const ranges: { from: number; to: number }[] = [];
    pattern.lastIndex = 0;
    for (let match = pattern.exec(line); match !== null; match = pattern.exec(line)) {
      if (match[0] === "") {
        // An empty match (`x*`) shows nothing: the next character is tried, a whole code point.
        pattern.lastIndex += (line.codePointAt(pattern.lastIndex) ?? 0) > 0xffff ? 2 : 1;
        continue;
      }
      ranges.push({ from: match.index, to: match.index + match[0].length });
    }
    if (ranges.length > 0) found.push(shown(line, number, ranges));
    if (end === -1) break;
    start = end + 1;
    number += 1;
  }
  return found;
}

/** A line as a result shows it: whole, or cut around its first match when it is long. */
function shown(line: string, number: number, ranges: { from: number; to: number }[]): SearchLine {
  if (line.length <= LINE_SHOWN) return { line: number, text: line, offset: 0, ranges };
  const offset = Math.max(0, Math.min(ranges[0]!.from - BEFORE_MATCH, line.length - LINE_SHOWN));
  const text = line.slice(offset, offset + LINE_SHOWN);
  return {
    line: number,
    text,
    offset,
    ranges: ranges
      .map((range) => ({
        from: Math.max(0, range.from - offset),
        to: Math.min(text.length, range.to - offset),
      }))
      .filter((range) => range.from < range.to),
  };
}
