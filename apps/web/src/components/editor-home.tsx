import { kindOfPath } from "@repo/element-index";
import { Link } from "@tanstack/react-router";
import { GitBranch, GitCommitHorizontal, Workflow } from "lucide-react";
import { type ReactNode, useId } from "react";

import type { DraftsDraftsItem, Project } from "#src/api/generated/api.schemas";
import { BranchMenu } from "#src/components/branch-menu";
import { KIND_WORDS } from "#src/components/element-heading";
import { ElementIndexPanel } from "#src/components/element-index";
import { fileIconOf } from "#src/components/file-explorer";
import { PageHeading } from "#src/components/page-heading";
import { Button } from "#src/components/ui/button";
import { Kbd } from "#src/components/ui/kbd";
import { fileName, folderOf } from "#src/lib/files";
import { keyLabel, KEYMAP, type Shortcut } from "#src/lib/keymap";
import { projectEditorLink } from "#src/lib/links";
import { usePreference } from "#src/lib/preferences";
import { cn } from "#src/lib/utils";

// The home of the editor, when no file is open (mockup V3-accueil, P18 of the big test): the
// branch, what waits to be committed, the files opened last, what one can create, the keys to
// know; then the elements of the branch and what is wrong with them.

const CARD = "flex flex-col gap-3 rounded-xl border bg-card p-4";
const ROW_LINK = "flex rounded-md px-2 py-1.5 transition-colors hover:bg-muted";

const LETTERS = { added: "A", modified: "M", deleted: "D" } as const;
const WORDS = { added: "Ajouté", modified: "Modifié", deleted: "Supprimé" } as const;
const LETTER_COLORS = {
  added: "text-status-completed",
  modified: "text-status-waiting",
  deleted: "text-destructive",
} as const;

/** The keys the home recalls, each said in a few words; the others are under « ? ». */
const KEYS: { shortcut: Shortcut; label: string }[] = [
  { shortcut: KEYMAP.palette, label: "Aller à…" },
  { shortcut: KEYMAP.searchFiles, label: "Chercher dans les fichiers" },
  { shortcut: KEYMAP.explorer, label: "Revenir à l'explorateur" },
  { shortcut: KEYMAP.save, label: "Enregistrer le brouillon" },
  { shortcut: KEYMAP.shortcuts, label: "Tous les raccourcis" },
];

const names = new Intl.ListFormat("fr", { type: "conjunction" });

/** The icon of a file, as the explorer draws it. */
function iconOf(path: string) {
  const Icon = fileIconOf(fileName(path));
  return <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
}

/** Its folder, as the lists of files say it under its name. */
function placeOf(path: string) {
  return folderOf(path) || "racine du dépôt";
}

function Card({
  title,
  className,
  children,
}: {
  title: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cn(CARD, className)}>
      <h2 id={id} className="text-sm font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function EditorHome({
  project,
  workspace,
  branch,
  drafts,
  draftsFailed,
  protectedBy,
  creationRefused,
  onBranch,
  onChanges,
  onNewWorkflow,
}: {
  project: Project;
  workspace: { defaultBranch: string; branches: { name: string }[] };
  branch: string;
  /** The drafts of the branch; undefined until they are read. */
  drafts: readonly DraftsDraftsItem[] | undefined;
  /** Why the drafts could not be read. */
  draftsFailed: string | undefined;
  /** The protected environment whose branch this is: read only. */
  protectedBy: string | undefined;
  creationRefused: boolean;
  onBranch: (branch: string) => void;
  onChanges: () => void;
  onNewWorkflow: () => void;
}) {
  const recent = usePreference((preferences) => preferences.recentFiles[project.id]) ?? [];
  const following = project.environments
    .filter((environment) => environment.branch === branch)
    .map((environment) => environment.name);
  const notes = [
    branch === workspace.defaultBranch ? "branche par défaut du dépôt" : undefined,
    following.length > 0 ? `suivie par ${names.format(following)}` : undefined,
    protectedBy ? "protégée : elle s'ouvre en lecture seule" : undefined,
  ].filter((note) => note !== undefined);
  const note = notes.join(" · ");
  const branchId = useId();

  return (
    // A page to read, in a column in the middle of the pane, in two columns when it is wide.
    <div className="@container/home">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-6">
        <div className="flex flex-col gap-1">
          <PageHeading>Éditeur</PageHeading>
          <p className="text-sm text-muted-foreground">
            Aucun fichier ouvert : choisissez-en un dans l'explorateur, ou partez d'ici.
          </p>
        </div>

        {/* The branch, across the columns: its button goes under what it says in a narrow pane. */}
        <section
          aria-labelledby={branchId}
          className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border bg-card p-4"
        >
          <span
            aria-hidden
            className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground"
          >
            <GitBranch className="size-4" />
          </span>
          <div className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
            <h2 id={branchId} className="text-sm font-semibold">
              Branche <span className="font-mono font-medium break-all">{branch}</span>
            </h2>
            <p className="text-sm text-muted-foreground">
              {note
                ? note.charAt(0).toUpperCase() + note.slice(1)
                : "Aucun environnement ne la suit."}
            </p>
          </div>
          <BranchMenu
            change
            project={project}
            workspace={workspace}
            branch={branch}
            onBranch={onBranch}
          />
        </section>

        <div className="grid items-start gap-4 @2xl/home:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-4">
            <Card
              title={`Changements en attente${drafts === undefined ? "" : ` · ${drafts.length}`}`}
            >
              {drafts === undefined ? (
                // Not read is not none.
                draftsFailed ? (
                  <p className="text-sm text-destructive">{draftsFailed}</p>
                ) : (
                  <p className="text-sm text-muted-foreground">Lecture des brouillons…</p>
                )
              ) : drafts.length === 0 ? (
                <p className="text-sm text-muted-foreground">Aucun changement en attente.</p>
              ) : (
                <>
                  <ul className="-mx-2 flex flex-col gap-0.5">
                    {drafts.map((draft) => (
                      <li key={draft.path}>
                        <Link
                          {...projectEditorLink(project.slug, { branch, path: draft.path })}
                          title={draft.path}
                          className={cn(ROW_LINK, "flex-col gap-0.5")}
                        >
                          <span className="flex min-w-0 items-center gap-2 text-sm">
                            <span
                              aria-hidden
                              className={cn(
                                "w-3 shrink-0 font-mono text-xs font-semibold",
                                LETTER_COLORS[draft.kind],
                              )}
                            >
                              {LETTERS[draft.kind]}
                            </span>
                            <span className="sr-only">{WORDS[draft.kind]} : </span>
                            {iconOf(draft.path)}
                            <span className="min-w-0 truncate font-mono">
                              {fileName(draft.path)}
                            </span>
                            {(draft.stale || draft.conflicted) && (
                              <span className="ml-auto shrink-0 text-xs text-destructive">
                                {draft.stale ? "à fusionner" : "conflits à résoudre"}
                              </span>
                            )}
                          </span>
                          <span className="truncate pl-[2.625rem] font-mono text-xs text-muted-foreground">
                            {placeOf(draft.path)}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                  <Button
                    variant="outline"
                    size="sm"
                    className="self-start"
                    disabled={protectedBy !== undefined}
                    onClick={onChanges}
                  >
                    <GitCommitHorizontal aria-hidden /> Ouvrir les changements
                  </Button>
                </>
              )}
            </Card>

            <Card title="Récemment ouverts">
              {recent.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Les fichiers que vous ouvrirez dans ce projet viendront ici.
                </p>
              ) : (
                <ul className="-mx-2 flex flex-col gap-0.5">
                  {recent.map((file) => {
                    const kind = kindOfPath(file);
                    return (
                      <li key={file}>
                        <Link
                          {...projectEditorLink(project.slug, { branch, path: file })}
                          title={file}
                          className={cn(ROW_LINK, "items-center gap-2")}
                        >
                          {iconOf(file)}
                          <span className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate font-mono text-sm">{fileName(file)}</span>
                            <span className="truncate font-mono text-xs text-muted-foreground">
                              {placeOf(file)}
                            </span>
                          </span>
                          {kind !== undefined && kind !== "module" && (
                            <span className="shrink-0 text-xs text-muted-foreground">
                              {KIND_WORDS[kind]}
                            </span>
                          )}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>
          </div>

          <div className="flex min-w-0 flex-col gap-4">
            <Card title="Créer">
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={creationRefused}
                  onClick={onNewWorkflow}
                >
                  <Workflow aria-hidden /> Nouveau workflow
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Ou par un clic droit sur un dossier de l'explorateur.
              </p>
            </Card>

            {/* A touch screen has no keyboard to learn. */}
            <Card title="Raccourcis" className="pointer-coarse:hidden">
              <dl className="flex flex-col gap-2 text-sm">
                {KEYS.map(({ shortcut, label }) => (
                  <div
                    key={shortcut.keys}
                    className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3"
                  >
                    <dt>
                      <Kbd>{keyLabel(shortcut.keys)}</Kbd>
                    </dt>
                    <dd>{label}</dd>
                  </div>
                ))}
              </dl>
            </Card>
          </div>
        </div>

        <ElementIndexPanel project={project} branch={branch} />
      </div>
    </div>
  );
}
