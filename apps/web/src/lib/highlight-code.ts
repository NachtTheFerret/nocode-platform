import {
  javascriptLanguage,
  jsxLanguage,
  tsxLanguage,
  typescriptLanguage,
} from "@codemirror/lang-javascript";
import { jsonLanguage } from "@codemirror/lang-json";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { yamlLanguage } from "@codemirror/lang-yaml";
import { highlightCode } from "@lezer/highlight";

import { tokenHighlighter } from "#src/lib/code-tokens";
import type { FileLanguage } from "#src/lib/files";
import { dockerfileLanguage, envLanguage, sqlLanguage } from "#src/lib/stream-languages";

// Code in colour outside an editor: the diff of « Changements », a hover of the language server.
// With the parsers of CodeMirror's languages: loaded with the editor, never with the lists.

/** A piece of a line, and the classes of its token (code-tokens.ts), empty when it has none. */
export interface Token {
  text: string;
  classes: string;
}

const PARSERS = {
  typescript: typescriptLanguage.parser,
  tsx: tsxLanguage.parser,
  javascript: javascriptLanguage.parser,
  jsx: jsxLanguage.parser,
  json: jsonLanguage.parser,
  yaml: yamlLanguage.parser,
  markdown: markdownLanguage.parser,
  env: envLanguage.parser,
  dockerfile: dockerfileLanguage.parser,
  sql: sqlLanguage.parser,
};

/**
 * The lines of a text, each the list of its tokens, the whole text parsed at once: a line inside a
 * comment or a template string is coloured as one. A text that is not code gives each line whole.
 */
export function highlightLines(text: string, language: FileLanguage): Token[][] {
  if (language === "text" || language === "csv") {
    return text.split("\n").map((line) => (line === "" ? [] : [{ text: line, classes: "" }]));
  }
  const parser = PARSERS[language];
  const lines: Token[][] = [[]];
  highlightCode(
    text,
    parser.parse(text),
    tokenHighlighter,
    (piece, classes) => lines.at(-1)!.push({ text: piece, classes }),
    () => lines.push([]),
  );
  return lines;
}

/** The language of a block of Markdown code, by its fence: `typescript`, `ts`, `json`… */
export function languageOfFence(fence: string): FileLanguage {
  const name = fence.trim().toLowerCase();
  if (name === "typescript" || name === "ts") return "typescript";
  if (name === "tsx") return "tsx";
  if (name === "javascript" || name === "js") return "javascript";
  if (name === "jsx") return "jsx";
  if (name === "json") return "json";
  if (name === "yaml" || name === "yml") return "yaml";
  if (name === "markdown" || name === "md") return "markdown";
  if (name === "dockerfile" || name === "docker") return "dockerfile";
  if (name === "env" || name === "dotenv") return "env";
  if (name === "sql" || name === "postgresql") return "sql";
  return "text";
}
