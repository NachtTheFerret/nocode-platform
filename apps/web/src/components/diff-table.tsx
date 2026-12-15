// The lines of a diff, each coloured as the editor colours the text it comes from.

import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { styleOf } from "#src/lib/code-tokens";
import type { DiffLine } from "#src/lib/diff";
import { languageOf } from "#src/lib/files";
import type { Token } from "#src/lib/highlight-code";
import { useHighlighter } from "#src/lib/use-highlighter";
import { cn } from "#src/lib/utils";

/** A line of the diff in the colours of its code, or plain while the highlighter loads. */
function DiffText({ text, tokens }: { text: string; tokens: Token[] | undefined }) {
  // Tokens of another text (it changed under the dialog) would show what is not there.
  if (!tokens || tokens.map((token) => token.text).join("") !== text) return text;
  return tokens.map((token, at) => (
    <span key={at} style={styleOf(token.classes)}>
      {token.text}
    </span>
  ));
}

/** The lines of a diff, each from the text it is in, coloured as the whole of that text. */
export function DiffTable({
  path,
  compared,
  lines,
}: {
  path: string;
  /** The two texts, each coloured as a whole: a line alone may sit in a comment. */
  compared: { before: string; after: string };
  lines: DiffLine[];
}) {
  const highlighter = useHighlighter();
  const colored = useMemo(() => {
    if (!highlighter) return undefined;
    const language = languageOf(path);
    return {
      before: highlighter.highlightLines(compared.before, language),
      after: highlighter.highlightLines(compared.after, language),
    };
  }, [highlighter, path, compared.before, compared.after]);
  const { t } = useTranslation("common");
  return (
    <table className="w-full border-collapse">
      <caption className="sr-only">{t("diff.of", { path })}</caption>
      <tbody>
        {lines.map((line, at) => (
          <tr
            key={at}
            className={cn(
              line.kind === "added" && "bg-status-completed/15",
              line.kind === "removed" && "bg-destructive/15",
            )}
          >
            <td className="w-10 pr-2 text-right text-muted-foreground select-none">
              {line.before ?? ""}
            </td>
            <td className="w-10 pr-2 text-right text-muted-foreground select-none">
              {line.after ?? ""}
            </td>
            <td className="w-4 select-none">
              <span aria-hidden>
                {line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}
              </span>
              <span className="sr-only">
                {line.kind === "added"
                  ? t("diff.added")
                  : line.kind === "removed"
                    ? t("diff.removed")
                    : ""}
              </span>
            </td>
            <td className="pr-3 whitespace-pre-wrap">
              <DiffText
                text={line.text}
                tokens={
                  line.after !== null
                    ? colored?.after[line.after - 1]
                    : colored?.before[(line.before ?? 0) - 1]
                }
              />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
