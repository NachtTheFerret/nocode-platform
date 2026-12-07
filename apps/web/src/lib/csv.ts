// The rows of a CSV file, read as RFC 4180 says, for the table view of the editor
// (V3-fichier-ordinaire): a field may be quoted, and then holds the delimiter, line breaks and
// doubled quotes. Nothing here writes CSV: the source stays the file's text.

const DELIMITERS = [",", ";", "\t"] as const;

/**
 * The delimiter of a CSV text: the one its first line holds most, outside quotes; a comma when
 * none. A French spreadsheet writes « ; », a TSV « \t ».
 */
export function delimiterOf(text: string) {
  const counts = new Map<string, number>(DELIMITERS.map((delimiter) => [delimiter, 0]));
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === "\n" || char === "\r")) break;
    else if (!quoted && counts.has(char)) counts.set(char, counts.get(char)! + 1);
  }
  let best: string = ",";
  for (const delimiter of DELIMITERS) {
    if (counts.get(delimiter)! > counts.get(best)!) best = delimiter;
  }
  return best;
}

/**
 * The rows of a CSV text, each a list of its fields. A line with nothing on it is no row; a line
 * break ends the last row or not. A quote left open takes the rest of the text, as a spreadsheet
 * reads it.
 */
export function parseCsv(text: string, delimiter = delimiterOf(text)): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  /** Whether the row has anything yet: a field, a delimiter or a quote. */
  let started = false;
  const endRow = () => {
    if (started) rows.push([...row, field]);
    row = [];
    field = "";
    started = false;
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[index + 1] === '"') {
        field += '"';
        index++;
      } else quoted = false;
    } else if (char === '"') {
      quoted = true;
      started = true;
    } else if (char === delimiter) {
      row.push(field);
      field = "";
      started = true;
    } else if (char === "\n") {
      endRow();
    } else if (char === "\r") {
      if (text[index + 1] !== "\n") endRow();
    } else {
      field += char;
      started = true;
    }
  }
  endRow();
  return rows;
}
