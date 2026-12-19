import { Dialog } from "@base-ui/react/dialog";
import { useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import { useReadElementIndex, useReadRepositoryFiles } from "#src/api/generated/api";
import type { DraftsDraftsItemKind, Project } from "#src/api/generated/api.schemas";
import {
  type DeletionPlan,
  DeletionWaits,
  deletionPlan,
  MAX_DELETED,
} from "#src/components/deletion-plan";
import { repositoryRefusal } from "#src/components/repository-settings";
import { RunsLeftSaid, useEnvironmentReadings } from "#src/components/runs-left";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { InlineCode } from "#src/components/ui/inline-code";
import { fileName, migrationNote } from "#src/lib/files";
import { retiringOf, runsLeftOf } from "#src/lib/retiring";

/**
 * The red of a destructive button on a dialog, a little lighter in the dark theme, as the other
 * deletions have it: on the surface of a dialog, the usual tint leaves its text at 4.49:1.
 */
const onDialog = "dark:bg-destructive/15 dark:hover:bg-destructive/25";

/** The lines of a file shown before « et N autres » : the first ones say enough. */
const SHOWN_LINES = 3;

/** The draft of a file, as its deletion reads it. */
type DraftKinds = ReadonlyMap<string, { kind: DraftsDraftsItemKind }>;

/**
 * The files of a folder as the editor shows them, those only a draft adds included, those one
 * deletes left out.
 */
function filesUnder(folder: string, paths: readonly string[], drafts: DraftKinds) {
  const added = [...drafts].flatMap(([path, { kind }]) => (kind === "added" ? [path] : []));
  return [...new Set([...paths, ...added])]
    .filter((path) => path.startsWith(`${folder}/`) && drafts.get(path)?.kind !== "deleted")
    .toSorted();
}

/**
 * « Supprimer » a file from the explorer's menu (F-deplacer), asked once: the deletion is a draft
 * until the next commit, which « Garder le fichier » gives up. What it does lose is said: the
 * changes of a file modified, the whole of a file that only a draft adds. Before it is asked, the
 * other files are read (the owner's ask of 2026-12-09): what creating its element wrote in them
 * goes with it, said here; what still names it is listed, each line opening its file there. The
 * code of a version that unfinished runs still use says how many, and where: without it they are
 * blocked (test of 2026-12-15, K22). The `package.json` of an application says that it goes with
 * it (test of 2026-12-16).
 *
 * A folder goes with all its files, as drafts too (test of 2026-12-15, L15): an application made
 * by mistake had to be deleted file by file. Not one that holds migrations: the databases that
 * applied them would no longer follow the repository.
 */
export function DeleteFileDialog({
  projectId,
  environments,
  applications,
  path,
  folder = false,
  branch,
  drafts,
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
  /** The file or the folder, kept while the dialog closes. */
  path: string;
  folder?: boolean;
  branch: string;
  /** The drafts of the branch when the deletion was asked, kept while the dialog closes. */
  drafts: DraftKinds;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Settles once it is deleted, with the files that listed it, or rejects with why not. */
  onDelete: (files: string[], plan: DeletionPlan) => Promise<void>;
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
  const kind = drafts.get(path)?.kind;
  const all = useReadRepositoryFiles(
    projectId,
    { branch },
    { query: { enabled: open && folder, staleTime: 0 } },
  );
  const files = !folder
    ? [path]
    : all.data === undefined || all.isFetching
      ? undefined
      : filesUnder(path, all.data.paths, drafts);
  const count = files?.length ?? 0;
  const refusal = !folder
    ? undefined
    : all.isError
      ? t("deletion.unlisted", { reason: repositoryRefusal(all.error) })
      : files === undefined
        ? undefined
        : all.data?.truncated || count > MAX_DELETED
          ? t("deletion.tooManyFiles", { most: MAX_DELETED })
          : count === 0
            ? // Nothing there at all, in the settings for an application of another branch.
              t(
                all.data?.paths.some((file) => file.startsWith(`${path}/`))
                  ? "deletion.allDeleted"
                  : "deletion.notThere",
                { branch },
              )
            : files.some((file) => migrationNote(file) !== undefined)
              ? t("deletion.migrations")
              : undefined;
  // Read again at each opening: the branch and its drafts may have changed since.
  const plan = useQuery({
    queryKey: ["deletion-plan", projectId, branch, files],
    queryFn: () => deletionPlan(projectId, branch, files ?? []),
    enabled: open && files !== undefined && refusal === undefined,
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
  const codes = (index.data?.elements ?? []).flatMap((element) =>
    element.kind === "workflow" &&
    element.trigger?.type !== "http" &&
    element.slug !== undefined &&
    files?.includes(element.path)
      ? [{ slug: element.slug, version: element.version }]
      : [],
  );
  const readings = useEnvironmentReadings(projectId, environments, open && codes.length > 0);
  const needed = codes
    .map((code) => ({ code, left: runsLeftOf(code.slug, code.version, readings) }))
    .filter(({ left }) => left.length > 0);
  // The same environments whatever the workflow: said once.
  const unknown = codes
    .map((code) => retiringOf(code.slug, code.version, readings))
    .find((retiring) => retiring?.kind === "waiting");
  const ready = plan.data !== undefined && !plan.isFetching && !plan.isError;
  const gone = applications.filter(({ slug }) => files?.includes(`apps/${slug}/package.json`));
  const edited = (files ?? []).filter((file) => drafts.has(file)).length;

  const confirm = async () => {
    if (!plan.data || files === undefined) return;
    setSending(true);
    setFailure(undefined);
    try {
      await onDelete(files, plan.data);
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
          i18nKey={folder ? "deletion.folderTitle" : "deletion.title"}
          values={{ file: fileName(path) }}
          components={{ code: <span className="font-mono" /> }}
        />
      </Dialog.Title>
      <Dialog.Description render={<div />} className="flex flex-col gap-2 text-sm">
        <p className="break-all text-muted-foreground">
          <InlineCode>{path}</InlineCode>
        </p>
        {folder ? (
          count > 0 &&
          refusal === undefined && (
            <>
              <p>
                <Trans
                  t={t}
                  i18nKey="deletion.folderHint"
                  count={count}
                  values={{ branch }}
                  components={{ code: <InlineCode /> }}
                />
              </p>
              {edited > 0 && <p>{t("deletion.folderEditsLost", { count: edited })}</p>}
              {gone.map((application) => (
                <p key={application.slug}>
                  <Trans
                    t={t}
                    i18nKey="deletion.folderApplication"
                    values={{ name: application.name, branch }}
                    components={{ code: <InlineCode /> }}
                  />
                </p>
              ))}
            </>
          )
        ) : kind === "added" ? (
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
            {gone.map((application) => (
              <p key={application.slug}>
                <Trans
                  t={t}
                  i18nKey="deletion.application"
                  values={{ name: application.name, branch }}
                  components={{ code: <InlineCode /> }}
                />
              </p>
            ))}
          </>
        )}
      </Dialog.Description>
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto text-sm">
        {needed.map(({ code, left }) => (
          <p
            key={`${code.slug}@${code.version}`}
            role="alert"
            className="rounded-lg bg-status-failed/12 px-3 py-2"
          >
            <RunsLeftSaid {...code} left={left} />
          </p>
        ))}
        {needed.length === 0 && unknown?.kind === "waiting" && (
          <p className="text-muted-foreground">
            {t("deletion.runsUnknown", {
              environments: unknown.environments
                .map((environment) => `${environment.name} ${environment.why}`)
                .join(", "),
            })}
          </p>
        )}
        {/* Even over the plan of a former opening: deleting takes the one read now. */}
        {refusal !== undefined ? (
          <p role="alert">{refusal}</p>
        ) : plan.isError ? (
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
          <PlanSaid plan={plan.data} folder={folder} onShow={onShow} />
        )}
      </div>
      {failure !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
        <Dialog.Close render={<Button variant="ghost" />} disabled={sending}>
          {needed.length > 0 && !folder ? t("deletion.keep") : t("common:actions.cancel")}
        </Dialog.Close>
        <Button
          variant="destructive"
          className={onDialog}
          disabled={sending || !ready || refusal !== undefined}
          onClick={() => void confirm()}
        >
          <Trash2 aria-hidden />{" "}
          {sending
            ? t("deletion.deleting")
            : t(needed.length > 0 ? "deletion.deleteAnyway" : "deletion.delete")}
        </Button>
      </div>
    </DialogShell>
  );
}

/** What the deletion does to the other files: what it takes out of them, and what still names it. */
function PlanSaid({
  plan,
  folder,
  onShow,
}: {
  plan: DeletionPlan;
  folder: boolean;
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
      {plan.dropsTable && <p>{t(folder ? "deletion.dropsTables" : "deletion.dropsTable")}</p>}
      {plan.mentions.length > 0 && (
        <section aria-label={t("deletion.mentioned")} className="flex flex-col gap-1">
          <p>{t(folder ? "deletion.mentionedFolderHint" : "deletion.mentionedHint")}</p>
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
