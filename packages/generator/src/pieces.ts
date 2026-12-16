/**
 * What a project holds besides its core (ADR 0025): a piece comes with the first part that needs
 * it. `api`: an application, its admin module, `pnpm bootstrap`. `database`: `packages/db` and
 * Postgres. `engine`: the durable workflows and Valkey.
 */
export type Piece = "api" | "database" | "engine";

export const ALL_PIECES: ReadonlySet<Piece> = new Set<Piece>(["api", "database", "engine"]);

/** What each piece cannot do without: the engine writes its runs, and an API runs them. */
const NEEDS: Record<Piece, readonly Piece[]> = {
  // The admin module and the health of the model read the database and the engine: until they are
  // split, an API brings both (ADR 0025, first stage).
  api: ["database", "engine"],
  database: [],
  engine: ["api", "database"],
};

/** The pieces asked for, and those they bring. */
export function withNeeds(pieces: Iterable<Piece>): ReadonlySet<Piece> {
  const all = new Set<Piece>();
  const add = (piece: Piece) => {
    if (all.has(piece)) {
      return;
    }
    all.add(piece);
    NEEDS[piece].forEach(add);
  };
  for (const piece of pieces) {
    add(piece);
  }
  return all;
}

/**
 * The folders and files of the base that come with a piece, or with any of several. Every other
 * path is the core's: a new one at the root of the base is in every project unless listed here.
 */
const PATHS: readonly [path: string, owners: readonly Piece[]][] = [
  [".dockerignore", ["api"]],
  ["apps", ["api"]],
  ["docker", ["database"]],
  ["packages/db", ["database"]],
  ["packages/env", ["api", "database"]],
  ["packages/logger", ["api"]],
  ["packages/queue", ["engine"]],
  ["packages/workflow", ["engine"]],
  ["scripts", ["api", "database"]],
  ["tooling/rspack-config", ["api"]],
  ["tooling/vitest-config", ["api", "database"]],
];

/** Whether a project with `pieces` has the file `path` of the base. */
export function hasPath(path: string, pieces: ReadonlySet<Piece>) {
  const owned = PATHS.find(([owner]) => path === owner || path.startsWith(`${owner}/`));
  return owned === undefined || owned[1].some((piece) => pieces.has(piece));
}

/**
 * The share of a piece in a file that several have: `piece:engine` and `end piece:engine`, each in
 * a comment of its own line. `piece:api|database` is for a project with either, `piece:!engine` for
 * one without it. What is written never holds these lines.
 */
const MARKER = /^\s*(?:\/\/|#|<!--)\s*(end )?piece:([a-z|!]+)\s*(?:-->)?\s*$/;

function holds(condition: string, pieces: ReadonlySet<Piece>, where: string) {
  return condition.split("|").some((term) => {
    const name = term.replace(/^!/, "");
    if (!ALL_PIECES.has(name as Piece)) {
      throw new Error(`${where}: no piece is named ${name}`);
    }
    return pieces.has(name as Piece) !== term.startsWith("!");
  });
}

/** The text of a file of the base for a project with `pieces`, without the markers. */
export function sharesOf(text: string, pieces: ReadonlySet<Piece>, path: string) {
  if (!text.includes("piece:")) {
    return text;
  }
  const kept: string[] = [];
  const open: { condition: string; line: number; drop: boolean }[] = [];
  let removed = false;
  for (const [index, line] of text.split("\n").entries()) {
    const marker = MARKER.exec(line);
    const where = `${path}:${index + 1}`;
    if (marker) {
      const [, end, condition] = marker;
      if (end === undefined) {
        const drop = (open.at(-1)?.drop ?? false) || !holds(condition!, pieces, where);
        open.push({ condition: condition!, line: index + 1, drop });
      } else if (open.pop()?.condition !== condition) {
        throw new Error(`${where}: end piece:${condition} closes another block`);
      }
      removed = true;
      continue;
    }
    if (open.at(-1)?.drop) {
      continue;
    }
    // A block that goes, or its markers, leaves no double blank line.
    const blank = line.trim() === "";
    if (!(removed && blank && (kept.length === 0 || kept.at(-1)!.trim() === ""))) {
      kept.push(line);
    }
    removed = false;
  }
  const unclosed = open.at(-1);
  if (unclosed) {
    throw new Error(`${path}:${unclosed.line}: piece:${unclosed.condition} is never closed`);
  }
  return kept.join("\n");
}

type Json = Record<string, unknown>;

const without = (record: unknown, names: readonly string[]) =>
  Object.fromEntries(Object.entries(record as Json).filter(([name]) => !names.includes(name)));

/** What JSON, which takes no comments, says of a piece the project lacks. */
const JSON_SHARES: Record<string, (content: Json, pieces: ReadonlySet<Piece>) => Json> = {
  "package.json": (root, pieces) => {
    const scripts = root.scripts as Record<string, string>;
    const bootstrap = hasPath("scripts/bootstrap.ts", pieces);
    return {
      ...root,
      scripts: {
        ...without(scripts, [
          ...(bootstrap ? [] : ["bootstrap"]),
          ...(pieces.has("api") ? [] : ["dev"]),
          ...(pieces.has("database") ? [] : ["infra:down", "infra:up"]),
        ]),
        // oxlint fails on a folder that is not there.
        ...(bootstrap ? {} : { lint: scripts.lint!.replace(/ scripts$/, "") }),
      },
    };
  },
  "turbo.json": (turbo, pieces) => ({
    ...(pieces.has("database") ? turbo : without(turbo, ["globalDependencies"])),
    tasks: without(turbo.tasks, pieces.has("api") ? [] : ["openapi", "dev"]),
  }),
  "packages/db/package.json": (db, pieces) => ({
    ...db,
    dependencies: without(db.dependencies, pieces.has("engine") ? [] : ["@repo/workflow"]),
  }),
};

/** The packages the package.json files of a project take from the catalog. */
function catalogUses(files: readonly { path: string; content: string }[]) {
  return new Set(
    files
      .filter(({ path }) => /(^|\/)package\.json$/.test(path))
      .flatMap(({ content }) =>
        [...content.matchAll(/"([^"]+)":\s*"catalog:/g)].map((match) => match[1]!),
      ),
  );
}

/** pnpm-workspace.yaml without the versions of the packages no package uses. */
function pruneCatalog(yaml: string, used: ReadonlySet<string>) {
  let inCatalog = false;
  return yaml
    .split("\n")
    .filter((line) => {
      if (/^\S/.test(line)) {
        inCatalog = line === "catalog:";
        return true;
      }
      const name = inCatalog ? /^ {2}"?([^":\s][^":]*)"?:/.exec(line)?.[1] : undefined;
      return name === undefined || used.has(name);
    })
    .join("\n");
}

/** The files of the base as a project with `pieces` has them. */
export function filesWith<File extends { path: string; content: string }>(
  files: readonly File[],
  pieces: ReadonlySet<Piece>,
): File[] {
  const mine = files.map((file) => {
    const share = pieces.size === ALL_PIECES.size ? undefined : JSON_SHARES[file.path];
    const content = share
      ? `${JSON.stringify(share(JSON.parse(file.content) as Json, pieces), null, 2)}\n`
      : sharesOf(file.content, pieces, file.path);
    return { ...file, content };
  });
  const used = catalogUses(mine);
  return mine.map((file) =>
    file.path === "pnpm-workspace.yaml"
      ? { ...file, content: pruneCatalog(file.content, used) }
      : file,
  );
}
