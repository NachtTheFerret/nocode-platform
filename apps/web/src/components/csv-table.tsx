import { useMemo } from "react";

import { parseCsv } from "#src/lib/csv";
import { countOf, formatCount } from "#src/lib/format";
import { cn } from "#src/lib/utils";

/**
 * The rows a table draws at most: a seed file of thousands of rows stays a page that scrolls, not
 * one that freezes. The source shows them all.
 */
const SHOWN_ROWS = 1000;

/**
 * A CSV file as a table (V3-fichier-ordinaire): its first row names the columns, each other row a
 * line, its number muted at the left. Read only: the file is written in its source.
 */
export function CsvTable({ text, name }: { text: string; name: string }) {
  const rows = useMemo(() => parseCsv(text), [text]);
  const [header = [], ...lines] = rows;
  if (rows.length === 0) {
    return <p className="p-6 text-sm text-muted-foreground">Ce fichier CSV est vide.</p>;
  }
  // A row longer than the first gets columns with no name, rather than cells cut off.
  const width = Math.max(header.length, ...lines.slice(0, SHOWN_ROWS).map((line) => line.length));
  const columns = Array.from({ length: width }, (_, index) => header[index] ?? "");
  const head = "px-3 py-1.5 font-medium whitespace-nowrap";
  const cell = "px-3 py-1.5 align-top whitespace-pre-wrap";
  return (
    <div className="flex flex-col gap-2 p-4">
      <div className="overflow-x-auto rounded-lg border">
        <table aria-label={`Lignes de ${name}`} className="w-full font-mono text-xs">
          <thead className="bg-muted/50 text-left text-muted-foreground">
            <tr>
              <th scope="col" className={cn(head, "w-0 text-right font-sans")}>
                Ligne
              </th>
              {columns.map((column, index) => (
                // oxlint-disable-next-line react/no-array-index-key -- two columns may share a name
                <th key={index} scope="col" className={head}>
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {lines.slice(0, SHOWN_ROWS).map((line, row) => (
              // oxlint-disable-next-line react/no-array-index-key -- a row has no key but its place
              <tr key={row} className="border-t">
                <td className={cn(cell, "text-right text-muted-foreground tabular-nums")}>
                  {row + 1}
                </td>
                {columns.map((_, index) => (
                  // oxlint-disable-next-line react/no-array-index-key -- a cell is its column
                  <td key={index} className={cell}>
                    {line[index] ?? ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {lines.length > SHOWN_ROWS && (
        <p className="text-xs text-muted-foreground">
          {`Les ${countOf(SHOWN_ROWS, "première ligne", "premières lignes")} sur ${formatCount(lines.length)} : la source les montre toutes.`}
        </p>
      )}
    </div>
  );
}
