import { Checkbox } from "@base-ui/react/checkbox";
import { Dialog } from "@base-ui/react/dialog";
import {
  importTargets,
  keepVersion,
  namesFile,
  readsImports,
  versionRaise,
} from "@repo/element-index";
import {
  bytesOfBase64,
  type CommitConvention,
  commitDraftsSchema,
  commitTitleProblem,
} from "@repo/schemas";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, GitCommitHorizontal, Undo2 } from "lucide-react";
import { useId, useState } from "react";

import {
  commitDrafts,
  discardDraft,
  getReadDraftQueryOptions,
  getReadRepositoryFileQueryOptions,
  useGetRepository,
  useReadElementIndex,
} from "#src/api/generated/api";
import type { Draft, Drafts, DraftsDraftsItem, Project } from "#src/api/generated/api.schemas";
import { DiffTable } from "#src/components/diff-table";
import { FormError } from "#src/components/form";
import { useIndexWithDrafts } from "#src/components/index-with-drafts";
import { LoadError } from "#src/components/load-state";
import { saveCreation, settledFile } from "#src/components/new-element";
import { repositoryRefusal } from "#src/components/repository-settings";
import { RunsLeftSaid, useEnvironmentReadings } from "#src/components/runs-left";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { textLink } from "#src/components/ui/text-link";
import { Textarea } from "#src/components/ui/textarea";
import { announce } from "#src/lib/announce";
import { countChanges, type DiffLine, diffLines } from "#src/lib/diff";
import { draftQueue } from "#src/lib/draft-queue";
import { fieldErrors } from "#src/lib/field-errors";
import { fileName, folderOf } from "#src/lib/files";
import { countOf, sizeOf } from "#src/lib/format";
import { versionsHelpLink } from "#src/lib/links";
import { setPreferences, usePreference } from "#src/lib/preferences";
import { runsLeftOf } from "#src/lib/retiring";
import { cn } from "#src/lib/utils";

const LETTERS = { added: "A", modified: "M", deleted: "D" } as const;
const WORDS = { added: "Ajouté", modified: "Modifié", deleted: "Supprimé" } as const;

/** A draft's text against the one it was compared with: its lines, null when too many differ. */
interface Compared {
  before: string;
  after: string;
  lines: DiffLine[] | null;
  counts: { added: number; removed: number } | undefined;
}

/**
 * The comparisons made, by the draft as the query gives it: the same object until it is read again
 * with another text. Each is made once, not at each render of the dialog (a letter of the message).
 */
const compared = new WeakMap<Draft, Compared>();

/** The comparison of a draft with `before`: the one made already, or a new one if `make`. */
function compare(draft: Draft, before: string, make: boolean) {
  const kept = compared.get(draft);
  if (kept?.before === before) return kept;
  if (!make) return undefined;
  const after = draft.content ?? "";
  const lines = diffLines(before, after);
  const made: Compared = { before, after, lines, counts: lines ? countChanges(lines) : undefined };
  compared.set(draft, made);
  return made;
}

/** What the files read import, by the read itself: parsed once, not at each letter of the message. */
const imported = new WeakMap<object, string[]>();

/** Whether a file, as it was read, imports the one at `target`. */
function importsFile(path: string, file: { content: string | null } | undefined, target: string) {
  if (!file || file.content === null || !readsImports(path)) return false;
  const targets = imported.get(file) ?? importTargets(path, file.content);
  imported.set(file, targets);
  return targets.some((named) => namesFile(named, target));
}

const names = new Intl.ListFormat("fr", { type: "conjunction" });

/** What the dialog shows of a draft: never « reading » for what will not come. */
type Changes =
  | { state: "loading" }
  | { state: "failed"; error: unknown; retry: () => void }
  /** The draft is no longer there, or the file it changes is no longer on the branch. */
  | { state: "gone"; what: "draft" | "file" }
  | { state: "binary"; size: number }
  | ({ state: "diff" } & Compared);

const statusOf = (error: unknown) => (error as { status?: number } | null)?.status;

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
  if (problem === "commit_convention") {
    // Changed in the settings since the window read it: the sentence of the server says which.
    return (error as { info?: { message?: string } }).info?.message ?? repositoryRefusal(error);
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
  onDiscarded,
  typeErrors,
}: {
  project: Project;
  branch: string;
  drafts: Drafts;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenFile: (path: string) => void;
  /** A draft given up here: the editor shows its file as read again. */
  onDiscarded: (path: string) => void;
  /** The errors TypeScript found in each file opened, by path: a file with none is not in it. */
  typeErrors?: ReadonlyMap<string, number> | undefined;
}) {
  const queryClient = useQueryClient();
  const id = useId();
  const savedAuthor = usePreference((preferences) => preferences.author);
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string>();
  const [message, setMessage] = useState("");
  const [author, setAuthor] = useState(savedAuthor);
  // The convention of the titles of commits of the project (ADR 0020), checked before the server.
  const convention = (useGetRepository(project.id).data?.commitConvention ?? {
    kind: "none",
  }) as CommitConvention;
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string>();
  const [sending, setSending] = useState(false);

  const ready = (draft: DraftsDraftsItem) => !draft.stale && !draft.conflicted;
  const checked = drafts.drafts.filter((draft) => ready(draft) && !unchecked.has(draft.path));
  // The files to commit in which TypeScript found errors, as the editor read them (J35).
  const flagged = checked.flatMap((draft) => {
    const count = typeErrors?.get(draft.path) ?? 0;
    return count > 0 ? [{ path: draft.path, count }] : [];
  });
  const shown = drafts.drafts.find((draft) => draft.path === selected) ?? drafts.drafts[0];

  // What each draft changes: its text against the file at the head of the branch.
  const draftTexts = useQueries({
    queries: drafts.drafts.map((draft) =>
      getReadDraftQueryOptions(
        project.id,
        { branch, path: draft.path },
        { query: { enabled: open } },
      ),
    ),
  });
  const fileTexts = useQueries({
    queries: drafts.drafts.map((draft) =>
      getReadRepositoryFileQueryOptions(
        project.id,
        { branch, path: draft.path },
        { query: { enabled: open && draft.kind !== "added", retry: false } },
      ),
    ),
  });
  // Once per render, for the list and for the diff shown; while closed (as it fades out), only
  // those made already.
  const changes = drafts.drafts.map((draft, index): Changes => {
    const drafted = draftTexts[index]!;
    const file = fileTexts[index]!;
    if (drafted.data === undefined) {
      if (!drafted.isError) return { state: "loading" };
      return statusOf(drafted.error) === 404
        ? { state: "gone", what: "draft" }
        : { state: "failed", error: drafted.error, retry: () => void drafted.refetch() };
    }
    // Bytes in base64 (an image replaced, a binary file moved): no lines to compare.
    if (drafted.data.encoding === "base64") {
      return { state: "binary", size: bytesOfBase64(drafted.data.content ?? "") };
    }
    let before = "";
    if (draft.kind !== "added") {
      if (file.data === undefined) {
        if (!file.isError) return { state: "loading" };
        return statusOf(file.error) === 404
          ? { state: "gone", what: "file" }
          : { state: "failed", error: file.error, retry: () => void file.refetch() };
      }
      if (file.data.encoding === "binary" || file.data.content === null) {
        return { state: "binary", size: file.data.size };
      }
      before = file.data.content;
    }
    const made = compare(drafted.data, before, open);
    return made ? { state: "diff", ...made } : { state: "loading" };
  });

  // The files left out that those checked cannot do without: a new one they import, or one that
  // still imports a file deleted here. The commit would break the branch (test of 2026-12-15, K8).
  const missing = drafts.drafts.flatMap((draft, position) => {
    if (checked.includes(draft)) return [];
    const isNew = draft.kind === "added";
    const before = fileTexts[position]?.data;
    const others = drafts.drafts.flatMap((other, at) => {
      if (!checked.includes(other)) return [];
      const needs = isNew
        ? draftTexts[at]?.data?.encoding === "utf-8" &&
          importsFile(other.path, draftTexts[at].data, draft.path)
        : other.kind === "deleted" &&
          before?.encoding === "utf-8" &&
          importsFile(draft.path, before, other.path);
      return needs ? [fileName(other.path)] : [];
    });
    return others.length > 0 ? [{ path: draft.path, position, isNew, others, draft }] : [];
  });

  // The durable workflows whose change breaks their runs under way (ADR 0022): the commit keeps
  // their old code beside them and raises their version, as said before it is made.
  const raises = drafts.drafts.flatMap((draft, position) => {
    const found = changes[position];
    if (draft.kind !== "modified" || found?.state !== "diff" || !checked.includes(draft)) return [];
    const raise = versionRaise({ path: draft.path, before: found.before, after: found.after });
    return raise ? [{ ...raise, path: draft.path, before: found.before }] : [];
  });
  const deletes = checked.some((draft) => draft.kind === "deleted");
  // The modules of the branch's workflows: where a kept version is listed. And the code of the
  // versions its files hold, for those deleted.
  const elementIndex = useReadElementIndex(
    project.id,
    { branch },
    { query: { enabled: open && (raises.length > 0 || deletes), staleTime: 30_000 } },
  );
  const after = useIndexWithDrafts(project.id, branch, { enabled: open && deletes }).data;
  // The versions of durable workflows this commit leaves without code: a file only moved has it at
  // its new place.
  const dropped = (elementIndex.data?.elements ?? []).flatMap((element) => {
    if (element.kind !== "workflow" || element.trigger?.type === "http") return [];
    const { path, slug, version } = element;
    const goes = checked.some((draft) => draft.kind === "deleted" && draft.path === path);
    const stays = after?.elements.some(
      (other) => other.kind === "workflow" && other.slug === slug && other.version === version,
    );
    // Its deletion took it out of its module too: both are given up together.
    const undeclared = (element.modules ?? []).filter((module) =>
      drafts.drafts.some((draft) => draft.path === module),
    );
    return goes && stays === false && slug !== undefined
      ? [{ path, slug, version, undeclared }]
      : [];
  });
  const readings = useEnvironmentReadings(
    project.id,
    project.environments,
    open && dropped.length > 0,
  );
  const stranded = dropped.flatMap((code) => {
    const left = runsLeftOf(code.slug, code.version, readings);
    return left.length > 0 ? [{ ...code, left }] : [];
  });

  /**
   * Writes, as drafts, what each raise keeps: the old code, the new number, the module. Gives the
   * paths to commit with them, or a failure that stops the commit.
   */
  const keepVersions = async (): Promise<{ paths: string[] } | { failure: string }> => {
    const paths: string[] = [];
    for (const raise of raises) {
      const workflow = elementIndex.data?.elements.find(
        (element) => element.kind === "workflow" && element.path === raise.path,
      );
      const modulePath = workflow?.kind === "workflow" ? workflow.modules?.[0] : undefined;
      if (modulePath === undefined) {
        return {
          failure: elementIndex.data
            ? `Aucun module ne déclare ${raise.path} : la version ${raise.kept} ne peut pas être gardée.`
            : "Les modules du projet se lisent encore : réessayez dans un instant.",
        };
      }
      const moduleSettled = await settledFile(project.id, branch, modulePath);
      if ("failure" in moduleSettled) return moduleSettled;
      const workflowSettled = await settledFile(project.id, branch, raise.path);
      if ("failure" in workflowSettled) return workflowSettled;
      const moduleNow = moduleSettled.shown;
      const workflowNow = workflowSettled.shown;
      if (!moduleNow || !workflowNow) {
        return {
          failure: `${moduleNow ? raise.path : modulePath} ne se lit plus : rien n'est commité.`,
        };
      }
      const kept = keepVersion({
        path: raise.path,
        before: raise.before,
        after: workflowNow.text,
        module: { path: modulePath, text: moduleNow.text },
      });
      if (kept === undefined) continue;
      if ("refused" in kept) return { failure: kept.refused };
      await saveCreation({
        projectId: project.id,
        branch,
        drafts,
        files: kept.files,
        read: new Map([
          [modulePath, moduleNow],
          [raise.path, workflowNow],
        ]),
        queryClient,
      });
      paths.push(...kept.files.map((file) => file.path));
    }
    return { paths };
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
      // After a save of the editor on its way, and in place of one that waits.
      const ran = await draftQueue(project.id, branch, path).giveUp(() =>
        discardDraft(project.id, { branch, path }),
      );
      refresh();
      if (ran) onDiscarded(path);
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
      setErrors(fieldErrors(parsed.error.issues));
      return;
    }
    const titleProblem = commitTitleProblem(parsed.data.message, convention);
    if (titleProblem !== undefined) {
      setErrors({ message: titleProblem });
      return;
    }
    setErrors({});
    setSending(true);
    try {
      const keeping = await keepVersions();
      if ("failure" in keeping) {
        setFailure(keeping.failure);
        refresh();
        return;
      }
      const done = await commitDrafts(project.id, {
        ...parsed.data,
        paths: [...new Set([...parsed.data.paths, ...keeping.paths])],
      });
      setPreferences({ author: parsed.data.author });
      announce(
        `${countOf(done.committed.length, "fichier commité", "fichiers commités")} sur ${branch} : ${done.commit.slice(0, 7)}${done.pushed ? ", poussé" : ""}.`,
      );
      setMessage("");
      // What was left out of this commit is what the next one is for.
      setUnchecked(new Set());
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
  const diff = index === -1 ? undefined : changes[index];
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
            const found = changes[position];
            const counts = found?.state === "diff" ? found.counts : undefined;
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
                  id={`${id}-file-${position}`}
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
            {shown === undefined || diff === undefined ? null : diff.state === "loading" ? (
              <p className="p-3 font-sans text-sm text-muted-foreground">
                Lecture des changements…
              </p>
            ) : diff.state === "failed" ? (
              <div className="p-3 font-sans text-sm">
                <LoadError onRetry={diff.retry}>
                  Les changements de ce fichier n'ont pas pu se lire.{" "}
                  {repositoryRefusal(diff.error)}
                </LoadError>
              </div>
            ) : diff.state === "gone" ? (
              <p className="p-3 font-sans text-sm">
                {diff.what === "draft"
                  ? "Ce brouillon n'existe plus : il a été commité ou abandonné entre-temps."
                  : `Ce fichier n'est plus sur la branche ${branch} : fusionnez votre brouillon dans l'éditeur.`}
              </p>
            ) : diff.state === "binary" ? (
              <p className="p-3 font-sans text-sm">
                Fichier binaire ({sizeOf(diff.size)}) : ses changements ne se montrent pas ici.
              </p>
            ) : diff.lines === null ? (
              <p className="p-3 font-sans text-sm">Trop de changements pour les montrer ici.</p>
            ) : (
              <DiffTable path={shown.path} compared={diff} lines={diff.lines} />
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
          <Textarea
            id={`${id}-message`}
            value={message}
            rows={3}
            placeholder="feat(commandes): prévenir le client à l'expédition"
            aria-invalid={errors.message !== undefined}
            aria-describedby={convention.kind === "none" ? undefined : `${id}-convention`}
            onChange={(event) => setMessage(event.target.value)}
          />
          {convention.kind !== "none" && (
            <FieldDescription id={`${id}-convention`}>
              {convention.kind === "conventional" ? (
                "Le projet suit Conventional Commits : type(portée): description."
              ) : (
                <>
                  Le titre suit l'expression du projet :{" "}
                  <code className="font-mono">{convention.pattern}</code>
                </>
              )}
            </FieldDescription>
          )}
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
        {raises.length > 0 && (
          <div className="flex flex-col gap-1 text-sm">
            <ul aria-label="Nouvelles versions" className="flex flex-col gap-1">
              {raises.map((raise) => (
                <li key={raise.path} className="rounded-lg bg-muted/60 px-3 py-2">
                  <span className="font-medium">{raise.slug}</span> passe en version {raise.version}{" "}
                  : {raise.reasons.join(", ")}. Un run garde jusqu'au bout le code avec lequel il a
                  démarré : l'ancien code reste dans{" "}
                  <code className="font-mono">{fileName(raise.keptPath)}</code> pour les runs en
                  cours.
                </li>
              ))}
            </ul>
            <p>
              {/* In a tab of its own: the dialog and what it is about to commit stay. */}
              <Link {...versionsHelpLink()} target="_blank" className={textLink}>
                Comment marchent les versions
              </Link>
            </p>
          </div>
        )}
        {flagged.length > 0 && (
          <div className="flex flex-col gap-1 rounded-lg bg-status-failed/12 px-3 py-2 text-sm">
            <ul aria-label="Erreurs TypeScript" className="flex flex-col gap-1">
              {flagged.map(({ path, count }) => (
                <li key={path}>
                  {countOf(count, "erreur")} TypeScript dans{" "}
                  <button type="button" className={textLink} onClick={() => onOpenFile(path)}>
                    {fileName(path)}
                  </button>
                </li>
              ))}
            </ul>
            <p className="text-muted-foreground">
              Les vérifications du commit les trouveront aussi. Seuls les fichiers ouverts dans
              l'éditeur sont comptés.
            </p>
          </div>
        )}
        {stranded.length > 0 && (
          <ul
            aria-label="Runs sans leur code"
            className="flex flex-col gap-1 rounded-lg bg-status-failed/12 px-3 py-2 text-sm"
          >
            {stranded.map(({ path, undeclared, ...said }) => (
              <li key={path}>
                <span className="font-medium">{fileName(path)}</span> est supprimé, et{" "}
                <RunsLeftSaid {...said} /> Pour le garder, abandonnez son changement
                {undeclared.length > 0 && ` et celui de ${names.format(undeclared.map(fileName))}`}.
              </li>
            ))}
          </ul>
        )}
        {missing.length > 0 && (
          <div className="flex flex-col gap-1 rounded-lg bg-status-failed/12 px-3 py-2 text-sm">
            <ul aria-label="Fichiers qui manquent" className="flex flex-col gap-1">
              {missing.map(({ path, position, isNew, others, draft }) => (
                <li key={path} className="flex flex-wrap items-center gap-x-2">
                  <span>
                    <span className="font-medium">{fileName(path)}</span> n'est pas coché :{" "}
                    {isNew
                      ? `${names.format(others)} ${others.length > 1 ? "en ont" : "en a"} besoin.`
                      : `il importe encore ${names.format(others)}, que ce commit supprime.`}
                  </span>
                  {ready(draft) && (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      aria-label={`L'ajouter : ${path}`}
                      onClick={() => {
                        setUnchecked((current) => {
                          const next = new Set(current);
                          next.delete(path);
                          return next;
                        });
                        // This button goes: the focus stays in the dialog, on what it checked.
                        document.getElementById(`${id}-file-${position}`)?.focus();
                      }}
                    >
                      L'ajouter
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-muted-foreground">
              Les vérifications de ce commit échoueront, et Dev gardera le code d'avant.
            </p>
          </div>
        )}
        <FormError message={failure} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Dialog.Close render={<Button variant="ghost" />} disabled={sending}>
            Fermer
          </Dialog.Close>
          <Button type="submit" disabled={sending || checked.length === 0}>
            <GitCommitHorizontal aria-hidden />
            {sending
              ? "Commit…"
              : `Commiter ${countOf(checked.length, "fichier")}${flagged.length + missing.length + stranded.length > 0 ? " quand même" : ""}`}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}
