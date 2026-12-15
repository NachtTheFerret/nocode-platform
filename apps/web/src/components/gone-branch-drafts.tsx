import { Dialog } from "@base-ui/react/dialog";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Undo2 } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import {
  discardBranchDrafts,
  getListDraftsQueryKey,
  getListGoneDraftBranchesQueryKey,
  rebranchDrafts,
  useListGoneDraftBranches,
} from "#src/api/generated/api";
import type { GoneDraftBranchesBranchesItem, Project } from "#src/api/generated/api.schemas";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Time } from "#src/components/time";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "#src/components/ui/field";
import { Select } from "#src/components/ui/select";
import { i18n } from "#src/i18n/i18n";

/** The red of a destructive button on a dialog, as the other deletions have it. */
const onDialog = "dark:bg-destructive/15 dark:hover:bg-destructive/25";

type Gone = GoneDraftBranchesBranchesItem;

/** Why a move was refused, said for this move: the server's words are for the logs. */
function refusalOf(error: unknown, to: string) {
  const problem = (error as { info?: { problem?: string } }).info?.problem;
  if (problem === "file_exists") {
    return i18n.t("editor:gone.taken", { branch: to });
  }
  if (problem === "branch_protected") {
    return i18n.t("editor:gone.locked", { branch: to });
  }
  return repositoryRefusal(error);
}

/**
 * « Déplacer vers… » the drafts of a branch that is gone: every one of them, to a branch of the
 * repository; those it changed since are merged there, as any draft behind its branch.
 */
function MoveDialog({
  project,
  gone,
  branches,
  open,
  onOpenChange,
  onMoved,
}: {
  project: Project;
  gone: Gone;
  branches: readonly string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMoved: (to: string) => Promise<void>;
}) {
  const { t } = useTranslation(["editor", "common"]);
  const protectedBranches = new Set(
    project.environments
      .filter((environment) => environment.protected && environment.branch !== null)
      .map((environment) => environment.branch),
  );
  const first = branches.find((branch) => !protectedBranches.has(branch)) ?? "";
  const [to, setTo] = useState(first);
  const [refusal, setRefusal] = useState<string>();
  const [moving, setMoving] = useState(false);
  const id = useId();

  return (
    <DialogShell
      open={open}
      onOpenChange={(next) => {
        setRefusal(undefined);
        onOpenChange(next);
      }}
      className="flex w-[min(calc(100vw-2rem),28rem)] flex-col gap-3 p-5"
    >
      <Dialog.Title className="text-base font-semibold">
        <Trans
          t={t}
          i18nKey="gone.moveTitle"
          values={{ branch: gone.branch }}
          components={{ code: <span className="font-mono break-all" /> }}
        />
      </Dialog.Title>
      <Dialog.Description className="text-sm">
        {t("gone.moveHint", { count: gone.files })}
      </Dialog.Description>
      <Field>
        <FieldLabel htmlFor={id}>{t("gone.to")}</FieldLabel>
        <Select
          id={id}
          value={to}
          className="font-mono"
          aria-describedby={refusal ? `${id}-refusal` : undefined}
          onChange={(changed) => {
            setTo(changed.target.value);
            setRefusal(undefined);
          }}
        >
          {branches.map((branch) => (
            <option key={branch} value={branch} disabled={protectedBranches.has(branch)}>
              {protectedBranches.has(branch) ? t("common:branchProtected", { branch }) : branch}
            </option>
          ))}
        </Select>
        {refusal && (
          <FieldDescription id={`${id}-refusal`} role="alert" className="text-destructive">
            {refusal}
          </FieldDescription>
        )}
      </Field>
      <div className="flex flex-wrap justify-end gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
        <Dialog.Close render={<Button variant="ghost" />}>
          {t("common:actions.cancel")}
        </Dialog.Close>
        <Button
          disabled={to === "" || moving}
          onClick={async () => {
            setMoving(true);
            setRefusal(undefined);
            try {
              await rebranchDrafts(project.id, { from: gone.branch, to });
              onOpenChange(false);
              await onMoved(to);
            } catch (error) {
              setRefusal(refusalOf(error, to));
            } finally {
              setMoving(false);
            }
          }}
        >
          <ArrowRight aria-hidden /> {moving ? t("move.moving") : t("move.action")}
        </Button>
      </div>
    </DialogShell>
  );
}

/** « Abandonner » the drafts of a branch that is gone, asked once: nothing brings them back. */
function GiveUpDialog({
  gone,
  open,
  onOpenChange,
  onGiveUp,
}: {
  gone: Gone;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onGiveUp: () => Promise<void>;
}) {
  const { t } = useTranslation("editor");
  const [refusal, setRefusal] = useState<string>();
  const [working, setWorking] = useState(false);
  return (
    <DialogShell
      alert
      open={open}
      onOpenChange={(next) => {
        setRefusal(undefined);
        onOpenChange(next);
      }}
      className="flex w-[min(calc(100vw-2rem),28rem)] flex-col gap-3 p-5"
    >
      <Dialog.Title className="text-base font-semibold">
        <Trans
          t={t}
          i18nKey="gone.discardTitle"
          values={{ branch: gone.branch }}
          components={{ code: <span className="font-mono break-all" /> }}
        />
      </Dialog.Title>
      <Dialog.Description className="text-sm">
        {t("gone.discardHint", { count: gone.files })}
      </Dialog.Description>
      {refusal && (
        <p role="alert" className="text-sm text-destructive">
          {refusal}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
        <Dialog.Close render={<Button variant="ghost" />}>{t("gone.keep")}</Dialog.Close>
        <Button
          variant="destructive"
          className={onDialog}
          disabled={working}
          onClick={async () => {
            setWorking(true);
            try {
              await onGiveUp();
              onOpenChange(false);
            } catch (error) {
              setRefusal(repositoryRefusal(error));
            } finally {
              setWorking(false);
            }
          }}
        >
          <Undo2 aria-hidden /> {t("gone.discard")}
        </Button>
      </div>
    </DialogShell>
  );
}

function GoneRow({
  project,
  gone,
  branches,
  onBranch,
}: {
  project: Project;
  gone: Gone;
  branches: readonly string[];
  onBranch: (branch: string) => void;
}) {
  const { t } = useTranslation("editor");
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<"move" | "give-up">();
  const refresh = async (to?: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: getListGoneDraftBranchesQueryKey(project.id) }),
      to &&
        queryClient.invalidateQueries({
          queryKey: getListDraftsQueryKey(project.id, { branch: to }),
        }),
    ]);
  };
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div className="flex min-w-0 flex-1 basis-40 flex-col">
        <span className="font-mono text-sm break-all">{gone.branch}</span>
        <span className="text-xs text-muted-foreground">
          <Trans
            t={t}
            i18nKey="gone.saved"
            count={gone.files}
            components={{ when: <Time value={gone.updatedAt} /> }}
          />
        </span>
      </div>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" onClick={() => setDialog("move")}>
          {t("move.to")}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setDialog("give-up")}>
          {t("drafts.discard")}
        </Button>
      </div>
      <MoveDialog
        project={project}
        gone={gone}
        branches={branches}
        open={dialog === "move"}
        onOpenChange={(open) => setDialog(open ? "move" : undefined)}
        onMoved={async (to) => {
          await refresh(to);
          onBranch(to);
        }}
      />
      <GiveUpDialog
        gone={gone}
        open={dialog === "give-up"}
        onOpenChange={(open) => setDialog(open ? "give-up" : undefined)}
        onGiveUp={async () => {
          await discardBranchDrafts(project.id, { branch: gone.branch });
          await refresh();
        }}
      />
    </li>
  );
}

/**
 * The drafts of the branches the repository no longer has (ADR 0019): deleted in git, their drafts
 * are listed by no other page. Nothing when there are none; said when they could not be read, as
 * none is not the same as not known.
 */
export function GoneBranchDrafts({
  project,
  branches,
  onBranch,
  className,
}: {
  project: Project;
  /** The branches of the repository, where the drafts may go. */
  branches: readonly string[];
  /** Opens the branch the drafts went to. */
  onBranch: (branch: string) => void;
  className?: string;
}) {
  const { t } = useTranslation("editor");
  const gone = useListGoneDraftBranches(project.id);
  const id = useId();
  if (gone.data === undefined) {
    return gone.isError ? (
      <p className="text-sm text-destructive">
        {t("gone.unread", { reason: repositoryRefusal(gone.error) })}
      </p>
    ) : null;
  }
  if (gone.data.branches.length === 0) return null;
  return (
    <section
      aria-labelledby={id}
      className={className ?? "flex flex-col gap-3 rounded-xl border bg-card p-4"}
    >
      <div className="flex flex-col gap-1">
        <h2 id={id} className="text-sm font-semibold">
          {t("gone.title")}
        </h2>
        <p className="text-sm text-muted-foreground">{t("gone.hint")}</p>
      </div>
      <ul className="flex flex-col gap-3">
        {gone.data.branches.map((item) => (
          <GoneRow
            key={item.branch}
            project={project}
            gone={item}
            branches={branches}
            onBranch={onBranch}
          />
        ))}
      </ul>
    </section>
  );
}
