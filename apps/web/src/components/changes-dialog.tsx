import { Checkbox } from "@base-ui/react/checkbox";
import { Dialog } from "@base-ui/react/dialog";
import {
  importTargets,
  kindOfPath,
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
import { useTranslation, Trans } from "react-i18next";

import {
  commitDrafts,
  discardDraft,
  getReadDraftQueryOptions,
  getReadRepositoryFileQueryOptions,
  useGetRepository,
  useReadElementIndex,
} from "#src/api/generated/api";
import type { Draft, Drafts, DraftsDraftsItem, Project } from "#src/api/generated/api.schemas";
import { DataChanges, loses, useDataChanges } from "#src/components/data-changes";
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
import { i18n } from "#src/i18n/i18n";
import { announce } from "#src/lib/announce";
import { countChanges, type DiffLine, diffLines } from "#src/lib/diff";
import { draftQueue } from "#src/lib/draft-queue";
import { fieldErrors } from "#src/lib/field-errors";
import { fileName, folderOf } from "#src/lib/files";
import { sizeOf, listOf } from "#src/lib/format";
import { versionsHelpLink } from "#src/lib/links";
import { setPreferences, usePreference } from "#src/lib/preferences";
import { runsLeftOf } from "#src/lib/retiring";
import { saidText } from "#src/lib/said";
import { cn } from "#src/lib/utils";

const LETTERS = { added: "A", modified: "M", deleted: "D" } as const;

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
    return i18n.t("editor:commit.refused.stale");
  }
  if (problem === "draft_conflicts") {
    return i18n.t("editor:commit.refused.conflicts");
  }
  if (problem === "branch_moved") {
    return i18n.t("editor:commit.refused.moved");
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
  const { t } = useTranslation(["editor", "common", "requests"]);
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
  // What the person agreed to lose, as it was said: asked again once something else goes.
  const [agreed, setAgreed] = useState<string>();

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

  // Dev, when it runs this branch: the commit deploys it, and its migration is applied at once.
  const dev = project.environments.find(
    (environment) => environment.deployedByTool && (environment.branch ?? "dev") === branch,
  );
  const data = useDataChanges(
    project.id,
    dev,
    drafts.drafts.flatMap((draft, position) => {
      const found = changes[position];
      return checked.includes(draft) && found?.state === "diff"
        ? [{ path: draft.path, before: found.before, after: found.after }]
        : [];
    }),
    open,
  );
  // What a table not read yet would lose is not known: the commit waits for it.
  const tablesReading = drafts.drafts.some(
    (draft, position) =>
      checked.includes(draft) &&
      kindOfPath(draft.path) === "table" &&
      changes[position]?.state === "loading",
  );
  // On another branch nothing is lost yet: its merge says it again, before it is made.
  const lost = dev ? data.filter(loses) : [];
  const lostNow = JSON.stringify(lost.map(({ table, column }) => [table, column]));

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
            ? t("commit.noModule", { path: raise.path, version: raise.kept })
            : t("commit.modulesReading"),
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
          failure: t("commit.unread", { path: moduleNow ? raise.path : modulePath }),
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
    if (lost.length > 0 && agreed !== lostNow) {
      setErrors({ lost: t("commit.data.agreeFirst") });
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
        i18n.t(done.pushed ? "editor:commit.donePushed" : "editor:commit.done", {
          count: done.committed.length,
          branch,
          commit: done.commit.slice(0, 7),
        }),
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
          <Trans
            t={t}
            i18nKey="commit.title"
            values={{ branch }}
            components={{ code: <code className="font-mono" /> }}
          />
        </Dialog.Title>
        <Dialog.Description className="text-sm text-muted-foreground">
          {drafts.drafts.length === 0
            ? t("commit.noDrafts")
            : t("commit.hint", { count: drafts.drafts.length })}
        </Dialog.Description>
      </div>

      <div className="grid min-h-0 flex-1 gap-4 md:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]">
        <ul aria-label={t("files.title")} className="flex min-h-0 flex-col gap-1 overflow-auto">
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
                  aria-label={t("commit.one", { path: draft.path })}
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
                    <span className="sr-only">
                      {t("common:labelled", { label: t(`drafts.kinds.${draft.kind}`), text: "" })}
                    </span>
                    <span className="truncate font-medium">{fileName(draft.path)}</span>
                    {counts && (
                      <span className="ml-auto shrink-0 font-mono text-xs">
                        <span className="text-status-completed">+{counts.added}</span>{" "}
                        <span className="text-destructive">−{counts.removed}</span>
                      </span>
                    )}
                  </span>
                  <span className="w-full truncate font-mono text-xs text-muted-foreground">
                    {folderOf(draft.path) || t("files.root")}
                  </span>
                  {!isReady && (
                    <span className="text-xs text-destructive">
                      {draft.stale ? t("commit.toMerge") : t("commit.toResolve")}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>

        <section
          aria-label={t("commit.differences")}
          className="flex min-h-0 flex-col rounded-lg border"
        >
          {shown && (
            <div className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{shown.path}</span>
              <Button variant="ghost" size="sm" onClick={() => onOpenFile(shown.path)}>
                {t("common:actions.openInEditor")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void giveUp(shown.path)}>
                <Undo2 aria-hidden /> {t("commit.discard")}
              </Button>
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-auto font-mono text-xs leading-5">
            {shown === undefined || diff === undefined ? null : diff.state === "loading" ? (
              <p className="p-3 font-sans text-sm text-muted-foreground">
                {t("requests:files.reading")}
              </p>
            ) : diff.state === "failed" ? (
              <div className="p-3 font-sans text-sm">
                <LoadError onRetry={diff.retry}>
                  {t("requests:files.unread", { reason: repositoryRefusal(diff.error) })}
                </LoadError>
              </div>
            ) : diff.state === "gone" ? (
              <p className="p-3 font-sans text-sm">
                {diff.what === "draft" ? t("commit.draftGone") : t("commit.fileGone", { branch })}
              </p>
            ) : diff.state === "binary" ? (
              <p className="p-3 font-sans text-sm">
                {t("requests:files.binary", { size: sizeOf(diff.size) })}
              </p>
            ) : diff.lines === null ? (
              <p className="p-3 font-sans text-sm">{t("requests:files.tooMany")}</p>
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
          <FieldLabel htmlFor={`${id}-message`}>{t("commit.message")}</FieldLabel>
          <Textarea
            id={`${id}-message`}
            value={message}
            rows={3}
            placeholder={t("commit.example")}
            aria-invalid={errors.message !== undefined}
            aria-describedby={convention.kind === "none" ? undefined : `${id}-convention`}
            onChange={(event) => setMessage(event.target.value)}
          />
          {convention.kind !== "none" && (
            <FieldDescription id={`${id}-convention`}>
              {convention.kind === "conventional" ? (
                t("commit.conventional")
              ) : (
                <Trans
                  t={t}
                  i18nKey="commit.pattern"
                  values={{ pattern: convention.pattern }}
                  components={{ code: <code className="font-mono" /> }}
                />
              )}
            </FieldDescription>
          )}
          {errors.message !== undefined && <FieldError errors={[{ message: errors.message }]} />}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field data-invalid={errors["author.name"] !== undefined}>
            <FieldLabel htmlFor={`${id}-name`}>{t("requests:author")}</FieldLabel>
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
            <FieldLabel htmlFor={`${id}-email`}>{t("requests:email")}</FieldLabel>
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
            <ul aria-label={t("commit.versions")} className="flex flex-col gap-1">
              {raises.map((raise) => (
                <li key={raise.path} className="rounded-lg bg-muted/60 px-3 py-2">
                  <Trans
                    t={t}
                    i18nKey="commit.raise"
                    values={{
                      slug: raise.slug,
                      version: raise.version,
                      reasons: raise.reasons.map(saidText).join(", "),
                      file: fileName(raise.keptPath),
                    }}
                    components={{
                      b: <span className="font-medium" />,
                      code: <code className="font-mono" />,
                    }}
                  />
                </li>
              ))}
            </ul>
            <p>
              {/* In a tab of its own: the dialog and what it is about to commit stay. */}
              <Link {...versionsHelpLink()} target="_blank" className={textLink}>
                {t("commit.versionsHelp")}
              </Link>
            </p>
          </div>
        )}
        {flagged.length > 0 && (
          <div className="flex flex-col gap-1 rounded-lg bg-status-failed/12 px-3 py-2 text-sm">
            <ul aria-label={t("commit.typeErrors")} className="flex flex-col gap-1">
              {flagged.map(({ path, count }) => (
                <li key={path}>
                  <Trans
                    t={t}
                    i18nKey="commit.errors"
                    count={count}
                    values={{ file: fileName(path) }}
                    components={{
                      to: (
                        <button
                          type="button"
                          className={textLink}
                          onClick={() => onOpenFile(path)}
                        />
                      ),
                    }}
                  />
                </li>
              ))}
            </ul>
            <p className="text-muted-foreground">{t("commit.errorsHint")}</p>
          </div>
        )}
        {stranded.length > 0 && (
          <ul
            aria-label={t("commit.stranded")}
            className="flex flex-col gap-1 rounded-lg bg-status-failed/12 px-3 py-2 text-sm"
          >
            {stranded.map(({ path, undeclared, ...said }) => (
              <li key={path}>
                <Trans
                  t={t}
                  i18nKey={undeclared.length > 0 ? "commit.strandedWith" : "commit.strandedOne"}
                  values={{ file: fileName(path), others: listOf(undeclared.map(fileName)) }}
                  components={{
                    b: <span className="font-medium" />,
                    runs: <RunsLeftSaid {...said} />,
                  }}
                />
              </li>
            ))}
          </ul>
        )}
        {missing.length > 0 && (
          <div className="flex flex-col gap-1 rounded-lg bg-status-failed/12 px-3 py-2 text-sm">
            <ul aria-label={t("commit.missing")} className="flex flex-col gap-1">
              {missing.map(({ path, position, isNew, others, draft }) => (
                <li key={path} className="flex flex-wrap items-center gap-x-2">
                  <span>
                    <Trans
                      t={t}
                      i18nKey={isNew ? "commit.needed" : "commit.importing"}
                      count={others.length}
                      values={{ file: fileName(path), others: listOf(others) }}
                      components={{ b: <span className="font-medium" /> }}
                    />
                  </span>
                  {ready(draft) && (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      aria-label={t("commit.addNamed", { path })}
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
                      {t("commit.add")}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-muted-foreground">{t("commit.missingHint")}</p>
          </div>
        )}
        {data.length > 0 && <DataChanges changes={data} inDev={dev !== undefined} />}
        {lost.length > 0 && (
          <div className="flex flex-col gap-1">
            <div className="flex items-start gap-2 text-sm">
              <Checkbox.Root
                id={`${id}-lost`}
                checked={agreed === lostNow}
                aria-invalid={errors.lost !== undefined}
                aria-describedby={errors.lost === undefined ? undefined : `${id}-lost-error`}
                onCheckedChange={(next) => {
                  setAgreed(next ? lostNow : undefined);
                  setErrors(({ lost: _lost, ...others }) => others);
                }}
                className="hit-area mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border border-input data-[checked]:border-primary data-[checked]:bg-primary"
              >
                <Checkbox.Indicator className="text-primary-foreground">
                  <Check aria-hidden className="size-3" />
                </Checkbox.Indicator>
              </Checkbox.Root>
              <label htmlFor={`${id}-lost`}>{t("commit.data.agree")}</label>
            </div>
            {errors.lost !== undefined && (
              <FieldError id={`${id}-lost-error`} errors={[{ message: errors.lost }]} />
            )}
          </div>
        )}
        <FormError message={failure} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Dialog.Close render={<Button variant="ghost" />} disabled={sending}>
            {t("common:actions.close")}
          </Dialog.Close>
          <Button type="submit" disabled={sending || checked.length === 0 || tablesReading}>
            <GitCommitHorizontal aria-hidden />
            {sending
              ? t("commit.committing")
              : t(
                  flagged.length + missing.length + stranded.length > 0 ||
                    data.some(({ rows }) => rows !== 0)
                    ? "commit.submitAnyway"
                    : "commit.submit",
                  { count: checked.length },
                )}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}
