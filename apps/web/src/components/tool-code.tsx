import { Dialog } from "@base-ui/react/dialog";
import { TOOL_SIDE } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { useId, useState } from "react";
import { Trans, useTranslation } from "react-i18next";

import {
  getGetRepositoryQueryKey,
  getListMergeRequestsQueryKey,
  getReadToolCodeConflictQueryOptions,
  getReadToolCodeQueryKey,
  updateToolCode,
  useReadToolCode,
} from "#src/api/generated/api";
import type {
  Project,
  Repository,
  ToolCode,
  UpdatedToolCode,
} from "#src/api/generated/api.schemas";
import {
  type Choices,
  chosenFiles,
  CommitAuthorFields,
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
import { Field, FieldLabel } from "#src/components/ui/field";
import { Select } from "#src/components/ui/select";
import { textLink } from "#src/components/ui/text-link";
import { mergeRequestLink, mergeRequestsLink } from "#src/lib/links";
import { setPreferences, usePreference } from "#src/lib/preferences";

type Workspace = NonNullable<Repository["workspace"]>;

/**
 * « Code de l'outil » (ADR 0030, K2): what the tool wrote in the project, brought to what it writes
 * today by a merge request. Compared as the dialog opens, on the branch Dev runs unless another is
 * chosen: the engine is tried there before it goes further.
 */
export function ToolCodeSection({
  project,
  workspace,
}: {
  project: Project;
  workspace: Workspace;
}) {
  const { t } = useTranslation("repository");
  const id = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  if (workspace.branches.length === 0) return null;
  return (
    <section aria-labelledby={id} className="flex flex-col items-start gap-3">
      <div className="flex flex-col gap-1">
        <h3 id={id} className="text-sm font-semibold">
          {t("toolCode.title")}
        </h3>
        <p className="text-sm text-muted-foreground">{t("toolCode.hint")}</p>
      </div>
      <Button variant="outline" onClick={() => setOpen(true)}>
        {t("toolCode.open")}
      </Button>
      <DialogShell
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
        className="flex max-h-[min(calc(100dvh-2rem),56rem)] w-[min(calc(100vw-2rem),80rem)] max-w-none flex-col gap-4 overflow-auto p-5"
      >
        <div className="flex flex-col gap-1">
          <Dialog.Title className="text-base font-semibold">{t("toolCode.open")}</Dialog.Title>
          <Dialog.Description className="text-sm text-muted-foreground">
            {t("toolCode.description")}
          </Dialog.Description>
        </div>
        <Update project={project} workspace={workspace} busy={busy} onBusy={setBusy} />
      </DialogShell>
    </section>
  );
}

function Update({
  project,
  workspace,
  busy,
  onBusy,
}: {
  project: Project;
  workspace: Workspace;
  busy: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const { t } = useTranslation(["repository", "common"]);
  const id = useId();
  const names = workspace.branches.map((branch) => branch.name);
  const ofDev = project.environments.find((environment) => environment.deployedByTool)?.branch;
  const [chosen, setChosen] = useState(
    ofDev != null && names.includes(ofDev) ? ofDev : workspace.defaultBranch,
  );
  const branch = names.includes(chosen) ? chosen : names[0]!;
  const [made, setMade] = useState<UpdatedToolCode>();
  // Read once as it opens, the whole project written again for it: not at each return to the tab.
  const read = useReadToolCode(
    project.id,
    { branch },
    { query: { gcTime: 0, staleTime: Infinity, enabled: made === undefined } },
  );

  if (made) {
    return (
      <>
        <p role="alert" className="text-sm">
          {t("toolCode.notOpened", {
            branch: made.branch,
            reason: repositoryRefusal({ info: made.refusal }),
          })}
        </p>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Dialog.Close render={<Button variant="ghost" />}>
            {t("common:actions.close")}
          </Dialog.Close>
          <Link {...mergeRequestsLink(project.slug)} className={textLink}>
            {t("toolCode.toRequests")}
          </Link>
        </div>
      </>
    );
  }

  return (
    <>
      <Field className="max-w-[24rem]">
        <FieldLabel htmlFor={`${id}-branch`}>{t("toolCode.branch")}</FieldLabel>
        <Select
          id={`${id}-branch`}
          value={branch}
          className="font-mono"
          disabled={busy}
          onChange={(event) => setChosen(event.target.value)}
        >
          {names.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </Select>
      </Field>
      {read.data !== undefined ? (
        <Compared
          key={branch}
          project={project}
          code={read.data}
          busy={busy}
          onBusy={onBusy}
          onNotOpened={setMade}
        />
      ) : (
        <>
          {read.isError ? (
            <LoadError onRetry={() => void read.refetch()}>
              {t("toolCode.unreadable", { reason: repositoryRefusal(read.error) })}
            </LoadError>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              {t("toolCode.reading")}
            </p>
          )}
          <CloseOnly />
        </>
      )}
    </>
  );
}

function CloseOnly() {
  const { t } = useTranslation("common");
  return (
    <div className="flex justify-end">
      <Dialog.Close render={<Button variant="ghost" />}>{t("actions.close")}</Dialog.Close>
    </div>
  );
}

/** What the update changes, and its conflicts to settle; or why there is nothing to do. */
function Compared({
  project,
  code,
  busy,
  onBusy,
  onNotOpened,
}: {
  project: Project;
  code: ToolCode;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  /** The branch is made, its request is not: what the dialog says from then on. */
  onNotOpened: (made: UpdatedToolCode) => void;
}) {
  const { t } = useTranslation(["repository", "common"]);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const savedAuthor = usePreference((preferences) => preferences.author);
  const [author, setAuthor] = useState(savedAuthor);
  const [choices, setChoices] = useState<Choices>(new Map());
  const [failure, setFailure] = useState<string>();
  const { branch, conflicts, files, merge, request } = code;

  if (request !== null) {
    return (
      <>
        <p className="text-sm">
          <Trans
            t={t}
            i18nKey="toolCode.waiting"
            values={{ branch, number: request }}
            components={{
              request: <Link {...mergeRequestLink(project.slug, request)} className={textLink} />,
            }}
          />
        </p>
        <CloseOnly />
      </>
    );
  }
  if (merge === null) {
    return (
      <>
        <p className="text-sm">
          {code.state === "foreign"
            ? t("toolCode.foreign", { branch })
            : t("toolCode.upToDate", { branch })}
        </p>
        <CloseOnly />
      </>
    );
  }

  const sides: ConflictSides = {
    source: { name: branch, mark: branch, title: t("toolCode.ofProject", { branch }) },
    target: { name: t("toolCode.version"), mark: TOOL_SIDE, title: t("toolCode.ofTool") },
  };
  const done = settledCount(conflicts, choices, sides);
  const ready = done === conflicts.length && isSigned(author);

  const save = async () => {
    setFailure(undefined);
    onBusy(true);
    setPreferences({ author });
    try {
      const made = await updateToolCode(project.id, {
        branch,
        head: code.head,
        ...merge,
        author,
        files: chosenFiles(conflicts, choices),
      });
      void queryClient.invalidateQueries({ queryKey: getGetRepositoryQueryKey(project.id) });
      void queryClient.invalidateQueries({ queryKey: getListMergeRequestsQueryKey(project.id) });
      if (made.request === null) onNotOpened(made);
      else await navigate(mergeRequestLink(project.slug, made.request));
    } catch (error) {
      const problem = (error as { info?: { problem?: string } }).info?.problem;
      if (problem === "branch_moved") {
        setFailure(t("toolCode.moved", { branch }));
        void queryClient.invalidateQueries({
          queryKey: getReadToolCodeQueryKey(project.id, { branch }),
        });
      } else {
        setFailure(problem === "merge_conflict" ? t("conflicts.left") : repositoryRefusal(error));
      }
    } finally {
      onBusy(false);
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
      {files.total > 0 && (
        <details className="rounded-lg border px-3 py-2 text-sm">
          <summary className="cursor-pointer font-medium">
            {t("toolCode.files", { count: files.total })}
          </summary>
          <ul className="mt-2 flex max-h-48 flex-col gap-1 overflow-auto">
            {files.items.map((file) => (
              <li key={file.path} className="flex justify-between gap-3">
                <span className="min-w-0 font-mono text-xs break-all">{file.path}</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {t(`toolCode.status.${file.status}`)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {conflicts.length > 0 && (
        <>
          <p className="text-sm">{t("toolCode.conflicts", { count: conflicts.length })}</p>
          <ConflictFiles
            files={conflicts}
            sides={sides}
            choices={choices}
            onChoose={(file, choice) => setChoices((current) => withChoice(current, file, choice))}
            texts={(file) =>
              getReadToolCodeConflictQueryOptions(project.id, {
                branch,
                head: code.head,
                ...merge,
                path: file.path,
              })
            }
            locked={busy}
          />
        </>
      )}
      {code.lockfile && (
        <p className="flex items-start gap-2 text-sm">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-status-waiting" />
          <span>{t("toolCode.lockfile")}</span>
        </p>
      )}
      {!isSigned(savedAuthor) && <CommitAuthorFields author={author} onChange={setAuthor} />}
      {failure !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
        {conflicts.length > 0 && (
          <p role="status" className="mr-auto text-sm text-muted-foreground">
            {t("conflicts.progress", { done, total: conflicts.length })}
          </p>
        )}
        <Dialog.Close render={<Button variant="ghost" />} disabled={busy}>
          {t("common:actions.close")}
        </Dialog.Close>
        <Button type="submit" disabled={!ready || busy}>
          {busy ? t("toolCode.saving") : t("toolCode.save")}
        </Button>
      </div>
    </form>
  );
}
