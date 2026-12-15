import { isEngineModule, type WrittenFile } from "@repo/element-index";
import { type QueryClient, useQueries, useQuery } from "@tanstack/react-query";

import {
  formatRepositoryFile,
  getListDraftsQueryKey,
  getReadDraftQueryKey,
  getReadRepositoryTreeQueryOptions,
  readDraft,
  readRepositoryFile,
  saveDrafts,
} from "#src/api/generated/api";
import type { Drafts } from "#src/api/generated/api.schemas";
import { repositoryRefusal } from "#src/components/repository-settings";
import { draftQueue } from "#src/lib/draft-queue";
import { fileName, folderOf } from "#src/lib/files";

// What the dialogs of a new element share (V3-nouvel-element): the module nearest the folder
// chosen, read as the editor shows it, and the files written saved as drafts, all or none.

/**
 * A file as the editor shows it: its draft, or else the file of the branch; null when neither.
 * `previous` is the draft it was read from (its `updatedAt`), null for the file of the branch: a
 * text written over it is refused if the draft was saved since, and a draft that adds its file
 * (a module only a draft makes) is written again, not created.
 */
export async function readShown(projectId: string, branch: string, path: string) {
  // Its draft is asked, not looked for in the list, which may not know it yet: written over the
  // file of the branch, the draft would be lost.
  try {
    const draft = await readDraft(projectId, { branch, path });
    // A draft that deletes the file: it is not there.
    return draft.content === null
      ? null
      : {
          text: draft.content,
          base: draft.base,
          baseSha: draft.baseSha,
          previous: draft.updatedAt as string | null,
        };
  } catch (error) {
    if ((error as { status?: number }).status !== 404) throw error;
  }
  try {
    const file = await readRepositoryFile(projectId, { branch, path });
    return file.encoding === "utf-8" && typeof file.content === "string"
      ? {
          text: file.content,
          base: file.commit,
          baseSha: file.sha as string | null,
          previous: null as string | null,
        }
      : null;
  } catch (error) {
    if ((error as { status?: number }).status === 404) return null;
    throw error;
  }
}

export type Shown = NonNullable<Awaited<ReturnType<typeof readShown>>>;

/** The source of the application of `folder`: `apps/api/src`; undefined outside one. */
export const sourceOf = (folder: string) => /^apps\/[^/]+\/src(?=\/|$)/.exec(folder)?.[0];

/** `apps/api/src/orders` gives `apps/api/src` and the folders up to it, the nearest first. */
function foldersUpToSource(folder: string) {
  const root = sourceOf(folder);
  if (root === undefined) return { root, folders: [] };
  const folders: string[] = [];
  for (let at = folder; at !== root; at = folderOf(at)) folders.push(at);
  folders.push(root);
  return { root, folders };
}

/**
 * The folders under the source of an application that hold code the generator provides, where
 * nobody puts an element of theirs. `workflows` is not one of them: it holds the engine of the
 * application, and is a natural place for a workflow all the same.
 */
const PROVIDED_FOLDERS: ReadonlySet<string> = new Set(["admin", "health"]);

/**
 * The folders a new element can be put in, from where its window opened: the source of the
 * application of `folder`, the folders right under it, those only drafts make included, and
 * `folder`, in the order of the tree. None outside an application. Those the tool provides are not
 * offered, unless the window opened on one. Opened from the home of the editor, the window was in
 * the source with no way out of it (test of 2026-12-13, J27).
 */
export function useSourceFolders({
  projectId,
  branch,
  folder,
  drafts,
  open,
}: {
  projectId: string;
  branch: string;
  folder: string;
  drafts: Drafts;
  open: boolean;
}) {
  const source = sourceOf(folder);
  const tree = useQuery(
    getReadRepositoryTreeQueryOptions(
      projectId,
      { branch, path: source ?? "" },
      { query: { enabled: open && source !== undefined, staleTime: 30_000 } },
    ),
  );
  if (source === undefined) return [];
  const under = [
    ...(tree.data?.entries ?? []).flatMap((entry) => (entry.type === "folder" ? [entry.path] : [])),
    ...drafts.drafts.flatMap((draft) => {
      if (draft.kind !== "added" || !draft.path.startsWith(`${source}/`)) return [];
      const rest = draft.path.slice(source.length + 1);
      const slash = rest.indexOf("/");
      return slash === -1 ? [] : [`${source}/${rest.slice(0, slash)}`];
    }),
  ];
  const own = under.filter((path) => !PROVIDED_FOLDERS.has(fileName(path)));
  return [...new Set([source, folder, ...own])].toSorted();
}

/**
 * The nearest module of `folder`, from it up to the source of its application, by the trees the
 * explorer reads too and the drafts it shows: in a folder, the module named after it, or else the
 * first; never the module of the engine. `nothing` ends what is said when there is none: « rien ne fournirait le workflow ».
 */
export function useNearestModule({
  projectId,
  branch,
  folder,
  drafts,
  open,
  nothing,
}: {
  projectId: string;
  branch: string;
  folder: string;
  drafts: Drafts;
  open: boolean;
  nothing: string;
}) {
  const { root, folders } = foldersUpToSource(folder);
  const trees = useQueries({
    queries: folders.map((path) =>
      getReadRepositoryTreeQueryOptions(
        projectId,
        { branch, path },
        { query: { enabled: open, staleTime: 30_000 } },
      ),
    ),
  });
  // A module only a draft adds counts as the explorer shows it (« En faire un module » writes
  // one), and one a draft deletes does not. A folder only drafts make is not on the branch (404):
  // what they add is all it holds.
  const added = drafts.drafts.filter((draft) => draft.kind === "added");
  const deleted = new Set(
    drafts.drafts.filter((draft) => draft.kind === "deleted").map((draft) => draft.path),
  );
  const read = trees.map((tree, at) =>
    tree.data !== undefined
      ? tree.data.entries
      : (tree.error as { status?: number } | null)?.status === 404 &&
          added.some((draft) => draft.path.startsWith(`${folders[at]}/`))
        ? []
        : undefined,
  );
  const treesFailed = trees.some((tree, at) => read[at] === undefined && tree.isError);
  const treesRead = read.every((entries) => entries !== undefined);
  let modulePath: string | undefined;
  for (const [at, entries] of read.entries()) {
    // Not one above a folder not read yet: the nearest may be in it.
    if (entries === undefined) break;
    const here = folders[at]!;
    const modules = [
      ...entries.flatMap((entry) => (entry.type === "file" ? [entry.path] : [])),
      ...added.flatMap((draft) => (folderOf(draft.path) === here ? [draft.path] : [])),
    ]
      // The engine's module provides nothing of the project: from its folder, the element goes
      // to the module of the application above it.
      .filter((path) => path.endsWith(".module.ts") && !deleted.has(path) && !isEngineModule(path))
      .toSorted((a, b) => fileName(a).localeCompare(fileName(b)));
    const own = `${here}/${fileName(here)}.module.ts`;
    const found = modules.find((path) => path === own) ?? modules[0];
    if (found) {
      modulePath = found;
      break;
    }
  }
  const module = useQuery({
    queryKey: ["new-workflow-module", projectId, branch, modulePath],
    queryFn: () => readShown(projectId, branch, modulePath!),
    enabled: open && modulePath !== undefined,
  });
  // What stops it wherever it goes in this folder: said at once.
  const placeProblem =
    root === undefined
      ? "Choisissez dans l'explorateur un dossier d'une application : apps/<application>/src, ou un dossier en dessous."
      : treesFailed
        ? "Les dossiers au-dessus de celui-ci n'ont pas pu se lire : rouvrez la fenêtre."
        : treesRead && modulePath === undefined
          ? `Aucun module NestJS dans ${folder} ni au-dessus, jusqu'à ${root} : ${nothing}.`
          : module.isError
            ? `${modulePath} n'a pas pu se lire : ${repositoryRefusal(module.error)}`
            : module.data === null
              ? `${modulePath} ne se lit pas : un brouillon le supprime, ou ce n'est pas du texte.`
              : undefined;
  return {
    /** The source of its application: `apps/api/src`. */
    root,
    /** Its application: `apps/api`. */
    app: root?.slice(0, -"/src".length),
    /** The entries of the folder chosen, once read. */
    entries: trees[0]?.data?.entries,
    modulePath,
    module,
    placeProblem,
  };
}

/**
 * Waits for what the pane of `path` saves, then reads it as it is now: a save landing after the
 * creation would write over it. A failure to say when its save waits to be tried again.
 */
export async function settledFile(
  projectId: string,
  branch: string,
  path: string,
): Promise<{ failure: string } | { shown: Shown | null }> {
  const queue = draftQueue(projectId, branch, path);
  await queue.idle();
  if (queue.unsaved()) {
    return { failure: `Le brouillon de ${path} n'est pas enregistré : rien n'est créé avant.` };
  }
  return { shown: await readShown(projectId, branch, path) };
}

/**
 * Saves the files a creation wrote as drafts, all or none, formatted as the project formats its
 * files: an added one from the head the drafts were listed at, a changed one from what was read.
 */
export async function saveCreation({
  projectId,
  branch,
  drafts,
  files,
  read,
  queryClient,
}: {
  projectId: string;
  branch: string;
  drafts: Drafts;
  files: readonly WrittenFile[];
  read: ReadonlyMap<string, Shown>;
  queryClient: QueryClient;
}) {
  const formatted = await Promise.all(
    files.map(async (written) => {
      const { content } = await formatRepositoryFile(projectId, {
        branch,
        path: written.path,
        content: written.text,
      });
      return { ...written, text: content };
    }),
  );
  const saved = await saveDrafts(projectId, {
    branch,
    drafts: formatted.map((written) => {
      const base = read.get(written.path);
      // A file it adds starts from the head the drafts were listed at: the server refuses it
      // if the branch has it since. A file it changes says what it was read from: a module only
      // a draft adds is that draft written again, and one saved since is not written over.
      return written.added || !base
        ? { path: written.path, content: written.text, base: drafts.head, baseSha: null }
        : {
            path: written.path,
            content: written.text,
            base: base.base,
            baseSha: base.baseSha,
            previous: base.previous,
          };
    }),
  });
  for (const draft of saved.drafts) {
    queryClient.setQueryData(getReadDraftQueryKey(projectId, { branch, path: draft.path }), draft);
  }
  await queryClient.invalidateQueries({
    queryKey: getListDraftsQueryKey(projectId, { branch }),
  });
  void queryClient.invalidateQueries({ queryKey: ["new-workflow-module"] });
}
