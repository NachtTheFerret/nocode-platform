// The files of a repository as the editor reads them: their language, why one is read only,
// their names and folders. Paths are relative to the root of the repository, with `/`.

export type FileLanguage =
  | "typescript"
  | "tsx"
  | "javascript"
  | "jsx"
  | "json"
  | "yaml"
  | "markdown"
  | "env"
  | "dockerfile"
  | "sql"
  | "csv"
  | "text";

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
  ["yaml", "yaml"],
  ["yml", "yaml"],
  ["md", "markdown"],
  ["markdown", "markdown"],
  ["csv", "csv"],
  ["sql", "sql"],
]);

/**
 * By name, for the files whose extension does not say their language: a Dockerfile
 * (`Dockerfile.dev`, `api.dockerfile`), a file of environment variables (`.env.example`).
 */
const NAMED: [RegExp, FileLanguage][] = [
  [/^(Dockerfile|Containerfile)(\..+)?$|.\.dockerfile$/i, "dockerfile"],
  [/^\.env(\..+)?$|.\.env$/, "env"],
];

/** The language of a file, by its name or its extension: plain text for the others. */
export function languageOf(path: string): FileLanguage {
  const name = fileName(path);
  const named = NAMED.find(([pattern]) => pattern.test(name));
  if (named) return named[1];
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
  yaml: "YAML",
  markdown: "Markdown",
  env: "Variables d'environnement",
  dockerfile: "Dockerfile",
  sql: "SQL",
  csv: "CSV",
  text: "Texte",
};

/** Files a tool writes, by name, which the editor opens read only, and why. */
const WRITTEN_BY = new Map([["pnpm-lock.yaml", "ce fichier est écrit par pnpm"]]);

/**
 * Files a tool generates, by path (ADR 0019): drizzle-kit's snapshots and journal, which it reads
 * back to write the next migration, the routes of TanStack Router, the client orval writes. A
 * migration's SQL is not one of them: it is fixed while no environment applied it (J33).
 */
const GENERATED: [RegExp, string][] = [
  [/(^|\/)migrations\/[^/]+\/(snapshot|_journal)\.json$/, "ce fichier est écrit par drizzle-kit"],
  [/(^|\/)routeTree\.gen\.ts$/, "ce fichier est écrit par TanStack Router"],
  [/(^|\/)src\/api\/generated\//, "ce fichier est écrit par orval"],
];

/** Why a file opens read only, or undefined when it can be changed. */
export function readOnlyReason(path: string, type: "file" | "symlink" = "file") {
  if (type === "symlink") return "c'est un lien symbolique";
  return WRITTEN_BY.get(fileName(path)) ?? GENERATED.find(([pattern]) => pattern.test(path))?.[1];
}

/** A migration as drizzle-kit writes it: a folder of its own in a `migrations` folder. */
const MIGRATION = /(^|\/)migrations\/[^/]+\/migration\.sql$/;

/**
 * What the editor says above a migration: drizzle-kit wrote it, each deploy applies it, and once an
 * environment applied it, a change reaches none of them. It opened as plain text without a word,
 * and a migration that failed had to be rewritten by hand (test of 2026-12-14, J33).
 */
export function migrationNote(path: string) {
  return MIGRATION.test(path)
    ? "Migration écrite par drizzle-kit au commit qui a changé les tables, et appliquée à chaque déploiement. Corrigez-la tant qu'aucun environnement ne l'a appliquée (une migration en échec ne l'est pas) ; ensuite, ne la modifiez plus : écrivez-en une nouvelle."
    : undefined;
}

/**
 * The configuration at the root that a reader of the project seldom opens, by name: what the
 * explorer greys or hides (P14 of the big test), with the folders below.
 */
const SECONDARY_AT_ROOT =
  /^(turbo\.json|pnpm-workspace\.yaml|pnpm-lock\.yaml|tsconfig.*\.json|\.oxfmtrc\.json|oxlint\.config\.ts|lefthook\.yml|\.gitignore|\.npmrc)$/;

/** The folders at the root whose whole content is secondary: the tooling of the monorepo. */
const SECONDARY_FOLDERS = new Set(["tooling", "docker", "scripts"]);

/**
 * Whether a file or a folder is secondary: the configuration at the root, the folders of the
 * tooling, the migrations a tool writes, and the declarations (`.d.ts`). The same file deeper in an
 * app (`apps/api/tsconfig.json`) is the app's own, and is not.
 */
export function isSecondary(path: string) {
  const parts = path.split("/");
  if (parts.length === 1 && SECONDARY_AT_ROOT.test(path)) return true;
  if (SECONDARY_FOLDERS.has(parts[0]!) || parts.includes("migrations")) return true;
  return /\.d\.[cm]?ts$/.test(path);
}

/** Whether a file is Markdown (a README, a document), which shows beside its preview. */
export function isMarkdown(path: string) {
  return /\.(md|markdown)$/i.test(path);
}

/**
 * The images the console draws, by extension, as the API serves them (its `IMAGE_TYPES`): an SVG
 * is text, which opens in the editor.
 */
const IMAGE_TYPES = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["avif", "image/avif"],
  ["bmp", "image/bmp"],
  ["ico", "image/x-icon"],
]);

/** The type of an image the console draws, by its extension; undefined for any other file. */
export function imageTypeOf(path: string) {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? undefined : IMAGE_TYPES.get(name.slice(dot + 1).toLowerCase());
}

/** Whether a binary file is an image the console draws. */
export function isImage(path: string) {
  return imageTypeOf(path) !== undefined;
}

/** The format of a file by its extension, as its header says it: « PNG », « ZIP ». */
export function formatOf(path: string) {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : undefined;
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
