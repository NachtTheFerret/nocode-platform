import { resolveImport } from "./places";
import { findAll, Source } from "./syntax";

// What a move of a file changes in the imports of the project (F-deplacer): a file that imports
// it names it at its new place, and the file moved names what it imports from its new place. An
// import is read as the project's conventions resolve it ({@link resolveImport}), and written
// again the way it was: relative stays relative, `#src/…` stays `#src/…` while the file is in
// the same application or package, else `@repo/<name>/…` for a package, else relative. Only
// what the conventions resolve changes: a package of npm, an alias of another kind, a `require`
// or a module named by a variable stay as they are.

/** A file moved, or renamed: from its old path to its new one. */
export interface FileMove {
  from: string;
  to: string;
}

/** The extensions an import leaves out: TypeScript finds the file without them. */
export const SCRIPT = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

/** Where the module of an import is written: `import … from`, `export … from`, `import(…)`. */
const NAMES_A_MODULE = new Set(["ImportDeclaration", "ExportDeclaration", "DynamicImport"]);

const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The application or the package of a path: `apps/api`, `packages/db`. */
const rootOf = (path: string) => /^((?:apps|packages)\/[^/]+)\//.exec(path)?.[1];

/** A path seen from a folder, as a relative import writes it: `./a`, `../b/c`. */
export function relativeTo(folder: string, target: string) {
  const from = folder === "" ? [] : folder.split("/");
  const to = target.split("/");
  let common = 0;
  // The last part of the target is its name: it stays, whatever the folder holds.
  while (common < from.length && common < to.length - 1 && from[common] === to[common]) {
    common += 1;
  }
  const rest = to.slice(common).join("/");
  const up = from.length - common;
  return up === 0 ? `./${rest}` : `${"../".repeat(up)}${rest}`;
}

/**
 * The module that names `target` (a path as an import resolves it) from `importer`: relative, or,
 * for an import written by the conventions, `#src/…` in the importer's application or package,
 * else `@repo/<name>/…` in a package; relative when neither reaches it.
 */
function moduleOf(importer: string, target: string, byConvention: boolean) {
  if (byConvention) {
    const root = rootOf(importer);
    if (root !== undefined && target.startsWith(`${root}/src/`)) {
      return `#src/${target.slice(root.length + "/src/".length)}`;
    }
    const inPackage = /^packages\/([^/]+)\/src\/(.+)$/.exec(target);
    if (inPackage) return `@repo/${inPackage[1]}/${inPackage[2]}`;
  }
  return relativeTo(folderOf(importer), target);
}

const byConvention = (module: string) => !module.startsWith("./") && !module.startsWith("../");

/**
 * How an import names the file moved, from what it resolves to: the path itself (`./styles.css`),
 * the path without its extension (`./orders.workflow`), or its folder, for an `index` file. The
 * path at its new place, named the same way; none when the import names another file.
 */
function movedTarget(target: string, { from, to }: FileMove) {
  const bare = (path: string) => (SCRIPT.test(path) ? path.replace(SCRIPT, "") : path);
  if (target === from) return to;
  if (!SCRIPT.test(from)) return undefined;
  if (target === bare(from)) return bare(to);
  if (nameOf(bare(from)) === "index" && target === folderOf(from)) {
    return nameOf(bare(to)) === "index" ? folderOf(to) : bare(to);
  }
  return undefined;
}

/**
 * Whether an import that resolves to `target` names the file at `path`: the path itself, without
 * its extension, or its folder for an `index` file. A file deleted is named so too.
 */
export const namesFile = (target: string, path: string) =>
  movedTarget(target, { from: path, to: path }) !== undefined;

/** The module written again in the quotes it had, or in double quotes when they would not hold it. */
function written(module: string, quote: string) {
  return quote === "'" && !/['\\\n]/.test(module) ? `'${module}'` : JSON.stringify(module);
}

/**
 * The text of a file once `move` is done, with what it imports named from where things are then:
 * a file that imports the file moved names its new place; the file moved (`path` is `move.from`)
 * names what it imports from its new place. How many imports changed, 0 when none did, and the
 * text then as it was.
 */
export function importsAfterMove(path: string, text: string, move: FileMove) {
  const source = new Source(text);
  const strings = findAll(
    source.top,
    (node) => node.name === "String" && NAMES_A_MODULE.has(node.parent?.name ?? ""),
  );
  const moved = path === move.from;
  const edits: { from: number; to: number; insert: string }[] = [];
  for (const node of strings) {
    const module = source.cooked(node);
    if (module === undefined) continue;
    const target = resolveImport(path, module);
    if (target === undefined) continue;
    let next: string | undefined;
    if (moved) {
      // Its own imports: a relative one is seen from its new folder, and one by the conventions
      // as long as it stays in the same application or package. An import of itself follows it.
      const self = movedTarget(target, move);
      const now = self ?? target;
      next =
        !byConvention(module) || rootOf(move.to) !== rootOf(move.from) || self !== undefined
          ? moduleOf(move.to, now, byConvention(module))
          : undefined;
    } else {
      const now = movedTarget(target, move);
      next = now === undefined ? undefined : moduleOf(path, now, byConvention(module));
    }
    if (next !== undefined && next !== module) {
      edits.push({ from: node.from, to: node.to, insert: written(next, text[node.from]!) });
    }
  }
  let result = text;
  for (const edit of edits.toReversed()) {
    result = result.slice(0, edit.from) + edit.insert + result.slice(edit.to);
  }
  return { text: result, rewritten: edits.length };
}

/**
 * The places the imports of a file resolve to, each once, as {@link namesFile} compares them with
 * a file: what a module of npm or an alias of another kind names is not one.
 */
export function importTargets(path: string, text: string) {
  const source = new Source(text);
  const targets = findAll(
    source.top,
    (node) => node.name === "String" && NAMES_A_MODULE.has(node.parent?.name ?? ""),
  ).flatMap((node) => {
    const module = source.cooked(node);
    return (module === undefined ? undefined : resolveImport(path, module)) ?? [];
  });
  return [...new Set(targets)];
}

/** Whether the file at `path` is code whose imports {@link importsAfterMove} reads. */
export const readsImports = (path: string) => SCRIPT.test(path);

/** A text as a regular expression reads it as it is. */
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A regular expression of JavaScript, as its source, for the quoted modules that may name the
 * file at `path`: a string that ends with its name, with or without its extension, or, an
 * `index` file, with its folder's name. A search of the project for it finds every line that
 * may import the file; {@link importsAfterMove} then says which do.
 */
export function importPattern(path: string) {
  return patternOf(endsOf(path));
}

/** The names a quoted module may end with to name the file at `path`, for a regular expression. */
function endsOf(path: string) {
  const name = nameOf(path);
  const bare = SCRIPT.test(name) ? name.replace(SCRIPT, "") : name;
  const folder = nameOf(folderOf(path));
  const names = bare === "index" && folder !== "" ? [name, bare, folder] : [name, bare];
  return [...new Set(names)].map(escaped);
}

const patternOf = (ends: readonly string[]) => `["'](?:[^"'\\n]*/)?(?:${ends.join("|")})["']`;

/**
 * {@link importPattern} of several files, in as few expressions as fit in `longest` characters
 * each: a whole folder is searched for in a few searches, not one for each of its files. A name
 * longer than that makes an expression of its own.
 */
export function importPatterns(paths: readonly string[], longest: number) {
  const patterns: string[] = [];
  let ends: string[] = [];
  for (const end of new Set(paths.flatMap(endsOf))) {
    if (ends.length > 0 && patternOf([...ends, end]).length > longest) {
      patterns.push(patternOf(ends));
      ends = [];
    }
    ends.push(end);
  }
  return ends.length > 0 ? [...patterns, patternOf(ends)] : patterns;
}
