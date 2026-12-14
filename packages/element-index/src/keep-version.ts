import { compareVersions } from "./compare-versions";
import type { WrittenFile } from "./create-workflow";
import { syncImports } from "./edit-imports";
import { addToModule, aliasOf, edited, moduleIn } from "./edit-module";
import { Refusal } from "./edit-writer";
import { readFile } from "./read-file";
import type { IndexedWorkflow, Problem } from "./types";

/** A kept version of a workflow: `ship-order.v1.workflow.ts`. Never versioned itself. */
export const KEPT_VERSION = /\.v(\d+)\.workflow\.ts$/;

/** What committing a breaking change to a durable workflow writes with it (ADR 0022, item 1). */
export interface KeptVersion {
  slug: string;
  /** The number the old code keeps, and the one the new code takes. */
  kept: number;
  version: number;
  /** Why it breaks the runs under way, in words: « étape label supprimée ». */
  reasons: string[];
  /** Where the old code goes: `ship-order.v1.workflow.ts`. */
  keptPath: string;
  /** The old code kept, the new code with its new number, and the module with both. */
  files: WrittenFile[];
}

/** The workflow a file declares, alone in it. */
function workflowIn(path: string, text: string): IndexedWorkflow | undefined {
  const elements = readFile(path, text).elements;
  const [element] = elements;
  return elements.length === 1 && element?.kind === "workflow" ? element : undefined;
}

/** The new code, with the number of its version given in its decorator. */
function withVersion(text: string, version: number) {
  // One workflow in the file: its decorator is the only one.
  const start = text.indexOf("@Workflow(");
  if (start === -1) {
    throw new Refusal("Le décorateur @Workflow est introuvable : changez la version à la main.");
  }
  // The decorator alone, up to its class: a `version` elsewhere in the file is not its own.
  const classAt = text.slice(start).search(/\bclass\s/);
  const stop = classAt === -1 ? text.length : start + classAt;
  const head = text.slice(0, start);
  const decorator = text.slice(start, stop);
  const tail = text.slice(stop);
  const written = /(\bversion\s*:\s*)\d+/;
  if (written.test(decorator)) {
    return head + decorator.replace(written, `$1${version}`) + tail;
  }
  // No number written: the slug comes first in what the tool writes, the version after it.
  const slug = /^([ \t]*)(slug\s*:\s*(["'])[^"'\n]*\3\s*,)[ \t]*$/m;
  if (slug.test(decorator)) {
    return head + decorator.replace(slug, `$1$2\n$1version: ${version},`) + tail;
  }
  const inline = /(\bslug\s*:\s*(["'])[^"'\n]*\2\s*,)/;
  if (!inline.test(decorator)) {
    throw new Refusal(
      "Le slug du workflow n'est pas écrit tel quel : changez la version à la main.",
    );
  }
  return head + decorator.replace(inline, `$1 version: ${version},`) + tail;
}

/**
 * The code of version `version` of the workflow in `path`, kept in `keptPath` with its class
 * renamed (`ShipOrderWorkflowV1`), and `module` listing that class: the kept file, then the
 * module. Throws a Refusal for a workflow that is no `@Workflow` class, or out of an application.
 */
function keptCopy(
  path: string,
  text: string,
  version: number,
  keptPath: string,
  module: { path: string; text: string },
): [WrittenFile, WrittenFile] {
  const workflow = workflowIn(path, text);
  const className = workflow?.declaredAs;
  if (workflow?.form !== "decorator" || !className) {
    throw new Refusal(
      `${path} n'est pas une classe @Workflow : gardez l'ancienne version à la main.`,
    );
  }
  const keptAlias = aliasOf(keptPath);
  if (keptAlias === undefined) throw new Refusal(`${path} n'est pas dans une application.`);
  // A kept version brought back is already the copy: its class named so, its text as it was.
  const copy = KEPT_VERSION.exec(path)?.[1] === String(version);
  const keptClass = copy ? className : `${className}V${version}`;
  // The class renamed wherever its file names it: its declaration, and its own references.
  const keptText = copy ? text : text.replace(new RegExp(`\\b${className}\\b`, "g"), keptClass);
  let [moduleText] = edited(module.path, module.text, (writer) => {
    moduleIn(writer);
    syncImports(writer, [], [keptClass], keptAlias);
  });
  [moduleText] = edited(module.path, moduleText, (writer) =>
    addToModule(writer, moduleIn(writer), "providers", keptClass),
  );
  return [
    { path: keptPath, text: keptText, added: true },
    { path: module.path, text: moduleText, added: false },
  ];
}

/**
 * Whether committing `after` over `before` raises the version of a durable workflow, and why:
 * what the commit window says before it writes anything. None when the change is compatible,
 * when the new code took a higher number already, or for a kept version, which never changes.
 */
export function versionRaise({
  path,
  before,
  after,
}: {
  path: string;
  before: string;
  after: string;
}): Omit<KeptVersion, "files"> | undefined {
  if (KEPT_VERSION.test(path) || !path.endsWith(".workflow.ts")) return undefined;
  const old = workflowIn(path, before);
  const now = workflowIn(path, after);
  if (!old || !now || now.version > old.version) return undefined;
  const change = compareVersions(old, now);
  if (!change.breaking) return undefined;
  return {
    slug: old.slug ?? now.slug ?? old.declaredAs ?? path,
    kept: old.version,
    version: old.version + 1,
    reasons: change.reasons,
    keptPath: path.replace(/\.workflow\.ts$/, `.v${old.version}.workflow.ts`),
  };
}

/**
 * For a breaking change to a durable workflow, what the commit writes with it: the old code
 * kept beside it under its own number, in `<slug>.v<N>.workflow.ts` with its class renamed
 * (`ShipOrderWorkflowV1`) and listed in the same module, and the new code one number up. None
 * when the change is compatible, when the new code took a higher number already, or for a kept
 * version, which never changes version.
 */
export function keepVersion({
  path,
  before,
  after,
  module,
}: {
  path: string;
  before: string;
  after: string;
  /** The module that lists the workflow, as it will be committed. */
  module: { path: string; text: string };
}): KeptVersion | { refused: string } | undefined {
  const raise = versionRaise({ path, before, after });
  if (!raise) return undefined;
  try {
    const [kept, listed] = keptCopy(path, before, raise.kept, raise.keptPath, module);
    return {
      ...raise,
      files: [kept, { path, text: withVersion(after, raise.version), added: false }, listed],
    };
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
}

/**
 * The code of a version as a commit outside the tool left it (ADR 0022, item 2): an error when it
 * breaks the runs of its version against the commit where that version started, the oldest of
 * `history` before another version or the file's absence. `history` is the file at the commits
 * that changed it, the newest first, its text null where it was deleted. The tool's own commits
 * raise the version and never get here.
 */
export function breakingWithoutVersion(
  path: string,
  text: string,
  history: readonly { commit: string; text: string | null }[],
): Problem | undefined {
  if (KEPT_VERSION.test(path) || !path.endsWith(".workflow.ts")) return undefined;
  const now = workflowIn(path, text);
  if (!now) return undefined;
  const version: { commit: string; text: string }[] = [];
  for (const entry of history) {
    if (entry.text === null || workflowIn(path, entry.text)?.version !== now.version) break;
    version.push({ commit: entry.commit, text: entry.text });
  }
  const started = version.at(-1);
  if (!started) return undefined;
  const raise = versionRaise({ path, before: started.text, after: text });
  if (!raise) return undefined;
  // The code to keep: the newest the version's runs can be on, still compatible with where it
  // started. A run started after a step added at the end runs that step too.
  const kept =
    version.find((entry) => !versionRaise({ path, before: started.text, after: entry.text })) ??
    started;
  return {
    severity: "error",
    code: "breaking-without-version",
    message: `Changement cassant sans nouvelle version : ${raise.reasons.join(", ")} depuis le commit ${started.commit.slice(0, 7)}, où la version ${raise.kept} a commencé. Les runs démarrés avant ne retrouveraient plus leurs étapes : gardez l'ancien code dans ${raise.keptPath.slice(raise.keptPath.lastIndexOf("/") + 1)} et passez à la version ${raise.version}.`,
    path,
    at: now.at,
    since: kept.commit,
  };
}

/**
 * The code of version `version` of a workflow as a commit had it, in `path`, written back for
 * the runs it blocks (ADR 0022): kept in `<slug>.v<N>.workflow.ts` beside the workflow, its
 * class renamed unless it was the kept copy already, and listed in `module` again.
 */
export function restoreVersion({
  path,
  text,
  version,
  module,
}: {
  path: string;
  text: string;
  version: number;
  /** The module that lists the workflow now, as it will be committed. */
  module: { path: string; text: string };
}): { keptPath: string; files: WrittenFile[] } | { refused: string } {
  if (workflowIn(path, text)?.version !== version) {
    return { refused: `${path} ne déclare pas la version ${version} de ce workflow.` };
  }
  const keptPath = KEPT_VERSION.test(path)
    ? path
    : path.replace(/\.workflow\.ts$/, `.v${version}.workflow.ts`);
  try {
    return { keptPath, files: keptCopy(path, text, version, keptPath, module) };
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
}

/** The breaking changes from one code of a workflow to the next, whatever their numbers. */
function breakingReasons(path: string, before: string, after: string) {
  const old = workflowIn(path, before);
  const now = workflowIn(path, after);
  if (!old || !now) return [];
  const change = compareVersions(old, now);
  return change.breaking ? change.reasons : [];
}

/** When each version of a workflow started, and why: what `versionStarts` reads in git. */
export interface VersionStart {
  version: number;
  /** The oldest commit of the branch, along its first parents, whose file has this version. */
  commit: string;
  /** When that commit landed. */
  at: string;
  /**
   * The breaking changes against the last code of the version before; empty for a number raised
   * with none; null for the oldest version read, which followed nothing read.
   */
  reasons: string[] | null;
}

/**
 * The versions of the workflow in `path`, newest first, from its `history` newest first (ADR 0022,
 * « v4 · abc1234 »). The history stops where the file was not there, or was no workflow.
 * `complete` is false when the history read was cut by its bound: the oldest version may have
 * started before its oldest commit read.
 */
export function versionStarts(
  path: string,
  history: readonly { commit: string; at: string; text: string | null }[],
  { bounded = false }: { bounded?: boolean } = {},
): { versions: VersionStart[]; complete: boolean } {
  const groups: {
    version: number;
    newest: string;
    oldest: { commit: string; at: string; text: string };
  }[] = [];
  let complete = bounded ? false : true;
  for (const entry of history) {
    const workflow = entry.text === null ? undefined : workflowIn(path, entry.text);
    if (entry.text === null || workflow?.version === undefined) {
      complete = true;
      break;
    }
    const last = groups.at(-1);
    if (last?.version === workflow.version) {
      last.oldest = { commit: entry.commit, at: entry.at, text: entry.text };
    } else {
      groups.push({
        version: workflow.version,
        newest: entry.text,
        oldest: { commit: entry.commit, at: entry.at, text: entry.text },
      });
    }
  }
  return {
    versions: groups.map((group, index) => {
      const before = groups[index + 1];
      return {
        version: group.version,
        commit: group.oldest.commit,
        at: group.oldest.at,
        reasons: before ? breakingReasons(path, before.newest, group.oldest.text) : null,
      };
    }),
    complete,
  };
}
