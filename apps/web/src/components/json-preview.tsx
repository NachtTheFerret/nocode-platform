import { Fragment, memo, type ReactNode, useMemo } from "react";

import { sizeOf } from "#src/lib/format";
import { cn } from "#src/lib/utils";

// A light, coloured view of a JSON value, for the panes that show a lot of runs: no editor to load.
// The page of a run shows values in CodeMirror, with folding and search.

const TOKEN =
  /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([{}[\],])/g;

/** The tokens of a JSON text, as spans of the code colours of the theme. Never as HTML. */
export function highlightJson(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    const index = match.index ?? 0;
    if (index > last) {
      parts.push(text.slice(last, index));
    }
    const [whole, string, colon, literal, number, punctuation] = match;
    if (string !== undefined) {
      parts.push(
        colon !== undefined ? (
          <Fragment key={index}>
            <span className="text-code-key">{string}</span>
            <span className="text-code-punctuation">{colon}</span>
          </Fragment>
        ) : (
          <span key={index} className="text-code-string">
            {string}
          </span>
        ),
      );
    } else if (literal !== undefined) {
      parts.push(
        <span key={index} className="text-code-literal">
          {literal}
        </span>,
      );
    } else if (number !== undefined) {
      parts.push(
        <span key={index} className="text-code-number">
          {number}
        </span>,
      );
    } else if (punctuation !== undefined) {
      parts.push(
        <span key={index} className="text-code-punctuation">
          {punctuation}
        </span>,
      );
    }
    last = index + whole.length;
  }
  if (last < text.length) {
    parts.push(text.slice(last));
  }
  return parts;
}

/** At most this many characters: beyond, the page of the run shows the whole value. */
const LIMIT = 4000;

/**
 * `wrap`: long lines wrap, their indent kept, instead of scrolling sideways: in a narrow pane, a
 * value reads whole. Written out and coloured once per value, not on each render of the list
 * around it (a live read, a row that flashes): the query keeps the identity of data that did not
 * change.
 */
export const JsonPreview = memo(function JsonPreview({
  value,
  wrap = false,
}: {
  value: unknown;
  wrap?: boolean;
}) {
  const { parts, rest } = useMemo(() => {
    const text = JSON.stringify(value, null, 2) ?? "undefined";
    const cut = text.length > LIMIT;
    return {
      parts: highlightJson(cut ? text.slice(0, LIMIT) : text),
      rest: cut ? new Blob([text.slice(LIMIT)]).size : 0,
    };
  }, [value]);
  return (
    <pre
      className={cn(
        "overflow-x-auto rounded-md bg-muted/50 p-3 font-mono text-xs leading-5",
        wrap && "wrap-anywhere whitespace-pre-wrap",
      )}
    >
      {parts}
      {rest > 0 && (
        <span className="mt-2 block font-sans text-muted-foreground">
          … {sizeOf(rest)} de plus, sur la page du run.
        </span>
      )}
    </pre>
  );
});
