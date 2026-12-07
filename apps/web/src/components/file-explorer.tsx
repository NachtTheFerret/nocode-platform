import { useQueries } from "@tanstack/react-query";
import {
  AppWindow,
  Blocks,
  BookOpen,
  Boxes,
  ChevronRight,
  CodeXml,
  Cog,
  Container,
  Database,
  File,
  FileBraces,
  FileCode,
  FileCog,
  FileLock,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  Folder,
  FolderOpen,
  GitBranch,
  Image,
  KeyRound,
  LayoutGrid,
  Link2,
  Lock,
  type LucideIcon,
  Package,
  Palette,
  Route,
  Scale,
  Server,
  SquareFunction,
  SquareTerminal,
  Table,
  Workflow,
  Wrench,
  Zap,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import { getReadRepositoryTreeQueryOptions } from "#src/api/generated/api";
import type { RepositoryTree } from "#src/api/generated/api.schemas";
import { fileName, folderOf, isSecondary, readOnlyReason } from "#src/lib/files";
import { usePreference } from "#src/lib/preferences";
import { cn } from "#src/lib/utils";

type TreeEntry = RepositoryTree["entries"][number];

/** What a draft does to a file, and whether it needs a merge or holds conflicts. */
export interface DraftMark {
  kind: "added" | "modified" | "deleted";
  attention: boolean;
}

const LETTERS = { added: "A", modified: "M", deleted: "D" } as const;
const WORDS = { added: "ajouté", modified: "modifié", deleted: "supprimé" } as const;

/** A line of the tree: an entry, or what stands for the content of a folder not read yet. */
type Row =
  | { kind: "entry"; entry: TreeEntry; level: number; setSize: number; position: number }
  | { kind: "loading" | "failed"; folder: string; level: number };

/**
 * What a file is, by its name, the first that matches: the elements of the tool by their suffix
 * (ADR 0020) and the NestJS files, as the explorer of the mockup draws them (V3-explorateur), then
 * the tests, the files a tool knows by name, and the rest by their extension.
 */
const KINDS: [name: RegExp, icon: LucideIcon][] = [
  [/.workflow.ts$/, Workflow],
  [/.function.ts$/, SquareFunction],
  [/.event.ts$/, Zap],
  [/.table.ts$/, Table],
  [/.module.ts$/, Blocks],
  [/.controller.ts$/, Route],
  [/.service.ts$/, Cog],
  [/.(test|spec).[cm]?[jt]sx?$/, FlaskConical],
  [/^package.json$/, Package],
  [/^(pnpm-lock.yaml|package-lock.json|yarn.lock|bun.lockb?)$/, FileLock],
  [/^(Dockerfile.*|.dockerignore|(docker-)?compose(..+)?.ya?ml)$/, Container],
  [/^.env/, KeyRound],
  [/^.git(ignore|attributes|modules)$/, GitBranch],
  [/^(README|CHANGELOG)(..+)?$/i, BookOpen],
  [/^(LICEN[CS]E|COPYING)(..+)?$/i, Scale],
  [
    /^(tsconfig.*.json|.+.config.[cm]?[jt]s|turbo.jsonc?|nest-cli.json|pnpm-workspace.yaml|lefthook.ya?ml|.[a-z]+rc(.[a-z]+)?|.editorconfig)$/,
    FileCog,
  ],
  [/.[cm]?[jt]sx?$/, FileCode],
  [/.jsonc?$/, FileBraces],
  [/.(md|mdx|txt)$/, FileText],
  [/.(ya?ml|toml|ini)$/, FileCog],
  [/.sql$/, Database],
  [/.(css|scss)$/, Palette],
  [/.(png|jpe?g|gif|webp|avif|ico|svg)$/, Image],
  [/.(html?|xml)$/, CodeXml],
  [/.(sh|ps1|bat|cmd)$/, SquareTerminal],
  [/.(csv|tsv)$/, FileSpreadsheet],
];

/** The icon of a file by its name, as the explorer draws it. */
export function fileIconOf(name: string) {
  return KINDS.find(([pattern]) => pattern.test(name))?.[1] ?? File;
}

/** The folders at the root that hold one thing, by name (lot 6 of the big test). */
const FOLDERS_AT_ROOT = new Map<string, LucideIcon>([
  ["apps", LayoutGrid],
  ["packages", Boxes],
  ["tooling", Wrench],
  ["docker", Container],
  ["scripts", SquareTerminal],
  ["docs", BookOpen],
]);

/** An application of the project, which its folder `apps/<slug>` draws by its type. */
export interface ExplorerApplication {
  slug: string;
  type: string;
}

/**
 * The icon of a folder by what it holds: an application by its type, the folders of the monorepo
 * at its root, a database package; any other, open or closed.
 */
function folderIconOf(
  path: string,
  expanded: boolean,
  applications: readonly ExplorerApplication[],
) {
  const parts = path.split("/");
  if (parts.length === 2 && parts[0] === "apps") {
    const application = applications.find((candidate) => candidate.slug === parts[1]);
    if (application) return application.type === "web" ? AppWindow : Server;
  }
  const known = parts.length === 1 ? FOLDERS_AT_ROOT.get(path) : undefined;
  if (known) return known;
  if (parts.at(-1) === "db") return Database;
  return expanded ? FolderOpen : Folder;
}

function iconOf(entry: TreeEntry, expanded: boolean, applications: readonly ExplorerApplication[]) {
  if (entry.type === "folder") return folderIconOf(entry.path, expanded, applications);
  if (entry.type === "symlink") return Link2;
  if (entry.type === "submodule") return Package;
  return fileIconOf(entry.name);
}

/**
 * The files of a branch, as a tree that reads each folder once it is opened. The keyboard moves
 * in it as in any tree: up and down, right to open or go in, left to close or go up, Enter to open
 * a file. A file with a draft carries its letter (A, M, D); a file written by a tool, a lock. The
 * secondary files are greyed, hidden or shown as the others, as the viewer set it.
 */
export function FileExplorer({
  projectId,
  branch,
  applications = [],
  selected,
  marks,
  expanded,
  onToggle,
  onOpen,
  onPlace,
}: {
  projectId: string;
  branch: string;
  /** The applications of the project, whose folders show their type. */
  applications?: readonly ExplorerApplication[];
  /** The file open in the editor. */
  selected: string | undefined;
  /** The drafts of the branch, by path. */
  marks: ReadonlyMap<string, DraftMark>;
  expanded: ReadonlySet<string>;
  onToggle: (folder: string, open: boolean) => void;
  /** Opens a file, by its path. */
  onOpen: (path: string) => void;
  /** The folder of the row the keyboard or the pointer went to: where a new element goes. */
  onPlace?: (folder: string) => void;
}) {
  const secondaryFiles = usePreference((preferences) => preferences.secondaryFiles);
  // Hidden, a secondary file still shows when it is open or has a draft, and so do its folders:
  // what the viewer works on never goes out of the tree.
  const kept = (path: string) =>
    [selected, ...marks.keys()].some(
      (held) => held !== undefined && (held === path || held.startsWith(`${path}/`)),
    );
  const folders = ["", ...expanded];
  const queries = useQueries({
    queries: folders.map((path) =>
      getReadRepositoryTreeQueryOptions(
        projectId,
        { branch, path },
        { query: { staleTime: 30_000 } },
      ),
    ),
  });
  const byFolder = new Map(folders.map((path, index) => [path, queries[index]!]));

  const rows: Row[] = [];
  const walk = (folder: string, level: number) => {
    const query = byFolder.get(folder);
    if (!query?.data) {
      rows.push({ kind: query?.isError ? "failed" : "loading", folder, level });
      return;
    }
    // A file a draft creates is not on the branch yet: it shows in its folder all the same.
    const read = query.data.entries;
    const known = new Set(read.map((entry) => entry.path));
    const added: TreeEntry[] = [...marks].flatMap(([path, mark]) =>
      mark.kind === "added" && folderOf(path) === folder && !known.has(path)
        ? [{ name: fileName(path), path, type: "file", size: null }]
        : [],
    );
    // In the order of the executor: folders first, then files, by name.
    const all =
      added.length === 0
        ? read
        : [...read, ...added].toSorted(
            (a, b) =>
              Number(b.type === "folder") - Number(a.type === "folder") ||
              a.name.localeCompare(b.name),
          );
    const entries =
      secondaryFiles === "hidden"
        ? all.filter((entry) => !isSecondary(entry.path) || kept(entry.path))
        : all;
    entries.forEach((entry, index) => {
      rows.push({ kind: "entry", entry, level, setSize: entries.length, position: index + 1 });
      if (entry.type === "folder" && expanded.has(entry.path)) walk(entry.path, level + 1);
    });
  };
  walk("", 1);
  const entries = rows.flatMap((row) => (row.kind === "entry" ? [row] : []));

  const [focused, setFocused] = useState<string>();
  const tree = useRef<HTMLDivElement>(null);
  // The row that takes the Tab: the one the keyboard was on, the open file, or the first.
  const current =
    entries.find((row) => row.entry.path === focused)?.entry.path ??
    entries.find((row) => row.entry.path === selected)?.entry.path ??
    entries[0]?.entry.path;

  const focus = (path: string) => {
    setFocused(path);
    tree.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)?.focus();
  };

  // The open file in sight once its folders are read: once per file of a branch, not each time
  // a folder opens, which would undo the scrolling of the viewer.
  const scrolledTo = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (selected === undefined) return;
    const key = `${branch}\u0000${selected}`;
    if (scrolledTo.current === key) return;
    const row = tree.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(selected)}"]`);
    if (!row) return;
    scrolledTo.current = key;
    row.scrollIntoView({ block: "nearest" });
  }, [branch, selected, rows.length]);

  const activate = (entry: TreeEntry) => {
    if (entry.type === "folder") onToggle(entry.path, !expanded.has(entry.path));
    else if (entry.type !== "submodule") onOpen(entry.path);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = entries.findIndex((row) => row.entry.path === current);
    const row = entries[index];
    if (!row) return;
    const { entry } = row;
    const isOpen = entry.type === "folder" && expanded.has(entry.path);
    let next: string | undefined;
    switch (event.key) {
      case "ArrowDown":
        next = entries[index + 1]?.entry.path;
        break;
      case "ArrowUp":
        next = entries[index - 1]?.entry.path;
        break;
      case "Home":
        next = entries[0]?.entry.path;
        break;
      case "End":
        next = entries.at(-1)?.entry.path;
        break;
      case "ArrowRight":
        if (entry.type !== "folder") return;
        if (!isOpen) onToggle(entry.path, true);
        else if (entries[index + 1]?.level === row.level + 1) next = entries[index + 1]!.entry.path;
        break;
      case "ArrowLeft": {
        if (isOpen) {
          onToggle(entry.path, false);
          break;
        }
        const parent = entry.path.slice(0, Math.max(0, entry.path.lastIndexOf("/")));
        if (parent !== "") next = parent;
        break;
      }
      case "Enter":
      case " ":
        activate(entry);
        break;
      default:
        return;
    }
    event.preventDefault();
    if (next !== undefined) focus(next);
  };

  return (
    // The tree takes the keys of its rows: each row is a treeitem, focused in turn (roving).
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the tree role is on it
    <div
      ref={tree}
      role="tree"
      aria-label={`Fichiers de la branche ${branch}`}
      onKeyDown={onKeyDown}
      className="flex flex-col py-1 text-sm"
    >
      {rows.map((row) => {
        const indent = { paddingLeft: `${(row.level - 1) * 0.875 + 0.5}rem` };
        if (row.kind !== "entry") {
          return (
            <div
              key={`${row.kind}:${row.folder}`}
              style={indent}
              className={cn(
                "py-1 pr-2 text-xs",
                row.kind === "failed" ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {row.kind === "failed"
                ? "Ce dossier n'a pas pu se lire."
                : row.folder === ""
                  ? "Lecture des fichiers…"
                  : "Lecture du dossier…"}
            </div>
          );
        }
        const { entry } = row;
        const isFolder = entry.type === "folder";
        const isOpen = isFolder && expanded.has(entry.path);
        const Icon = iconOf(entry, isOpen, applications);
        const mark = marks.get(entry.path);
        const locked = !isFolder && readOnlyReason(entry.path) !== undefined;
        const submodule = entry.type === "submodule";
        const secondary = secondaryFiles !== "normal" && isSecondary(entry.path);
        return (
          <div
            key={entry.path}
            role="treeitem"
            data-path={entry.path}
            aria-level={row.level}
            aria-setsize={row.setSize}
            aria-posinset={row.position}
            aria-expanded={isFolder ? isOpen : undefined}
            aria-selected={entry.path === selected}
            aria-disabled={submodule || undefined}
            // Its name and its marks, said whole: a row's text alone leaves the marks out.
            aria-label={[
              entry.name,
              locked && "lecture seule",
              mark && WORDS[mark.kind],
              mark?.attention && "à fusionner",
              submodule && "sous-module",
            ]
              .filter(Boolean)
              .join(", ")}
            // Greyed, it says so to a screen reader too, apart from its name.
            aria-description={secondary ? "Fichier secondaire" : undefined}
            tabIndex={entry.path === current ? 0 : -1}
            title={submodule ? "Sous-module : son code est dans un autre dépôt" : entry.path}
            style={indent}
            onClick={() => {
              setFocused(entry.path);
              activate(entry);
            }}
            onFocus={() => {
              setFocused(entry.path);
              onPlace?.(isFolder ? entry.path : folderOf(entry.path));
            }}
            className={cn(
              "flex cursor-default items-center gap-1.5 py-1 pr-2 outline-none select-none hover:bg-row-hover focus-visible:bg-row-focus focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset pointer-coarse:min-h-11",
              entry.path === selected && "bg-selected font-medium",
              (submodule || (secondary && entry.path !== selected)) && "text-muted-foreground",
            )}
          >
            <ChevronRight
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform duration-base",
                !isFolder && "invisible",
                isOpen && "rotate-90",
              )}
            />
            <Icon
              aria-hidden
              className={cn(
                "size-4 shrink-0",
                entry.path === selected ? "text-primary" : "text-muted-foreground",
              )}
            />
            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
            {locked && <Lock aria-hidden className="size-3 shrink-0 text-muted-foreground" />}
            {mark && (
              <span
                aria-hidden
                className={cn(
                  "shrink-0 font-mono text-xs",
                  mark.attention ? "text-destructive" : "text-status-waiting",
                )}
              >
                {LETTERS[mark.kind]}
                {mark.attention && "!"}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
