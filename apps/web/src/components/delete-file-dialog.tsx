import { Dialog } from "@base-ui/react/dialog";
import { useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import { useReadElementIndex } from "#src/api/generated/api";
import type { DraftsDraftsItemKind, Project } from "#src/api/generated/api.schemas";
import { type DeletionPlan, DeletionWaits, deletionPlan } from "#src/components/deletion-plan";
import { repositoryRefusal } from "#src/components/repository-settings";
import { RunsLeftSaid, useEnvironmentReadings } from "#src/components/runs-left";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { InlineCode } from "#src/components/ui/inline-code";
import { fileName } from "#src/lib/files";
import { retiringOf, runsLeftOf } from "#src/lib/retiring";

/**
 * The red of a destructive button on a dialog, a little lighter in the dark theme, as the other
 * deletions have it: on the surface of a dialog, the usual tint leaves its text at 4.49:1.
 */
const onDialog = "dark:bg-destructive/15 dark:hover:bg-destructive/25";

/** The lines of a file shown before « et N autres » : the first ones say enough. */
const SHOWN_LINES = 3;

/**
 * « Supprimer » a file from the explorer's menu (F-deplacer), asked once: the deletion is a draft
 * until the next commit, which « Garder le fichier » gives up. What it does lose is said: the
 * changes of a file modified, the whole of a file that only a draft adds. Before it is asked, the
 * other files are read (the owner's ask of 2026-12-09): what creating its element wrote in them
 * goes with it, said here; what still names it is listed, each line opening its file there. The
 * code of a version that unfinished runs still use says how many, and where: without it they are
 * blocked (test of 2026-12-15, K22). The `package.json` of an application says that it goes with
 * it (test of 2026-12-16).
 */
export function DeleteFileDialog({
  projectId,
  environments,
  applications,
  path,
  branch,
  kind,
  open,
  onOpenChange,
  onDelete,
  onShow,
  finalFocus,
}: {
  projectId: string;
  /** Those of the project, whose runs may need the file. */
  environments: Project["environments"];
  /** Those of the project, each known by the `package.json` of its folder. */
  applications: readonly { slug: string; name: string }[];
  /** The file, kept while the dialog closes. */
  path: string;
  branch: string;
  /** Its draft, if it has one. */
  kind: DraftsDraftsItemKind | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Settles once it is deleted, with the files that listed it, or rejects with why not. */
  onDelete: (path: string, plan: DeletionPlan) => Promise<void>;
  /** Opens a file at a line, from 1: the dialog closes. */
  onShow: (path: string, line: number) => void;
  /** What takes the focus once it closes. */
  finalFocus?: Dialog.Popup.Props["finalFocus"];
}) {
  const { t } = useTranslation(["editor", "common"]);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setFailure(undefined);
  }
  // Read again at each opening: the branch and its drafts may have changed since.
  const plan = useQuery({
    queryKey: ["deletion-plan", projectId, branch, path],
    queryFn: () => deletionPlan(projectId, branch, path),
    enabled: open,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const index = useReadElementIndex(
    projectId,
    { branch },
    { query: { enabled: open, staleTime: 30_000 } },
  );
  // A workflow run in a request leaves no run to go on with.
  const workflow = index.data?.elements.find(
    (element) =>
      element.path === path && element.kind === "workflow" && element.trigger?.type !== "http",
  );
  const code =
    workflow?.kind === "workflow" && workflow.slug !== undefined
      ? { slug: workflow.slug, version: workflow.version }
      : undefined;
  const readings = useEnvironmentReadings(projectId, environments, open && code !== undefined);
  const left = code ? runsLeftOf(code.slug, code.version, readings) : [];
  const retiring = code ? retiringOf(code.slug, code.version, readings) : undefined;
  const ready = plan.data !== undefined && !plan.isFetching && !plan.isError;
  const application = applications.find(({ slug }) => path === `apps/${slug}/package.json`);

  const confirm = async () => {
    if (!plan.data) return;
    setSending(true);
    setFailure(undefined);
    try {
      await onDelete(path, plan.data);
      onOpenChange(false);
    } catch (error) {
      setFailure(t("deletion.refused", { reason: repositoryRefusal(error) }));
    } finally {
      setSending(false);
    }
  };

  return (
    <DialogShell
      alert
      open={open}
      onOpenChange={(next) => {
        if (!sending) onOpenChange(next);
      }}
      finalFocus={finalFocus}
      className="flex max-h-[calc(100dvh-2rem)] w-[min(calc(100vw-2rem),32rem)] flex-col gap-3 p-5"
    >
      <Dialog.Title className="text-base font-semibold">
        <Trans
          t={t}
          i18nKey="deletion.title"
          values={{ file: fileName(path) }}
          components={{ code: <span className="font-mono" /> }}
        />
      </Dialog.Title>
      <Dialog.Description render={<div />} className="flex flex-col gap-2 text-sm">
        <p className="break-all text-muted-foreground">
          <InlineCode>{path}</InlineCode>
        </p>
        {kind === "added" ? (
          <p>{t("deletion.onlyDraft")}</p>
        ) : (
          <>
            <p>
              <Trans
                t={t}
                i18nKey="deletion.hint"
                values={{ branch }}
                components={{ code: <InlineCode /> }}
              />
            </p>
            {kind === "modified" && <p>{t("deletion.editsLost")}</p>}
            {application !== undefined && (
              <p>
                <Trans
                  t={t}
                  i18nKey="deletion.application"
                  values={{ name: application.name, branch }}
                  components={{ code: <InlineCode /> }}
                />
              </p>
            )}
          </>
        )}
      </Dialog.Description>
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto text-sm">
        {code && left.length > 0 ? (
          <p role="alert" className="rounded-lg bg-status-failed/12 px-3 py-2">
            <RunsLeftSaid {...code} left={left} />
          </p>
        ) : (
          retiring?.kind === "waiting" && (
            <p className="text-muted-foreground">
              {t("deletion.runsUnknown", {
                environments: retiring.environments
                  .map((environment) => `${environment.name} ${environment.why}`)
                  .join(", "),
              })}
            </p>
          )
        )}
        {/* Even over the plan of a former opening: deleting takes the one read now. */}
        {plan.isError ? (
          <div role="alert" className="flex flex-col items-start gap-2">
            <p className="text-destructive">
              {plan.error instanceof DeletionWaits
                ? plan.error.message
                : t("deletion.unsearched", { reason: repositoryRefusal(plan.error) })}
            </p>
            <Button variant="outline" size="sm" onClick={() => void plan.refetch()}>
              {t("common:actions.retry")}
            </Button>
          </div>
        ) : !ready ? (
          <p role="status" className="text-muted-foreground">
            {t("deletion.searching")}
          </p>
        ) : (
          <PlanSaid plan={plan.data} onShow={onShow} />
        )}
      </div>
      {failure !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
        <Dialog.Close render={<Button variant="ghost" />} disabled={sending}>
          {left.length > 0 ? t("deletion.keep") : t("common:actions.cancel")}
        </Dialog.Close>
        <Button
          variant="destructive"
          className={onDialog}
          disabled={sending || !ready}
          onClick={() => void confirm()}
        >
          <Trash2 aria-hidden />{" "}
          {sending
            ? t("deletion.deleting")
            : t(left.length > 0 ? "deletion.deleteAnyway" : "deletion.delete")}
        </Button>
      </div>
    </DialogShell>
  );
}

/** What the deletion does to the other files: what it takes out of them, and what still names it. */
function PlanSaid({
  plan,
  onShow,
}: {
  plan: DeletionPlan;
  onShow: (path: string, line: number) => void;
}) {
  const { t } = useTranslation(["editor", "common"]);
  return (
    <>
      {plan.rewrites.length > 0 && (
        <section aria-label={t("deletion.removed")} className="flex flex-col gap-1">
          <p>{t("deletion.removedHint")}</p>
          <ul className="flex flex-col gap-1">
            {plan.rewrites.map((rewrite) => (
              <li key={rewrite.path} className="break-words">
                <InlineCode>{rewrite.path}</InlineCode>
                {t("common:afterLabel", { text: rewrite.undone.join(", ") })}
              </li>
            ))}
          </ul>
        </section>
      )}
      {plan.deletes.length > 0 && (
        <section aria-label={t("deletion.deleted")} className="flex flex-col gap-1">
          <p>{t("deletion.deletedHint")}</p>
          <ul className="flex flex-col gap-1">
            {plan.deletes.map((deleted) => (
              <li key={deleted.path} className="break-words">
                <InlineCode>{deleted.path}</InlineCode>
                {t("common:afterLabel", { text: deleted.undone.join(", ") })}
              </li>
            ))}
          </ul>
        </section>
      )}
      {plan.dropsTable && <p>{t("deletion.dropsTable")}</p>}
      {plan.mentions.length > 0 && (
        <section aria-label={t("deletion.mentioned")} className="flex flex-col gap-1">
          <p>{t("deletion.mentionedHint")}</p>
          <ul className="flex flex-col gap-2">
            {plan.mentions.map((mention) => (
              <li key={mention.path} className="flex flex-col gap-0.5">
                <InlineCode className="self-start">{mention.path}</InlineCode>
                {mention.lines.slice(0, SHOWN_LINES).map((line) => (
                  <button
                    key={line.line}
                    type="button"
                    onClick={() => onShow(mention.path, line.line)}
                    className="flex min-w-0 gap-2 rounded-sm px-1 text-left text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    <span className="shrink-0 text-muted-foreground">
                      {t("deletion.line", { line: line.line })}
                    </span>{" "}
                    <span className="truncate font-mono">{line.text}</span>
                  </button>
                ))}
                {mention.lines.length > SHOWN_LINES && (
                  <span className="px-1 text-xs text-muted-foreground">
                    {t("deletion.moreLines", { count: mention.lines.length - SHOWN_LINES })}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {!plan.complete && <p className="text-muted-foreground">{t("deletion.partial")}</p>}
    </>
  );
}
