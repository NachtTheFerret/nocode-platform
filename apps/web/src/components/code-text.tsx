import { styleOf } from "#src/lib/code-tokens";
import type { Token } from "#src/lib/highlight-code";
import { useHighlighter } from "#src/lib/use-highlighter";
import { cn } from "#src/lib/utils";

/**
 * Some TypeScript to read, in the colours of the editor: plain while the highlighter loads. An
 * expression is read as one, inside parentheses, so that an object (`{ id: order.id }`) is not
 * taken for a block with a label.
 */
export function CodeText({
  code,
  expression = false,
  className,
}: {
  code: string;
  expression?: boolean;
  className?: string;
}) {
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
  return (
    <code
      className={cn(
        "block rounded-md bg-muted/50 px-2 py-1 font-mono text-sm break-all whitespace-pre-wrap",
        className,
      )}
    >
      {lines
        ? lines.map((line, number) => (
            <span key={number}>
              {number > 0 && "\n"}
              {line.map((token, at) => (
                <span key={at} style={styleOf(token.classes)}>
                  {token.text}
                </span>
              ))}
            </span>
          ))
        : code}
    </code>
  );
}
