import { useContext } from "react";
import { useTranslation } from "react-i18next";

import { BARE_NAME, ConstantsContext } from "#src/components/organigram/constants";
import { styleOf } from "#src/lib/code-tokens";
import type { Token } from "#src/lib/highlight-code";
import { useHighlighter } from "#src/lib/use-highlighter";
import { cn } from "#src/lib/utils";

/**
 * The text of some TypeScript in the colours of the editor, with no box of its own: plain while
 * the highlighter loads. An expression is read as one, inside parentheses, so that an object
 * (`{ id: order.id }`) is not taken for a block with a label. Its characters are those of the code,
 * one for one.
 */
export function CodeTokens({ code, expression = false }: { code: string; expression?: boolean }) {
  const highlighter = useHighlighter();
  let lines: Token[][] | undefined;
  if (highlighter) {
    const read = highlighter.highlightLines(expression ? `(\n${code}\n)` : code, "typescript");
    lines = expression ? read.slice(1, -1) : read;
    // Tokens of another text would show what is not there.
    if (lines.map((line) => line.map((token) => token.text).join("")).join("\n") !== code) {
      lines = undefined;
    }
  }
  if (!lines) return code;
  return lines.map((line, number) => (
    <span key={number}>
      {number > 0 && "\n"}
      {line.map((token, at) => (
        <span key={at} style={styleOf(token.classes)}>
          {token.text}
        </span>
      ))}
    </span>
  ));
}

/**
 * Some TypeScript in a sentence of a schema (P10 A): a name, a value or a computation, as a pill
 * in the colours of the editor. A pill cut at the end of a line keeps its ends on both lines.
 *
 * The name of a simple constant carries its value in grey (P12 A, `RISK_REVIEW = 70`); hovered, it
 * says its comment and where it is declared, and a click goes there. A pill is in the button of
 * its row: the click is the pill's alone, and the keyboard opens the row (the Code view's F12 goes
 * to the declaration).
 */
export function CodeChip({ code, className }: { code: string; className?: string }) {
  const { t } = useTranslation("editor");
  const { constants, open } = useContext(ConstantsContext);
  const constant = BARE_NAME.test(code) ? constants.get(code) : undefined;
  const pill = cn(
    "rounded-[4px] bg-muted box-decoration-clone px-1 py-px font-mono text-foreground",
    className,
  );
  if (!constant) {
    return (
      <code className={pill}>
        <CodeTokens code={code} expression />
      </code>
    );
  }
  const where = t("code.where", {
    file: constant.path.slice(constant.path.lastIndexOf("/") + 1),
    line: constant.line,
  });
  return (
    <code
      // A name and its value are read together: never cut between them.
      className={cn(
        pill,
        "whitespace-nowrap",
        open && "cursor-pointer hover:underline hover:decoration-dotted",
      )}
      title={[constant.comment, where].filter(Boolean).join(" · ")}
      onClick={
        open &&
        ((event) => {
          // The pill, not the row it is in.
          event.stopPropagation();
          open(constant);
        })
      }
    >
      <CodeTokens code={code} expression />
      <span className="text-muted-foreground"> = {constant.value}</span>
    </code>
  );
}

/** Some TypeScript to read, in the colours of the editor. */
export function CodeText({
  code,
  expression = false,
  className,
}: {
  code: string;
  expression?: boolean;
  className?: string;
}) {
  return (
    <code
      className={cn(
        "block rounded-md bg-muted/50 px-2 py-1 font-mono text-sm break-all whitespace-pre-wrap",
        className,
      )}
    >
      <CodeTokens code={code} expression={expression} />
    </code>
  );
}
