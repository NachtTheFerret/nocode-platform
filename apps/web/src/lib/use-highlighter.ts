import { useEffect, useState } from "react";

type Highlighter = typeof import("#src/lib/highlight-code");

/**
 * The highlighter of code, loaded by the first component that shows code in colour (the parsers of
 * the editor's languages, never with the lists): undefined until then, or if it fails to load, and
 * the text shows plain.
 */
export function useHighlighter() {
  const [highlighter, setHighlighter] = useState<Highlighter>();
  useEffect(() => {
    let live = true;
    void import("#src/lib/highlight-code").then(
      (loaded) => {
        if (live) setHighlighter(loaded);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  return highlighter;
}
