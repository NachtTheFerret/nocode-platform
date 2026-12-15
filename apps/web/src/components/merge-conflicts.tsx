import { Dialog } from "@base-ui/react/dialog";
import { hasConflictMarks } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { lazy, type RefObject, Suspense, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  getCompareMergeRequestQueryKey,
  getGetMergeConflictQueryKey,
  getGetRepositoryQueryKey,
  getListMergeConflictsQueryKey,
  resolveMergeConflicts,
  useGetMergeConflict,
  useListMergeConflicts,
} from "#src/api/generated/api";
import type { MergeConflicts, MergeRequest, Project } from "#src/api/generated/api.schemas";
import { DiffTable } from "#src/components/diff-table";
import { LoadError } from "#src/components/load-state";
import { repositoryRefusal } from "#src/components/repository-refusal";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { Segmented } from "#src/components/ui/segmented";
import { diffLines } from "#src/lib/diff";
import { fileName, folderOf, languageOf } from "#src/lib/files";
import { setPreferences, usePreference } from "#src/lib/preferences";
import { cn } from "#src/lib/utils";

const FileEditor = lazy(() => import("#src/components/file-editor"));

type ConflictFile = MergeConflicts["files"][number];

/**
 * What was chosen for a file: as a branch has it, or the text written. The text stays while a
 * branch's version is looked at, and is there to come back to.
 */
interface Choice {
  use: "source" | "target" | "text";
  text?: string | undefined;
}

/** A choice holds for the three texts it was made on: a file changed since is chosen again. */
const keyOf = (file: ConflictFile) => `${file.path}\n${file.revision}`;

/**
 * « Régler les conflits » (K27): the two versions of each file both branches changed, and what to
 * keep of them, saved as one commit on the source. Its choices outlive the dialog: closed by
 * mistake, it opens again on them. The branch of a protected environment takes no commit: where to
 * settle them is said instead.
 */
export function ResolveConflicts({
  project,
  request,
  focusAfter,
}: {
  project: Project;
  request: MergeRequest;
  /** What takes the focus once they are settled, and the button with them. */
  focusAfter: RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation("repository");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<ReadonlyMap<string, Choice>>(new Map());
  const settled = useRef(false);
  const { source, target } = request;
  const environment = project.environments.find((one) => one.protected && one.branch === source);
  if (environment) {
    return <p>{t("conflicts.protected", { source, target, environment: environment.name })}</p>;
  }
  return (
    <div>
      <Button variant="outline" onClick={() => setOpen(true)}>
        {t("conflicts.open")}
      </Button>
      <DialogShell
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
        finalFocus={() => !settled.current}
        className="flex max-h-[min(calc(100dvh-2rem),56rem)] w-[min(calc(100vw-2rem),80rem)] max-w-none flex-col gap-4 overflow-auto p-5"
      >
        <div className="flex flex-col gap-1">
          <Dialog.Title className="text-base font-semibold">
            {t("conflicts.title", { source, target })}
          </Dialog.Title>
          <Dialog.Description className="text-sm text-muted-foreground">
            {t("conflicts.description", { source, target })}
          </Dialog.Description>
        </div>
        <Conflicts
          project={project}
          request={request}
          choices={choices}
          onChoose={(file, choice) =>
            setChoices((current) => new Map(current).set(keyOf(file), choice))
          }
          busy={busy}
          onBusy={setBusy}
          onSettled={() => {
            settled.current = true;
            setOpen(false);
            // Once the dialog is gone, and the button that opened it: after this frame.
            requestAnimationFrame(() => focusAfter.current?.focus());
          }}
        />
      </DialogShell>
    </div>
  );
}

function Conflicts({
  project,
  request,
  choices,
  onChoose,
  busy,
  onBusy,
  onSettled,
}: {
  project: Project;
  request: MergeRequest;
  choices: ReadonlyMap<string, Choice>;
  onChoose: (file: ConflictFile, choice: Choice) => void;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onSettled: () => void;
}) {
  const { t } = useTranslation(["repository", "common"]);
  const id = useId();
  const queryClient = useQueryClient();
  const savedAuthor = usePreference((preferences) => preferences.author);
  const [author, setAuthor] = useState(savedAuthor);
  const [selected, setSelected] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const { source, target, number } = request;
  // Never from the cache: either branch may have moved since it was last read.
  const read = useListMergeConflicts(project.id, number, { query: { gcTime: 0 } });

  if (read.data === undefined) {
    return read.isError ? (
      <LoadError onRetry={() => void read.refetch()}>
        {t("conflicts.unreadable", { reason: repositoryRefusal(read.error) })}
      </LoadError>
    ) : (
      <p role="status" className="text-sm text-muted-foreground">
        {t("conflicts.reading")}
      </p>
    );
  }

  const { files } = read.data;
  const shown = files.find((file) => file.path === selected) ?? files[0];
  const marked = (choice: Choice | undefined) =>
    choice?.use === "text" && hasConflictMarks(choice.text ?? "", source, target);
  const isSettled = (file: ConflictFile) => {
    const choice = choices.get(keyOf(file));
    return file.settles && choice !== undefined && !marked(choice);
  };
  const done = files.filter(isSettled).length;
  const elsewhere = files.filter((file) => !file.settles);
  const authorMissing = savedAuthor.name.trim() === "" || savedAuthor.email.trim() === "";
  const ready =
    files.length > 0 &&
    done === files.length &&
    author.name.trim() !== "" &&
    author.email.trim() !== "";

  const save = async () => {
    setFailure(undefined);
    onBusy(true);
    setPreferences({ author });
    try {
      await resolveMergeConflicts(project.id, number, {
        expected: { source: read.data.source.head, target: read.data.target.head },
        author,
        files: files.map((file) => {
          const { use, text = "" } = choices.get(keyOf(file))!;
          return use === "text"
            ? { path: file.path, content: text }
            : { path: file.path, keep: use };
        }),
      });
      onSettled();
    } catch (error) {
      const problem = (error as { info?: { problem?: string } }).info?.problem;
      setFailure(
        problem === "branch_moved" || problem === "remote_moved" || problem === "up_to_date"
          ? t("conflicts.moved")
          : problem === "merge_conflict"
            ? t("conflicts.left")
            : repositoryRefusal(error),
      );
      void queryClient.invalidateQueries({
        queryKey: getListMergeConflictsQueryKey(project.id, number),
      });
    } finally {
      onBusy(false);
      // Refused, the tool may have taken the branches of the remote: read again either way.
      void queryClient.invalidateQueries({
        queryKey: getCompareMergeRequestQueryKey(project.id, number),
      });
      void queryClient.invalidateQueries({ queryKey: getGetRepositoryQueryKey(project.id) });
    }
  };

  const statusOf = (file: ConflictFile) => {
    const choice = choices.get(keyOf(file));
    if (!file.settles) return t("conflicts.status.elsewhere");
    if (choice === undefined) return t("conflicts.status.none");
    if (marked(choice)) return t("conflicts.status.marks");
    if (choice.use === "text") return t("conflicts.status.text");
    const branch = choice.use === "source" ? source : target;
    return file[choice.use] === "absent"
      ? t("conflicts.status.deleted", { branch })
      : t("conflicts.status.kept", { branch });
  };
  const kindOf = (file: ConflictFile) =>
    file.source === "absent"
      ? t("conflicts.kind.deleted", { by: source, other: target })
      : file.target === "absent"
        ? t("conflicts.kind.deleted", { by: target, other: source })
        : file.base === "absent"
          ? t("conflicts.kind.added")
          : t("conflicts.kind.modified");

  return (
    <form
      noValidate
      className="flex min-h-0 flex-1 flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (ready && !busy) void save();
      }}
    >
      {files.length === 0 && <p className="text-sm">{t("conflicts.none")}</p>}
      <div className="grid min-h-0 flex-1 gap-4 md:grid-cols-[minmax(14rem,20rem)_minmax(0,1fr)]">
        <ul aria-label={t("conflicts.files")} className="flex min-h-0 flex-col gap-1 overflow-auto">
          {files.map((file) => (
            <li key={file.path}>
              <button
                type="button"
                aria-pressed={file.path === shown?.path}
                onClick={() => setSelected(file.path)}
                className={cn(
                  "flex w-full min-w-0 flex-col items-start rounded-lg border p-2 text-left",
                  file.path === shown?.path && "border-primary",
                )}
              >
                <span className="w-full truncate text-sm font-medium">{fileName(file.path)}</span>
                <span className="w-full truncate font-mono text-xs text-muted-foreground">
                  {folderOf(file.path) || t("conflicts.root")}
                </span>
                <span className="text-xs">{kindOf(file)}</span>
                <span
                  className={cn(
                    "text-xs font-medium",
                    isSettled(file) ? "text-status-completed" : "text-destructive",
                  )}
                >
                  {statusOf(file)}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {shown && (
          <ConflictPane
            key={keyOf(shown)}
            project={project}
            request={request}
            file={shown}
            choice={choices.get(keyOf(shown))}
            locked={busy}
            onChoose={(choice) => onChoose(shown, choice)}
          />
        )}
      </div>
      {elsewhere.length > 0 && (
        <p className="text-sm">
          {t("conflicts.elsewhere", {
            count: elsewhere.length,
            files: elsewhere.map((file) => file.path).join(", "),
          })}
        </p>
      )}
      {authorMissing && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor={`${id}-name`}>{t("conflicts.author")}</FieldLabel>
            <Input
              id={`${id}-name`}
              value={author.name}
              autoComplete="name"
              onChange={(event) => setAuthor({ ...author, name: event.target.value })}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-email`}>{t("conflicts.email")}</FieldLabel>
            <Input
              id={`${id}-email`}
              type="email"
              value={author.email}
              autoComplete="email"
              onChange={(event) => setAuthor({ ...author, email: event.target.value })}
            />
          </Field>
        </div>
      )}
      {failure !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
        <p role="status" className="mr-auto text-sm text-muted-foreground">
          {t("conflicts.progress", { done, total: files.length })}
        </p>
        <Dialog.Close render={<Button variant="ghost" />} disabled={busy}>
          {t("common:actions.close")}
        </Dialog.Close>
        <Button type="submit" disabled={!ready || busy}>
          {busy ? t("conflicts.saving") : t("conflicts.save", { source })}
        </Button>
      </div>
    </form>
  );
}

/** One file: what to keep of it, over its two versions, or over the text to write. */
function ConflictPane({
  project,
  request,
  file,
  choice,
  locked,
  onChoose,
}: {
  project: Project;
  request: MergeRequest;
  file: ConflictFile;
  choice: Choice | undefined;
  locked: boolean;
  onChoose: (choice: Choice) => void;
}) {
  const { t } = useTranslation("repository");
  const title = useId();
  const { source, target, number } = request;
  const query = { path: file.path };
  const read = useGetMergeConflict(project.id, number, query, {
    query: {
      // Of the texts listed: a file that changed since is read again.
      queryKey: [...getGetMergeConflictQueryKey(project.id, number, query), file.revision],
      staleTime: Infinity,
    },
  });
  const texts = read.data;
  const written = choice?.use === "text" ? choice.text : undefined;
  const isText = file.source === "text" || file.target === "text";
  const keep = (side: "source" | "target", branch: string) => ({
    value: side,
    label:
      file[side] === "absent"
        ? t("conflicts.deleteAs", { branch })
        : t("conflicts.keep", { branch }),
  });
  return (
    <section aria-labelledby={title} className="flex min-h-0 min-w-0 flex-col rounded-lg border">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <h3 id={title} className="min-w-0 flex-1 font-mono text-xs break-all">
          {file.path}
        </h3>
        {file.settles && (
          <Segmented<"source" | "target" | "text" | "">
            label={t("conflicts.choice", { path: file.path })}
            size="sm"
            value={choice?.use ?? ""}
            disabled={locked}
            options={[
              keep("source", source),
              keep("target", target),
              ...(isText && texts !== undefined
                ? [{ value: "text" as const, label: t("conflicts.write") }]
                : []),
            ]}
            onChange={(value) => {
              if (value === "" || texts === undefined) return;
              const text = choice?.text;
              onChoose({
                use: value,
                text:
                  value === "text"
                    ? (text ?? texts.merged ?? texts.source ?? texts.target ?? "")
                    : text,
              });
            }}
          />
        )}
      </div>
      {texts === undefined ? (
        read.isError ? (
          <div className="p-3 text-sm">
            <LoadError onRetry={() => void read.refetch()}>
              {t("conflicts.fileUnreadable", { reason: repositoryRefusal(read.error) })}
            </LoadError>
          </div>
        ) : (
          <p role="status" className="p-3 text-sm text-muted-foreground">
            {t("conflicts.reading")}
          </p>
        )
      ) : written !== undefined ? (
        <>
          <p className="border-b px-3 py-2 text-xs text-muted-foreground">
            {t("conflicts.writeHint", { source, target })}
          </p>
          <div className="h-[24rem] min-h-0">
            <Suspense
              fallback={
                <p role="status" className="p-3 text-sm text-muted-foreground">
                  {t("conflicts.editorLoading")}
                </p>
              }
            >
              <FileEditor
                text={written}
                language={languageOf(file.path)}
                readOnly={locked}
                labelledBy={title}
                onChange={(text) => onChoose({ use: "text", text })}
                onCursor={() => {}}
                onReady={(editor) => editor.focus()}
              />
            </Suspense>
          </div>
        </>
      ) : (
        <div className="grid min-h-0 flex-1 overflow-auto lg:grid-cols-2 lg:divide-x">
          <Version
            title={t("conflicts.ofSource", { branch: source })}
            path={file.path}
            side={file.source}
            before={texts.base}
            text={texts.source}
          />
          <Version
            title={t("conflicts.ofTarget", { branch: target })}
            path={file.path}
            side={file.target}
            before={texts.base}
            text={texts.target}
          />
        </div>
      )}
    </section>
  );
}

/** What a branch made of the file, from the commit both branches come from. */
function Version({
  title,
  path,
  side,
  before,
  text,
}: {
  title: string;
  path: string;
  side: ConflictFile["source"];
  before: string | null;
  text: string | null;
}) {
  const { t } = useTranslation("repository");
  const id = useId();
  const from = before ?? "";
  // Made once per pair of texts: the React Compiler keeps it while they stay the same.
  const lines = text === null ? undefined : diffLines(from, text);
  return (
    <section aria-labelledby={id} className="min-w-0">
      <h4 id={id} className="border-b px-3 py-1.5 text-xs font-medium">
        {title}
      </h4>
      {side === "absent" ? (
        <p className="p-3 text-sm">{t("conflicts.deletedBy")}</p>
      ) : text === null ? (
        <p className="p-3 text-sm">{t("conflicts.binary")}</p>
      ) : lines ? (
        <div className="font-mono text-xs leading-5">
          <DiffTable path={path} compared={{ before: from, after: text }} lines={lines} />
        </div>
      ) : (
        <p className="p-3 text-sm">{t("conflicts.tooLarge")}</p>
      )}
    </section>
  );
}
