import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { Documents } from "@repo/definition";
import { format, type FormatConfig } from "oxfmt";

import type { GeneratedFile, Versions } from "./generate";
import { type BaseOptions, generateMonorepo } from "./monorepo";
import { compareText } from "./names";

/** What a generation leaves for the next one: kept by the platform, not in the project. */
export interface GenerationState {
  versions: Versions;
  /**
   * Every file it generated, as it generated it: the base of the next three-way merge. What the
   * project made of them since is the project's, and never comes back here. A file it could not
   * write keeps its previous base, or none: the project never took the new one.
   */
  files: Record<string, string>;
}

export interface MergeResult {
  /** Written, merged or removed. */
  changed: string[];
  /** What the project has to look at: conflict markers, or a change that was not applied. */
  conflicts: string[];
  /**
   * Generated but not written, because something of the project was in the way. It keeps its
   * previous base: a new file is written by the next generation once the way is clear, and a file
   * the project replaced stays removed, as any file it removed.
   */
  unwritten: string[];
}

/** A three-way merge of one file, by git: markers where both sides changed the same lines. */
function mergeFile(current: string, base: string, generated: string) {
  const folder = mkdtempSync(join(tmpdir(), "generation-merge-"));
  try {
    const files = { current, base, generated };
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(folder, name), content);
    }
    const merge = spawnSync(
      "git",
      ["merge-file", "-p", "-L", "project", "-L", "base", "-L", "generation"].concat(
        Object.keys(files),
      ),
      { cwd: folder, maxBuffer: 1 << 28, encoding: "utf8" },
    );
    // The exit status counts the conflicts, up to 127; an error gives 255.
    if (merge.status === null || merge.status > 127) {
      throw new Error(`git merge-file failed: ${merge.stderr}`);
    }
    return { content: merge.stdout, conflicts: merge.status > 0 };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** A folder of the project where a file goes, or a file where a folder goes. */
function inTheWay(project: string, path: string) {
  const file = join(project, path);
  if (existsSync(file) && statSync(file).isDirectory()) {
    return "a folder here where the generation has a file";
  }
  for (let parent = dirname(path); parent !== "."; parent = dirname(parent)) {
    const folder = join(project, parent);
    if (existsSync(folder) && !statSync(folder).isDirectory()) {
      return "a file here where the generation has a folder";
    }
  }
  return undefined;
}

function write(project: string, path: string, content: string) {
  const file = join(project, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/**
 * Brings a generation into the project, against `base`, what the previous one generated. A file
 * the project left as it was generated takes the new generation; a file it changed by hand gets
 * both changes, with conflict markers where they touch the same lines. A file the project removed
 * stays removed, and one no longer generated goes, unless the project changed it. Files the
 * generation never wrote are left alone. The rules of `pnpm features update` of the template.
 */
export function mergeGeneration(
  project: string,
  files: GeneratedFile[],
  base: Record<string, string> = {},
): MergeResult {
  const result: MergeResult = { changed: [], conflicts: [], unwritten: [] };
  const generated = new Map(files.map((file) => [file.path, file.content]));
  const read = (path: string) => {
    const file = join(project, path);
    return existsSync(file) && statSync(file).isFile() ? readFileSync(file, "utf8") : undefined;
  };

  // What is no longer generated goes first: a new file may take its place.
  for (const path of Object.keys(base).toSorted()) {
    const current = read(path);
    if (generated.has(path) || current === undefined) {
      continue;
    }
    if (current === base[path]) {
      rmSync(join(project, path));
      result.changed.push(path);
    } else {
      result.conflicts.push(`${path} (changed here, no longer generated)`);
    }
  }

  for (const [path, after] of [...generated].toSorted(([a], [b]) => compareText(a, b))) {
    const before = base[path];
    // Whatever the project made of it, the generation has nothing new for it.
    if (before === after) {
      continue;
    }
    const blocked = inTheWay(project, path);
    if (blocked) {
      result.conflicts.push(`${path} (${blocked})`);
      result.unwritten.push(path);
      continue;
    }
    const current = read(path);
    if (current === after) {
      continue;
    }
    if (current === undefined) {
      if (before === undefined) {
        write(project, path, after);
        result.changed.push(path);
      } else {
        result.conflicts.push(`${path} (removed here, changed by the generation)`);
      }
      continue;
    }
    if (current === before) {
      write(project, path, after);
      result.changed.push(path);
      continue;
    }
    const merged = mergeFile(current, before ?? "", after);
    write(project, path, merged.content);
    result.changed.push(path);
    if (merged.conflicts) {
      result.conflicts.push(path);
    }
  }
  return result;
}

const FORMATTED = /\.(ts|json|jsonc|md|ya?ml)$/;

/**
 * The files as the project's formatter leaves them, with the project's own configuration: the
 * project needs nothing installed for that. Code that does not parse, such as an expression of the
 * definition that is not TypeScript, is reported here.
 */
export async function formatFiles(files: GeneratedFile[]): Promise<GeneratedFile[]> {
  const config = files.find((file) => file.path === ".oxfmtrc.json");
  const {
    $schema: _schema,
    ignorePatterns: _ignored,
    ...options
  } = config
    ? (JSON.parse(config.content) as FormatConfig & { $schema?: string; ignorePatterns?: unknown })
    : {};
  return Promise.all(
    files.map(async (file) => {
      if (!FORMATTED.test(file.path)) {
        return file;
      }
      const { code, errors } = await format(file.path, file.content, options);
      if (errors.length > 0) {
        throw new Error(`${file.path} cannot be formatted: ${JSON.stringify(errors[0])}`);
      }
      return { ...file, content: code };
    }),
  );
}

/**
 * Generates the whole monorepo of a definition, formatted, and merges it into `project`, with
 * what the project changed by hand. Before writing anything, it throws a `DefinitionError` if the
 * definition cannot be generated, or an error naming the file whose code does not parse (an
 * expression of the definition that is not TypeScript). A missing or empty `project` is a new
 * one: it gets every file, whatever `previous` says. The state it gives is the base of the next
 * generation: keep it once the project has taken the result, conflicts included.
 */
export async function generateInto(
  project: string,
  documents: Documents,
  previous?: GenerationState,
  options?: BaseOptions,
): Promise<MergeResult & { state: GenerationState }> {
  const { files, versions } = generateMonorepo(documents, previous?.versions, options);
  const formatted = await formatFiles(files);
  // A project folder missing or empty kept nothing of the last generation: everything is
  // written again. The versions stay, for the runs under way.
  const isEmpty = !existsSync(project) || readdirSync(project).length === 0;
  const base = isEmpty ? undefined : previous?.files;
  const merge = mergeGeneration(project, formatted, base);
  // A file the project did not take keeps the base it had: see MergeResult.unwritten.
  const unwritten = new Set(merge.unwritten);
  const state = {
    versions,
    files: Object.fromEntries(
      formatted.flatMap((file): [string, string][] => {
        const content = unwritten.has(file.path) ? base?.[file.path] : file.content;
        return content === undefined ? [] : [[file.path, content]];
      }),
    ),
  };
  return { ...merge, state };
}
