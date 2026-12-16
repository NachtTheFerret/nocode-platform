import { Dialog } from "@base-ui/react/dialog";
import { useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { type RefObject, useId, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";

import {
  deleteRepositoryBranch,
  getGetRepositoryQueryKey,
  getListGoneDraftBranchesQueryKey,
  getPreviewBranchDeletionQueryKey,
  usePreviewBranchDeletion,
} from "#src/api/generated/api";
import type { BranchDeletion, Project, Repository } from "#src/api/generated/api.schemas";
import { LoadError } from "#src/components/load-state";
import { repositoryRefusal } from "#src/components/repository-refusal";
import { TypeAllHint } from "#src/components/type-all-hint";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";

/** The most commits named of those a deletion loses: enough to know the work they are. */
const SHOWN_COMMITS = 5;

/**
 * Whether the tool offers to delete a branch (K32): one the repository has, neither its default
 * one nor that of an environment, which the server refuses too.
 */
function deletable(project: Project, repository: Repository, branch: string) {
  const { workspace } = repository;
  return (
    workspace !== null &&
    branch !== workspace.defaultBranch &&
    workspace.branches.some((one) => one.name === branch) &&
    !project.environments.some((environment) => environment.branch === branch)
  );
}

/**
 * « Supprimer la branche », where a branch is offered for deletion: nothing otherwise. Its dialog
 * says first what goes with it, read as it opens: a plain yes when another branch has all its
 * commits, its name typed when some would be lost.
 */
export function DeleteBranch({
  project,
  repository,
  branch,
  compact = false,
  focusAfter,
}: {
  project: Project;
  repository: Repository;
  branch: string;
  /** An icon alone, in a list that names each branch. */
  compact?: boolean;
  /** What takes the focus once the branch is gone, and its button with it. */
  focusAfter: RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation("repository");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const deleted = useRef(false);
  if (!deletable(project, repository, branch)) return null;
  const named = t("branches.deleteNamed", { name: branch });
  return (
    <>
      <Button
        variant={compact ? "ghost" : "outline"}
        size={compact ? "icon-sm" : "default"}
        aria-label={compact ? named : undefined}
        title={compact ? named : undefined}
        onClick={() => setOpen(true)}
      >
        <Trash2 aria-hidden /> {!compact && named}
      </Button>
      <DialogShell
        alert
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
        className="max-w-[30rem] p-5"
        finalFocus={() => !deleted.current}
      >
        <Deletion
          project={project}
          remote={repository.remote !== null}
          branch={branch}
          busy={busy}
          onBusy={setBusy}
          onDeleted={() => {
            deleted.current = true;
            setOpen(false);
            // Once the dialog is gone, and the button that opened it: after this frame.
            requestAnimationFrame(() => focusAfter.current?.focus());
          }}
        />
      </DialogShell>
    </>
  );
}

function Deletion({
  project,
  remote,
  branch,
  busy,
  onBusy,
  onDeleted,
}: {
  project: Project;
  /** Whether the project has a remote, where the branch goes too. */
  remote: boolean;
  branch: string;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onDeleted: () => void;
}) {
  const { t } = useTranslation(["repository", "common", "shell"]);
  const id = useId();
  const queryClient = useQueryClient();
  const [typed, setTyped] = useState("");
  const [failure, setFailure] = useState<string>();
  // Never from the cache: a commit may have come since it was last read.
  const read = usePreviewBranchDeletion(project.id, { branch }, { query: { gcTime: 0 } });
  const deletion = read.data;
  const used = deletion !== undefined && deletion.requests.length > 0;
  const unmerged = deletion !== undefined && deletion.commits.total > 0;
  const exact = !unmerged || typed === branch;

  const remove = async (shown: BranchDeletion) => {
    setFailure(undefined);
    onBusy(true);
    try {
      await deleteRepositoryBranch(project.id, {
        name: branch,
        expected: shown.head,
        unmerged: shown.commits.total > 0,
      });
      onDeleted();
    } catch (error) {
      setFailure(repositoryRefusal(error));
      void queryClient.invalidateQueries({
        queryKey: getPreviewBranchDeletionQueryKey(project.id, { branch }),
      });
    } finally {
      onBusy(false);
      // Refused, the tool may have taken the branches of the remote: read again either way.
      void queryClient.invalidateQueries({ queryKey: getGetRepositoryQueryKey(project.id) });
      void queryClient.invalidateQueries({
        queryKey: getListGoneDraftBranchesQueryKey(project.id),
      });
    }
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        // React bubbles the events of a portal through the tree: not to the form of a new branch.
        event.stopPropagation();
        if (deletion !== undefined && !used && exact && !busy) void remove(deletion);
      }}
    >
      <Dialog.Title className="text-base font-semibold">
        {t("branches.deletion.title", { name: branch })}
      </Dialog.Title>
      <Dialog.Description render={<div />} className="flex flex-col gap-3 text-sm">
        {deletion !== undefined ? (
          <Losses deletion={deletion} remote={remote} />
        ) : read.isError ? (
          <LoadError onRetry={() => void read.refetch()}>
            {t("branches.deletion.unreadable", { reason: repositoryRefusal(read.error) })}
          </LoadError>
        ) : (
          <p className="text-muted-foreground">{t("branches.deletion.reading")}</p>
        )}
      </Dialog.Description>
      {unmerged && !used && (
        <Field>
          <FieldLabel htmlFor={`${id}-name`}>
            <span>
              <Trans
                t={t}
                i18nKey="branches.deletion.type"
                values={{ name: branch }}
                components={{ b: <strong className="font-mono font-semibold" /> }}
              />
            </span>
          </FieldLabel>
          <Input
            id={`${id}-name`}
            value={typed}
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            onChange={(event) => setTyped(event.target.value)}
          />
        </Field>
      )}
      {failure !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
        <Dialog.Close render={<Button variant="ghost" />} disabled={busy}>
          {used ? t("common:actions.close") : t("common:actions.cancel")}
        </Dialog.Close>
        {!used && (
          <Button
            type="submit"
            variant="destructive"
            // On a dialog, the usual tint leaves its text at 4.49:1 in the dark theme.
            className="dark:bg-destructive/15 dark:hover:bg-destructive/25"
            disabled={deletion === undefined || !exact || busy}
          >
            {busy ? t("branches.deletion.deleting") : t("branches.delete")}
          </Button>
        )}
      </div>
      {!used && unmerged && (
        <TypeAllHint done={exact}>{t("shell:confirmDeletion.typeAll")}</TypeAllHint>
      )}
    </form>
  );
}

/** What goes with a branch, or the requests that keep it. */
function Losses({ deletion, remote }: { deletion: BranchDeletion; remote: boolean }) {
  const { t } = useTranslation("repository");
  const { commits, drafts, requests } = deletion;
  if (requests.length > 0) {
    return (
      <p>
        {t("branches.deletion.inRequest", {
          count: requests.length,
          requests: requests.map((number) => `#${number}`).join(", "),
        })}
      </p>
    );
  }
  const shown = commits.items.slice(0, SHOWN_COMMITS);
  return (
    <>
      {commits.total === 0 ? (
        <p>{t("branches.deletion.nothingLost")}</p>
      ) : (
        <div className="flex flex-col gap-1">
          <p className="font-medium">
            {t("branches.deletion.commitsLost", { count: commits.total })}
          </p>
          <ul className="flex list-disc flex-col pl-5">
            {shown.map((commit) => (
              <li key={commit.sha} className="break-words">
                {commit.subject}
              </li>
            ))}
          </ul>
          {commits.total > shown.length && (
            <p className="text-muted-foreground">
              {t("branches.deletion.more", { count: commits.total - shown.length })}
            </p>
          )}
        </div>
      )}
      {drafts > 0 && <p>{t("branches.deletion.drafts", { count: drafts })}</p>}
      {remote && <p>{t("branches.deletion.remote")}</p>}
    </>
  );
}
