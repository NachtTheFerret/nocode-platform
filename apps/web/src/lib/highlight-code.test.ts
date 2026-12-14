import { describe, expect, it } from "vitest";

import { styleOf, TOKEN_STYLES } from "#src/lib/code-tokens";
import type { FileLanguage } from "#src/lib/files";
import { highlightLines, languageOfFence } from "#src/lib/highlight-code";

/** The style of the first piece of a text with this text, as the diff of « Changements » draws it. */
function styleIn(text: string, language: FileLanguage, piece: string) {
  const token = highlightLines(text, language)
    .flat()
    // A piece may carry the spaces around it.
    .find((candidate) => candidate.text.trim() === piece);
  if (token === undefined) throw new Error(`No piece « ${piece} » in the text`);
  return styleOf(token.classes);
}

describe("the colours of the files that are not code (lot 6)", () => {
  it("colours a YAML file: its keys, its quoted strings, its comments", () => {
    const text = 'services:\n  db:\n    image: "postgres:18"\n    # the port of the host\n';
    expect(styleIn(text, "yaml", "services")).toEqual(TOKEN_STYLES.key);
    expect(styleIn(text, "yaml", "image")).toEqual(TOKEN_STYLES.key);
    expect(styleIn(text, "yaml", '"postgres:18"')).toEqual(TOKEN_STYLES.string);
    expect(styleIn(text, "yaml", "# the port of the host")).toEqual(TOKEN_STYLES.comment);
  });

  it("colours an environment file: its names, its values, its comments", () => {
    const text = [
      "# Postgres",
      "DATABASE_URL=postgres://localhost:5432/shop?ssl=true",
      "export PORT=3000 # in dev",
      'NAME="La boutique # 1"',
      "",
    ].join("\n");
    expect(styleIn(text, "env", "# Postgres")).toEqual(TOKEN_STYLES.comment);
    expect(styleIn(text, "env", "DATABASE_URL")).toEqual(TOKEN_STYLES.key);
    // A value whole, its « : » and « = » with it.
    expect(styleIn(text, "env", "postgres://localhost:5432/shop?ssl=true")).toEqual(
      TOKEN_STYLES.string,
    );
    expect(styleIn(text, "env", "export")).toEqual(TOKEN_STYLES.literal);
    expect(styleIn(text, "env", "PORT")).toEqual(TOKEN_STYLES.key);
    expect(styleIn(text, "env", "3000")).toEqual(TOKEN_STYLES.string);
    expect(styleIn(text, "env", "# in dev")).toEqual(TOKEN_STYLES.comment);
    // A « # » between quotes is the value's.
    expect(styleIn(text, "env", '"La boutique # 1"')).toEqual(TOKEN_STYLES.string);
  });

  it("colours a Dockerfile: its instructions, its strings, its comments", () => {
    const text = '# The API\nFROM node:24-alpine\nCMD ["node", "dist/main.js"]\n';
    expect(styleIn(text, "dockerfile", "# The API")).toEqual(TOKEN_STYLES.comment);
    expect(styleIn(text, "dockerfile", "FROM")).toEqual(TOKEN_STYLES.literal);
    expect(styleIn(text, "dockerfile", "CMD")).toEqual(TOKEN_STYLES.literal);
    expect(styleIn(text, "dockerfile", '"node"')).toEqual(TOKEN_STYLES.string);
  });

  it("colours a migration: its keywords, its strings, its comments (test of 2026-12-14, J33)", () => {
    const text =
      '-- reference\nALTER TABLE "chantiers" ADD COLUMN "reference" text DEFAULT \'C-0001\' NOT NULL;\n';
    expect(styleIn(text, "sql", "-- reference")).toEqual(TOKEN_STYLES.comment);
    expect(styleIn(text, "sql", "ALTER")).toEqual(TOKEN_STYLES.literal);
    expect(styleIn(text, "sql", "NOT")).toEqual(TOKEN_STYLES.literal);
    expect(styleIn(text, "sql", "'C-0001'")).toEqual(TOKEN_STYLES.string);
  });

  it("draws a Markdown file's headings, emphasis, code and links", () => {
    const text =
      "# Boutique\n\nUne **API** et `pnpm dev`, *vite*, [la doc](https://example.com).\n";
    expect(styleIn(text, "markdown", "Boutique")).toEqual(TOKEN_STYLES.heading);
    expect(styleIn(text, "markdown", "#")).toEqual(TOKEN_STYLES.punctuation);
    expect(styleIn(text, "markdown", "API")).toEqual(TOKEN_STYLES.strong);
    expect(styleIn(text, "markdown", "vite")).toEqual(TOKEN_STYLES.emphasis);
    expect(styleIn(text, "markdown", "pnpm dev")).toEqual(TOKEN_STYLES.number);
    expect(styleIn(text, "markdown", "https://example.com")).toEqual(TOKEN_STYLES.link);
  });

  it("reads these languages from the fence of a block of code", () => {
    expect(languageOfFence("yaml")).toBe("yaml");
    expect(languageOfFence("yml")).toBe("yaml");
    expect(languageOfFence("Dockerfile")).toBe("dockerfile");
    expect(languageOfFence("dotenv")).toBe("env");
    expect(languageOfFence("md")).toBe("markdown");
    expect(languageOfFence("sql")).toBe("sql");
    expect(languageOfFence("postgresql")).toBe("sql");
  });
});
