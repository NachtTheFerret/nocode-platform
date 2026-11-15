import { Checkbox } from "@base-ui/react/checkbox";
import { Dialog } from "@base-ui/react/dialog";
import { commitDraftsSchema } from "@repo/schemas";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { Check, GitCommitHorizontal, Undo2 } from "lucide-react";
import { useId, useState } from "react";

import {
  commitDrafts,
  discardDraft,
  getReadDraftQueryOptions,
  getReadRepositoryFileQueryOptions,
} from "#src/api/generated/api";
import type { Drafts, DraftsDraftsItem, Project } from "#src/api/generated/api.schemas";
import { FormError } from "#src/components/form";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { announce } from "#src/lib/announce";
import { countChanges, diffLines } from "#src/lib/diff";
import { fileName, folderOf } from "#src/lib/files";
import { countOf } from "#src/lib/format";
import { setPreferences, usePreference } from "#src/lib/preferences";
import { cn } from "#src/lib/utils";

const LETTERS = { added: "A", modified: "M", deleted: "D" } as const;
const WORDS = { added: "Ajouté", modified: "Modifié", deleted: "Supprimé" } as const;

/** Why the server refused the commit, in the words of the dialog. */
function commitRefusal(error: unknown) {
  const problem = (error as { info?: { problem?: string } }).info?.problem;
  if (problem === "draft_stale") {
    return "La branche a changé un de ces fichiers depuis votre brouillon : fusionnez-le dans l'éditeur, puis commitez.";
  }
  if (problem === "draft_conflicts") {
    return "Des conflits restent à résoudre dans un de ces fichiers : ouvrez-le dans l'éditeur.";
  }
  if (problem === "branch_moved") {
    return "La branche a reçu un commit entre-temps : rouvrez la fenêtre, et recommencez.";
  }
  return repositoryRefusal(error);
}

/**
 * The drafts of a branch, to commit (ADR 0019): each with what it changes, checked or not, given
 * up one by one; a message, the author the tool's settings keep, and the commit. A draft the branch
 * went past, or that holds conflicts, waits for its merge in the editor.
 */
export function ChangesDialog({
  project,
  branch,
  drafts,
  open,
  onOpenChange,
  onOpenFile,
}: {
  project: Project;
  branch: string;
  drafts: Drafts;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenFile: (path: string) => void;
}) {
  const queryClient = useQueryClient();
  const id = useId();
  const savedAuthor = usePreference((preferences) => preferences.author);
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string>();
  const [message, setMessage] = useState("");
  const [author, setAuthor] = useState(savedAuthor);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string>();
  const [sending, setSending] = useState(false);

  const ready = (draft: DraftsDraftsItem) => !draft.stale && !draft.conflicted;
  const checked = drafts.drafts.filter((draft) => ready(draft) && !unchecked.has(draft.path));
  const shown = drafts.drafts.find((draft) => draft.path === selected) ?? drafts.drafts[0];

  // What each draft changes: its text against the file at the head of the branch.
  const texts = useQueries({
    queries: drafts.drafts.flatMap((draft) => [
      getReadDraftQueryOptions(
        project.id,
        { branch, path: draft.path },
        { query: { enabled: open } },
      ),
      getReadRepositoryFileQueryOptions(
        project.id,
        { branch, path: draft.path },
        { query: { enabled: open && draft.kind !== "added", retry: false } },
      ),
    ]),
  });
  const diffOf = (index: number) => {
    const draft = drafts.drafts[index]!;
    const drafted = texts[index * 2]?.data;
    const before = draft.kind === "added" ? "" : texts[index * 2 + 1]?.data?.content;
    if (!drafted || before === undefined || before === null) return undefined;
    return diffLines(before, drafted.content ?? "");
  };

  // Everything read of the repository may have changed: its branches, its files, its drafts.
  const refresh = () =>
    void queryClient.invalidateQueries({
      predicate: (query) =>
        typeof query.queryKey[0] === "string" &&
        query.queryKey[0].includes(`/projects/${project.id}/repository`),
    });

  const giveUp = async (path: string) => {
    setFailure(undefined);
    try {
      await discardDraft(project.id, { branch, path });
      refresh();
    } catch (error) {
      setFailure(repositoryRefusal(error));
    }
  };

  const commit = async () => {
    setFailure(undefined);
    const parsed = commitDraftsSchema.safeParse({
      branch,
      message,
      author,
      paths: checked.map((draft) => draft.path),
    });
    if (!parsed.success) {
      const found: Record<string, string> = {};
      for (const issue of parsed.error.issues) found[issue.path.join(".")] ??= issue.message;
      setErrors(found);
      return;
    }
    setErrors({});
    setSending(true);
    try {
      const done = await commitDrafts(project.id, parsed.data);
      setPreferences({ author: parsed.data.author });
      announce(
        `${countOf(done.committed.length, "fichier commité", "fichiers commités")} sur ${branch} : ${done.commit.slice(0, 7)}${done.pushed ? ", poussé" : ""}.`,
      );
      setMessage("");
      refresh();
      onOpenChange(false);
    } catch (error) {
      setFailure(commitRefusal(error));
      refresh();
    } finally {
      setSending(false);
    }
  };

  const index = shown ? drafts.drafts.indexOf(shown) : -1;
  const diff = index === -1 ? undefined : diffOf(index);
  return (
    <DialogShell
      open={open}
      onOpenChange={(next) => {
        if (!sending) onOpenChange(next);
      }}
      className="flex max-h-[min(calc(100dvh-2rem),52rem)] w-[min(calc(100vw-2rem),72rem)] max-w-none flex-col gap-4 p-5"
    >
      <div className="flex flex-col gap-1">
        <Dialog.Title className="text-base font-semibold">
          Changements sur <code className="font-mono">{branch}</code>
        </Dialog.Title>
        <Dialog.Description className="text-sm text-muted-foreground">
          {drafts.drafts.length === 0
            ? "Aucun brouillon sur cette branche."
            : `${countOf(drafts.drafts.length, "fichier modifié", "fichiers modifiés")} depuis le dernier commit. Cochez ceux que vous voulez commiter, ou abandonnez le changement d'un fichier.`}
        </Dialog.Description>
      </div>

      <div className="grid min-h-0 flex-1 gap-4 md:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]">
        <ul aria-label="Fichiers" className="flex min-h-0 flex-col gap-1 overflow-auto">
          {drafts.drafts.map((draft, position) => {
            const changes = diffOf(position);
            const counts = changes ? countChanges(changes) : undefined;
            const isReady = ready(draft);
            return (
              <li
                key={draft.path}
                className={cn(
                  "flex items-start gap-2 rounded-lg border p-2",
                  draft.path === shown?.path && "border-primary",
                )}
              >
                <Checkbox.Root
                  aria-label={`Commiter ${draft.path}`}
                  checked={isReady && !unchecked.has(draft.path)}
                  disabled={!isReady}
                  onCheckedChange={(checked) =>
                    setUnchecked((current) => {
                      const next = new Set(current);
                      if (checked) next.delete(draft.path);
                      else next.add(draft.path);
                      return next;
                    })
                  }
                  className="hit-area mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border border-input data-[checked]:border-primary data-[checked]:bg-primary data-[disabled]:opacity-50"
                >
                  <Checkbox.Indicator className="text-primary-foreground">
                    <Check aria-hidden className="size-3" />
                  </Checkbox.Indicator>
                </Checkbox.Root>
                <button
                  type="button"
                  aria-pressed={draft.path === shown?.path}
                  onClick={() => setSelected(draft.path)}
                  className="flex min-w-0 flex-1 flex-col items-start text-left"
                >
                  <span className="flex w-full items-center gap-1.5 text-sm">
                    <span aria-hidden className="font-mono text-xs text-status-waiting">
                      {LETTERS[draft.kind]}
                    </span>
                    <span className="sr-only">{WORDS[draft.kind]} : </span>
                    <span className="truncate font-medium">{fileName(draft.path)}</span>
                    {counts && (
                      <span className="ml-auto shrink-0 font-mono text-xs">
                        <span className="text-status-completed">+{counts.added}</span>{" "}
                        <span className="text-destructive">−{counts.removed}</span>
                      </span>
                    )}
                  </span>
                  <span className="w-full truncate font-mono text-xs text-muted-foreground">
                    {folderOf(draft.path) || "racine du dépôt"}
                  </span>
                  {!isReady && (
                    <span className="text-xs text-destructive">
                      {draft.stale ? "À fusionner dans l'éditeur" : "Conflits à résoudre"}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>

        <section aria-label="Différences" className="flex min-h-0 flex-col rounded-lg border">
          {shown && (
            <div className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{shown.path}</span>
              <Button variant="ghost" size="sm" onClick={() => onOpenFile(shown.path)}>
                Ouvrir dans l'éditeur
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void giveUp(shown.path)}>
                <Undo2 aria-hidden /> Abandonner ce changement
              </Button>
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-auto font-mono text-xs leading-5">
            {shown === undefined ? null : diff === undefined ? (
              <p className="p-3 font-sans text-sm text-muted-foreground">
                Lecture des changements…
              </p>
            ) : diff === null ? (
              <p className="p-3 font-sans text-sm">Trop de changements pour les montrer ici.</p>
            ) : (
              <table className="w-full border-collapse">
                <caption className="sr-only">Différences de {shown.path}</caption>
                <tbody>
                  {diff.map((line, at) => (
                    <tr
                      key={at}
                      className={cn(
                        line.kind === "added" && "bg-status-completed/15",
                        line.kind === "removed" && "bg-destructive/15",
                      )}
                    >
                      <td className="w-10 pr-2 text-right text-muted-foreground select-none">
                        {line.before ?? ""}
                      </td>
                      <td className="w-10 pr-2 text-right text-muted-foreground select-none">
                        {line.after ?? ""}
                      </td>
                      <td className="w-4 select-none">
                        <span aria-hidden>
                          {line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}
                        </span>
                        <span className="sr-only">
                          {line.kind === "added"
                            ? "ajoutée"
                            : line.kind === "removed"
                              ? "retirée"
                              : ""}
                        </span>
                      </td>
                      <td className="pr-3 whitespace-pre-wrap">{line.text}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </div>

      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void commit();
        }}
      >
        <Field data-invalid={errors.message !== undefined}>
          <FieldLabel htmlFor={`${id}-message`}>Message du commit</FieldLabel>
          <textarea
            id={`${id}-message`}
            value={message}
            rows={3}
            placeholder="feat(commandes): prévenir le client à l'expédition"
            aria-invalid={errors.message !== undefined}
            onChange={(event) => setMessage(event.target.value)}
            className="w-full rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/14"
          />
          {errors.message !== undefined && <FieldError errors={[{ message: errors.message }]} />}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field data-invalid={errors["author.name"] !== undefined}>
            <FieldLabel htmlFor={`${id}-name`}>Auteur</FieldLabel>
            <Input
              id={`${id}-name`}
              value={author.name}
              autoComplete="name"
              aria-invalid={errors["author.name"] !== undefined}
              onChange={(event) => setAuthor({ ...author, name: event.target.value })}
            />
            {errors["author.name"] !== undefined && (
              <FieldError errors={[{ message: errors["author.name"] }]} />
            )}
          </Field>
          <Field data-invalid={errors["author.email"] !== undefined}>
            <FieldLabel htmlFor={`${id}-email`}>E-mail de l'auteur</FieldLabel>
            <Input
              id={`${id}-email`}
              type="email"
              value={author.email}
              autoComplete="email"
              aria-invalid={errors["author.email"] !== undefined}
              onChange={(event) => setAuthor({ ...author, email: event.target.value })}
            />
            {errors["author.email"] !== undefined && (
              <FieldError errors={[{ message: errors["author.email"] }]} />
            )}
          </Field>
        </div>
        {errors.paths !== undefined && (
          <p role="alert" className="text-sm text-destructive">
            {errors.paths}
          </p>
        )}
        <FormError message={failure} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Dialog.Close render={<Button variant="ghost" />} disabled={sending}>
            Fermer
          </Dialog.Close>
          <Button type="submit" disabled={sending || checked.length === 0}>
            <GitCommitHorizontal aria-hidden />
            {sending ? "Commit…" : `Commiter ${countOf(checked.length, "fichier")}`}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}
