// Renders a tree of files for a set of features: the paths of the others go, so do their blocks
// in shared files, their dependencies and the catalog entries no package uses any more.
import { dirname } from "node:path/posix";

import { ALL_FEATURES, type Feature } from "#scripts/features/manifest";

export type Tree = Map<string, Buffer>;

// `// feature:files` in code, `# feature:files` in YAML, Caddyfile, .env and shell,
// `<!-- feature:files -->` in Markdown and HTML, `{/* feature:files */}` in JSX; `end feature:`
// closes the block.
const MARKER =
  /^\s*(?:\/\/|#|<!--|\{\/\*)\s*(end )?feature:([a-z][a-z0-9-]*)\s*(?:-->|\*\/\})?\s*$/;

export function parseMarker(line: string) {
  const match = MARKER.exec(line);
  return match ? { end: match[1] !== undefined, name: match[2]! } : undefined;
}

/**
 * The text without the blocks of the features `keep` refuses, nested blocks included; the markers
 * of the others stay, for the next command. A removed block leaves no double blank line.
 */
export function stripBlocks(text: string, keep: (name: string) => boolean, where = "text") {
  const kept: string[] = [];
  const open: { name: string; line: number; drop: boolean }[] = [];
  let removed = false;
  for (const [index, line] of text.split("\n").entries()) {
    const marker = parseMarker(line);
    let drop = open.at(-1)?.drop ?? false;
    if (marker && !marker.end) {
      drop ||= !keep(marker.name);
      open.push({ name: marker.name, line: index + 1, drop });
    } else if (marker) {
      const block = open.pop();
      if (block?.name !== marker.name) {
        throw new Error(
          `${where}:${index + 1}: end feature:${marker.name} closes ${block ? `feature:${block.name}` : "nothing"}`,
        );
      }
      drop = block.drop;
    }
    if (drop) {
      removed = true;
      continue;
    }
    const blank = line.trim() === "";
    if (!(removed && blank && (kept.length === 0 || kept.at(-1)!.trim() === ""))) {
      kept.push(line);
    }
    removed = false;
  }
  const unclosed = open.at(-1);
  if (unclosed) {
    throw new Error(`${where}:${unclosed.line}: feature:${unclosed.name} is never closed`);
  }
  return kept.join("\n");
}

/** The features that own `path`, through it or one of its folders. */
export function ownersOf(path: string, features: Record<string, Feature> = ALL_FEATURES) {
  return Object.entries(features)
    .filter(([, feature]) =>
      feature.paths.some((owned) => path === owned || path.startsWith(`${owned}/`)),
    )
    .map(([name]) => name);
}

export function isText(content: Buffer) {
  return !content.subarray(0, 8000).includes(0);
}

const PACKAGE_JSON = /(^|\/)package\.json$/;

/** package.json without `names`, as JSON.stringify writes it, like oxfmt. */
function removeDependencies(text: string, names: string[]) {
  const pkg = JSON.parse(text) as Record<string, unknown>;
  let changed = false;
  for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const deps = pkg[field] as Record<string, string> | undefined;
    for (const name of names) {
      if (deps && name in deps) {
        delete deps[name];
        changed = true;
      }
    }
  }
  return changed ? `${JSON.stringify(pkg, null, 2)}\n` : text;
}

/** The packages that package.json files (generator templates included) take from the catalog. */
function catalogUses(tree: Tree) {
  const used = new Set<string>();
  for (const [path, content] of tree) {
    if (PACKAGE_JSON.test(path.replace(/\.hbs$/, ""))) {
      for (const match of content.toString("utf8").matchAll(/"([^"]+)":\s*"catalog:/g)) {
        used.add(match[1]!);
      }
    }
  }
  return used;
}

/** pnpm-workspace.yaml without the entries of its default catalog that `used` lacks. */
export function pruneCatalog(yaml: string, used: ReadonlySet<string>) {
  let inCatalog = false;
  return yaml
    .split("\n")
    .filter((line) => {
      // A comment, a marker included, is neither an entry nor a section.
      if (/^\s*#/.test(line)) {
        return true;
      }
      if (/^\S/.test(line)) {
        inCatalog = line === "catalog:";
        return true;
      }
      const name = inCatalog ? /^ {2}"?([^":\s][^":]*)"?:/.exec(line)?.[1] : undefined;
      return name === undefined || used.has(name);
    })
    .join("\n");
}

/** `tree` as a project with the `installed` features has it. */
export function renderTree(
  tree: Tree,
  installed: ReadonlySet<string>,
  features: Record<string, Feature> = ALL_FEATURES,
): Tree {
  const absent = Object.entries(features).filter(([name]) => !installed.has(name));
  const rendered: Tree = new Map();
  for (const [path, content] of tree) {
    if (!ownersOf(path, features).every((owner) => installed.has(owner))) {
      continue;
    }
    if (!isText(content)) {
      rendered.set(path, content);
      continue;
    }
    const keep = (name: string) => {
      if (!Object.hasOwn(features, name)) {
        throw new Error(`${path}: unknown feature: ${name}`);
      }
      return installed.has(name);
    };
    const decoded = content.toString("utf8");
    let text = stripBlocks(decoded, keep, path);
    if (PACKAGE_JSON.test(path)) {
      const folder = dirname(path);
      text = removeDependencies(
        text,
        absent.flatMap(([, feature]) => feature.dependencies[folder] ?? []),
      );
    }
    // Unchanged, its bytes: decoding a file in Latin-1 as UTF-8 would change them.
    rendered.set(path, text === decoded ? content : Buffer.from(text));
  }
  const workspace = rendered.get("pnpm-workspace.yaml");
  if (workspace) {
    rendered.set(
      "pnpm-workspace.yaml",
      Buffer.from(pruneCatalog(workspace.toString("utf8"), catalogUses(rendered))),
    );
  }
  return rendered;
}
