// The files of a repository as the editor reads them: their language, why one is read only,
// their names and folders. Paths are relative to the root of the repository, with `/`.

export type FileLanguage = "typescript" | "tsx" | "javascript" | "jsx" | "json" | "text";

/** By extension: a Map, where `constructor` is an extension like any other, not a property. */
const LANGUAGES = new Map<string, FileLanguage>([
  ["ts", "typescript"],
  ["mts", "typescript"],
  ["cts", "typescript"],
  ["tsx", "tsx"],
  ["js", "javascript"],
  ["mjs", "javascript"],
  ["cjs", "javascript"],
  ["jsx", "jsx"],
  ["json", "json"],
  ["jsonc", "json"],
]);

/** The language of a file, by its extension: plain text for the others. */
export function languageOf(path: string): FileLanguage {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "text" : (LANGUAGES.get(name.slice(dot + 1).toLowerCase()) ?? "text");
}

/** How the status bar names a language. */
export const LANGUAGE_NAMES: Record<FileLanguage, string> = {
  typescript: "TypeScript",
  tsx: "TypeScript (JSX)",
  javascript: "JavaScript",
  jsx: "JavaScript (JSX)",
  json: "JSON",
  text: "Texte",
};

/** Files a tool writes, by name, which the editor opens read only, and why. */
const WRITTEN_BY = new Map([["pnpm-lock.yaml", "ce fichier est écrit par pnpm"]]);

/** Why a file opens read only, or undefined when it can be changed. */
export function readOnlyReason(path: string, type: "file" | "symlink" = "file") {
  if (type === "symlink") return "c'est un lien symbolique";
  return WRITTEN_BY.get(fileName(path));
}

export function fileName(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** The folder of a path, `""` at the root. */
export function folderOf(path: string) {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

/** The folders that hold a path, from the root down: `a/b/c.ts` → `a`, `a/b`. */
export function foldersAbove(path: string) {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

/** The line endings of a text: what the status bar says of it. */
export function lineEndings(text: string) {
  return text.includes("\r\n") ? "CRLF" : "LF";
}
