import { Fragment, memo, type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { i18n } from "#src/i18n/i18n";
import { sizeOf } from "#src/lib/format";
import { cn } from "#src/lib/utils";

// A light, coloured view of a JSON value, for the panes that show a lot of runs: no editor to load.
// Its objects and arrays fold, as in the editors. The page of a run shows values in CodeMirror,
// with search as well.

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
 * A line of the value, coloured up to the cut. A line that opens an object or an array that is
 * not empty knows the line that closes it and what it holds (« 12 clés », « 3 éléments »); a line
 * that closes one has its words without their indent, which follow the opener when it is folded.
 */
interface Line {
  parts: ReactNode[];
  close?: number;
  count?: string;
  tail?: ReactNode[];
}

/**
 * The lines of `text`, written by `JSON.stringify` with an indent: an opener ends its line, its
 * closer starts a line of its own, and each line between them that is no closer is one of its
 * entries, or lies in a deeper block. A string never spans lines: its line breaks are escaped.
 * `drawn`: the lines that start before the cut, the only ones coloured.
 */
function linesOf(text: string, shown: number) {
  const lines: Line[] = [];
  /** The blocks open at this line, and how many entries each has met. */
  const open: { index: number; entries: number; object: boolean }[] = [];
  let start = 0;
  let drawn = 0;
  for (const raw of text.split("\n")) {
    const seen = start < shown;
    const line: Line = { parts: seen ? highlightJson(raw.slice(0, shown - start)) : [] };
    const trimmed = raw.trimStart();
    if (trimmed.startsWith("}") || trimmed.startsWith("]")) {
      const block = open.pop();
      if (block) {
        lines[block.index]!.close = lines.length;
        lines[block.index]!.count = i18n.t(block.object ? "values:keys" : "values:items", {
          count: block.entries,
        });
      }
      if (seen) {
        line.tail = highlightJson(trimmed.slice(0, shown - start - (raw.length - trimmed.length)));
      }
    } else if (open.length > 0) {
      open.at(-1)!.entries += 1;
    }
    if (raw.endsWith("{") || raw.endsWith("[")) {
      open.push({ index: lines.length, entries: 0, object: raw.endsWith("{") });
    }
    lines.push(line);
    drawn += seen ? 1 : 0;
    start += raw.length + 1;
  }
  return { lines, drawn };
}

const NONE: ReadonlySet<number> = new Set();

/**
 * `wrap`: long lines wrap, their indent kept, instead of scrolling sideways: in a narrow pane, a
 * value reads whole. Written out and coloured once per value, not on each render of the list
 * around it (a live read, a row that flashes): the query keeps the identity of data that did not
 * change. Each object and array folds from the marker before its line, as in the editors, to
 * `{… 12 clés}`, which unfolds it.
 */
export const JsonPreview = memo(function JsonPreview({
  value,
  wrap = false,
}: {
  value: unknown;
  wrap?: boolean;
}) {
  const { t } = useTranslation("values");
  const { text, lines, drawn, rest } = useMemo(() => {
    const text = JSON.stringify(value, null, 2) ?? "undefined";
    const cut = text.length > LIMIT;
    return {
      text,
      ...linesOf(text, cut ? LIMIT : text.length),
      rest: cut ? new Blob([text.slice(LIMIT)]).size : 0,
    };
  }, [value]);
  // The blocks folded, by their first line: of this text only, which a value read again changes.
  const [folded, setFolded] = useState({ text, lines: NONE });
  const closed = folded.text === text ? folded.lines : NONE;
  const toggle = (index: number) => {
    const next = new Set(closed);
    if (!next.delete(index)) {
      next.add(index);
    }
    setFolded({ text, lines: next });
  };
  // A gutter for the markers only where something folds: a lone value starts at the edge.
  const gutter = lines.some((line) => line.close !== undefined);

  const rows: ReactNode[] = [];
  for (let index = 0; index < drawn;) {
    const line = lines[index]!;
    const shut = line.close !== undefined && closed.has(index);
    const at = index;
    rows.push(
      <div key={index} className="flex">
        {gutter && (
          // Wider under a finger, as in the editors: its target stays within the block.
          <span className="w-4 shrink-0 text-center select-none pointer-coarse:w-6">
            {line.close !== undefined && (
              <button
                type="button"
                aria-label={shut ? t("unfoldLine") : t("foldLine")}
                title={shut ? t("unfold") : t("fold")}
                aria-expanded={!shut}
                onClick={() => toggle(at)}
                className={cn(
                  // A target of 24 px around a mark of a line: `hit-area` takes `::after`.
                  "hit-area block w-full cursor-pointer text-muted-foreground hover:text-foreground",
                  shut ? "before:content-['▸']" : "before:content-['▾']",
                )}
              />
            )}
          </span>
        )}
        <span className={cn(wrap && "min-w-0")}>
          {line.parts}
          {shut && (
            <>
              <button
                type="button"
                aria-label={t("foldedCount", { held: line.count })}
                title={t("unfold")}
                onClick={() => toggle(at)}
                className="hit-area mx-0.5 cursor-pointer rounded-sm bg-muted px-1 font-sans text-[0.9em] text-muted-foreground hover:text-foreground"
              >
                … {line.count}
              </button>
              {lines[line.close!]!.tail}
            </>
          )}
        </span>
      </div>,
    );
    index = shut ? line.close! + 1 : index + 1;
  }
  return (
    <pre
      className={cn(
        "overflow-x-auto rounded-md bg-muted/50 p-3 font-mono text-xs leading-5",
        wrap && "wrap-anywhere whitespace-pre-wrap",
      )}
    >
      {rows}
      {rest > 0 && (
        <span className="mt-2 block font-sans text-muted-foreground">
          {t("more", { size: sizeOf(rest) })}
        </span>
      )}
    </pre>
  );
});
