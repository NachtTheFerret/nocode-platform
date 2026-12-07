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
 */
export function CodeChip({ code, className }: { code: string; className?: string }) {
  return (
    <code
      className={cn(
        "rounded-[4px] bg-muted box-decoration-clone px-1 py-px font-mono text-foreground",
        className,
      )}
    >
      <CodeTokens code={code} expression />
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
