import { Dialog } from "@base-ui/react/dialog";
import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  getCompareMergeRequestQueryKey,
  getGetMergeConflictQueryOptions,
  getGetRepositoryQueryKey,
  getListMergeConflictsQueryKey,
  resolveMergeConflicts,
  useListMergeConflicts,
} from "#src/api/generated/api";
import type { MergeRequest, Project } from "#src/api/generated/api.schemas";
import {
  type Choice,
  type Choices,
  chosenFiles,
  CommitAuthorFields,
  type ConflictFile,
  ConflictFiles,
  type ConflictSides,
  isSigned,
  settledCount,
  withChoice,
} from "#src/components/conflict-files";
import { LoadError } from "#src/components/load-state";
import { repositoryRefusal } from "#src/components/repository-refusal";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { setPreferences, usePreference } from "#src/lib/preferences";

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
  const [choices, setChoices] = useState<Choices>(new Map());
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
          onChoose={(file, choice) => setChoices((current) => withChoice(current, file, choice))}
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
  choices: Choices;
  onChoose: (file: ConflictFile, choice: Choice) => void;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onSettled: () => void;
}) {
  const { t } = useTranslation(["repository", "common"]);
  const queryClient = useQueryClient();
  const savedAuthor = usePreference((preferences) => preferences.author);
  const [author, setAuthor] = useState(savedAuthor);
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
  const sides: ConflictSides = {
    source: { name: source, mark: source, title: t("conflicts.ofSource", { branch: source }) },
    target: { name: target, mark: target, title: t("conflicts.ofTarget", { branch: target }) },
  };
  const done = settledCount(files, choices, sides);
  const ready = files.length > 0 && done === files.length && isSigned(author);

  const save = async () => {
    setFailure(undefined);
    onBusy(true);
    setPreferences({ author });
    try {
      await resolveMergeConflicts(project.id, number, {
        expected: { source: read.data.source.head, target: read.data.target.head },
        author,
        files: chosenFiles(files, choices),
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
      <ConflictFiles
        files={files}
        sides={sides}
        choices={choices}
        onChoose={onChoose}
        texts={(file) => getGetMergeConflictQueryOptions(project.id, number, { path: file.path })}
        locked={busy}
      />
      {!isSigned(savedAuthor) && <CommitAuthorFields author={author} onChange={setAuthor} />}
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
