import { KEPT_VERSION, keepVersion } from "@repo/element-index";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Archive, CircleX, Hourglass, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { readRepositoryFile, useListDrafts, useReadElementIndex } from "#src/api/generated/api";
import type { ElementIndex, Project } from "#src/api/generated/api.schemas";
import { KIND_WORDS, TriggerChip } from "#src/components/element-heading";
import { QueryState } from "#src/components/load-state";
import { saveCreation, settledFile } from "#src/components/new-element";
import { repositoryRefusal } from "#src/components/repository-settings";
import { useEnvironmentReadings } from "#src/components/runs-left";
import { Button } from "#src/components/ui/button";
import { textLink } from "#src/components/ui/text-link";
import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";
import { announce } from "#src/lib/announce";
import { projectEditorLink } from "#src/lib/links";
import { type Retiring, retiringOf } from "#src/lib/retiring";
import { saidText } from "#src/lib/said";
import { cn } from "#src/lib/utils";

type Element = ElementIndex["elements"][number];
type Problem = ElementIndex["problems"][number];

const ORDER = ["workflow", "event", "table", "function"] as const;
const PLURALS = wordsOf(ORDER, (kind) => i18n.t(`editor:elements.kinds.${kind}`));

const identityOf = (element: Element) =>
  element.kind === "workflow" || element.kind === "function" ? element.slug : element.name;
const labelOf = (element: Element) =>
  element.kind === "workflow" || element.kind === "function" ? element.name : undefined;
const fileOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * The elements of a branch, as the execution server reads its code (ADR 0020), and what is wrong
 * with them: on the editor's home, each one a link to its file.
 */
export function ElementIndexPanel({
  project,
  branch,
  readOnly = false,
  onRetire,
}: {
  project: Project;
  branch: string;
  /** A protected branch: what is wrong is said, nothing is written. */
  readOnly?: boolean;
  /** « Retirer » a kept version: its file deleted, as a draft, with what declares it. */
  onRetire?: (path: string) => void;
}) {
  const { t } = useTranslation("editor");
  const index = useReadElementIndex(project.id, { branch }, { query: { staleTime: 30_000 } });
  return (
    <section aria-labelledby="elements-title" className="flex flex-col gap-3">
      <h2 id="elements-title" className="text-sm font-semibold">
        {t("elements.title")}
      </h2>
      <QueryState
        query={index}
        loading={t("elements.reading")}
        error={
          index.isError
            ? t("elements.unread", { reason: repositoryRefusal(index.error) })
            : undefined
        }
      >
        {(data) => (
          <IndexBody
            project={project}
            branch={branch}
            index={data}
            readOnly={readOnly}
            onRetire={onRetire}
          />
        )}
      </QueryState>
    </section>
  );
}

function IndexBody({
  project,
  branch,
  index,
  readOnly,
  onRetire,
}: {
  project: Project;
  branch: string;
  index: ElementIndex;
  readOnly: boolean;
  onRetire: ((path: string) => void) | undefined;
}) {
  const { t } = useTranslation(["editor", "common"]);
  const link = (path: string) => projectEditorLink(project.slug, { branch, path });
  const retiring = useRetiring(project, index).filter(
    (entry) => entry.retiring.kind === "retirable" || entry.retiring.kind === "waiting",
  );
  if (index.elements.length === 0 && index.problems.length === 0) {
    return <p className="text-sm text-muted-foreground">{t("elements.none")}</p>;
  }
  const count = index.problems.length + retiring.length;
  return (
    <>
      {count > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="text-xs font-medium text-muted-foreground">
            {t("elements.problems", { count })}
          </h3>
          <ul className="flex flex-col gap-1 text-sm">
            {index.problems.map((problem) => (
              <li
                key={`${problem.path}:${problem.code}:${problem.at?.from ?? 0}`}
                className="flex gap-2"
              >
                {problem.severity === "error" ? (
                  <CircleX
                    aria-label={t("common:words.error")}
                    className="mt-0.5 size-4 shrink-0 text-destructive"
                  />
                ) : (
                  <TriangleAlert
                    aria-label={t("common:words.warning")}
                    className="mt-0.5 size-4 shrink-0 text-status-waiting"
                  />
                )}
                <span className="flex flex-col items-start gap-1">
                  <span>
                    {saidText(problem)}{" "}
                    <Link {...link(problem.path)} className={cn("font-mono text-xs", textLink)}>
                      {fileOf(problem.path)}
                      {problem.at ? `:${problem.at.line}` : ""}
                    </Link>
                  </span>
                  {problem.code === "breaking-without-version" &&
                    problem.since !== undefined &&
                    !readOnly && (
                      <KeepVersion
                        project={project}
                        branch={branch}
                        problem={problem}
                        since={problem.since}
                        workflow={index.elements.find(
                          (element) => element.kind === "workflow" && element.path === problem.path,
                        )}
                      />
                    )}
                </span>
              </li>
            ))}
            {retiring.map(({ path, retiring: state }) => (
              <li key={`retire:${path}`} className="flex gap-2">
                {state.kind === "retirable" ? (
                  <Archive
                    aria-label={t("elements.toRetire")}
                    className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                  />
                ) : (
                  <Hourglass
                    aria-label={t("elements.waiting")}
                    className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                  />
                )}
                <span className="flex flex-col items-start gap-1">
                  <span>
                    <Link {...link(path)} className={cn("font-mono text-xs", textLink)}>
                      {fileOf(path)}
                    </Link>{" "}
                    {state.kind === "retirable"
                      ? t("elements.retirable")
                      : t("elements.maybeRetirable", {
                          reasons:
                            state.kind === "waiting"
                              ? state.environments
                                  .map((environment) => `${environment.name} ${environment.why}`)
                                  .join(", ")
                              : "",
                        })}
                  </span>
                  {state.kind === "retirable" && !readOnly && onRetire && (
                    <Button size="sm" variant="outline" onClick={() => onRetire(path)}>
                      {t("elements.retire")}
                    </Button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {ORDER.map((kind) => {
        const elements = index.elements
          .filter((element) => element.kind === kind)
          .toSorted((a, b) => (identityOf(a) ?? a.path).localeCompare(identityOf(b) ?? b.path));
        if (elements.length === 0) return null;
        return (
          <div key={kind} className="flex flex-col gap-1">
            <h3 className="text-xs font-medium text-muted-foreground">
              {PLURALS[kind]} · {elements.length}
            </h3>
            <ul className="flex flex-col gap-1 text-sm">
              {elements.map((element) => (
                <li
                  key={`${element.path}:${element.at.from}`}
                  className="flex min-w-0 items-center gap-2"
                >
                  <Link
                    {...link(element.path)}
                    className={cn("truncate font-mono", textLink)}
                    title={`${KIND_WORDS[element.kind]} · ${element.path}`}
                  >
                    {identityOf(element) ?? fileOf(element.path)}
                  </Link>
                  {element.kind === "workflow" && severalVersions(element, elements) && (
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">
                      v{element.version}
                    </span>
                  )}
                  {labelOf(element) !== undefined && (
                    <span className="truncate text-xs text-muted-foreground">
                      {labelOf(element)}
                    </span>
                  )}
                  <TriggerChip element={element} />
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {index.truncated && (
        <p className="text-xs text-muted-foreground">
          {t("elements.truncated", { count: index.elements.length })}
        </p>
      )}
    </>
  );
}

/**
 * « Créer la version N » (ADR 0022): the code its runs need, at the commit the problem names, kept beside the workflow,
 * its class renamed and listed in the module, and the workflow one version up, as drafts the
 * user commits from Changements.
 */
function KeepVersion({
  project,
  branch,
  problem,
  since,
  workflow,
}: {
  project: Project;
  branch: string;
  problem: Problem;
  /** The commit where the version started. */
  since: string;
  workflow: Element | undefined;
}) {
  const { t } = useTranslation(["editor", "common"]);
  const queryClient = useQueryClient();
  const drafts = useListDrafts(project.id, { branch });
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<{ text: string; failed: boolean }>();
  const version = workflow?.kind === "workflow" ? workflow.version + 1 : undefined;
  const modulePath = workflow?.kind === "workflow" ? workflow.modules?.[0] : undefined;

  const keep = async () => {
    if (!drafts.data) return;
    setSaid(undefined);
    if (modulePath === undefined) {
      setSaid({
        text: t("elements.noModule", { file: fileOf(problem.path) }),
        failed: true,
      });
      return;
    }
    setSending(true);
    try {
      const path = problem.path;
      // After what the panes of these files save is saved: a save landing after would write over.
      const [started, workflowSettled, moduleSettled] = await Promise.all([
        readRepositoryFile(project.id, { branch, path, commit: since }),
        settledFile(project.id, branch, path),
        settledFile(project.id, branch, modulePath),
      ]);
      for (const settled of [workflowSettled, moduleSettled]) {
        if ("failure" in settled) {
          setSaid({ text: settled.failure, failed: true });
          return;
        }
      }
      const workflowNow = "shown" in workflowSettled ? workflowSettled.shown : null;
      const moduleNow = "shown" in moduleSettled ? moduleSettled.shown : null;
      if (!workflowNow || !moduleNow || started.content === null) {
        setSaid({
          text: t("elements.cannotRead", { file: !moduleNow ? modulePath : path }),
          failed: true,
        });
        return;
      }
      const kept = keepVersion({
        path,
        before: started.content,
        after: workflowNow.text,
        module: { path: modulePath, text: moduleNow.text },
      });
      if (kept === undefined) {
        setSaid({
          text: t("elements.nothingToKeep"),
          failed: false,
        });
        return;
      }
      if ("refused" in kept) {
        setSaid({ text: kept.refused, failed: true });
        return;
      }
      await saveCreation({
        projectId: project.id,
        branch,
        drafts: drafts.data,
        files: kept.files,
        read: new Map([
          [path, workflowNow],
          [modulePath, moduleNow],
        ]),
        queryClient,
      });
      const text = t("elements.versionKept", {
        version: kept.version,
        file: fileOf(kept.keptPath),
      });
      setSaid({ text, failed: false });
      announce(text);
    } catch (error) {
      setSaid({
        text: t("elements.notCreated", { reason: repositoryRefusal(error) }),
        failed: true,
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={sending || !drafts.data || version === undefined}
        onClick={() => void keep()}
      >
        {sending
          ? t("common:creating")
          : version === undefined
            ? t("elements.createAVersion")
            : t("elements.createVersion", { version })}
      </Button>
      {said !== undefined && (
        <span
          role={said.failed ? "alert" : "status"}
          className={cn("text-xs", said.failed && "text-destructive")}
        >
          {said.text}
        </span>
      )}
    </>
  );
}

/**
 * The versions kept beside their workflow, `<slug>.v<N>.workflow.ts`, and whether each can be
 * retired (ADR 0022): every environment of the project read for its unfinished runs on it. Nothing
 * is read while the branch keeps none.
 */
function useRetiring(project: Project, index: ElementIndex) {
  const kept = index.elements.flatMap((element) =>
    element.kind === "workflow" && element.slug !== undefined && KEPT_VERSION.test(element.path)
      ? [{ path: element.path, slug: element.slug, version: element.version }]
      : [],
  );
  const readings = useEnvironmentReadings(project.id, project.environments, kept.length > 0);
  return kept.map((version): { path: string; retiring: Retiring } => ({
    path: version.path,
    retiring: retiringOf(version.slug, version.version, readings),
  }));
}

/**
 * Whether the version of a workflow says something: past the first, or beside another kept with
 * the same name, where « v2 » alone left the first without its number (test of 2026-12-15).
 */
function severalVersions(element: Element, among: readonly Element[]) {
  if (element.kind !== "workflow") return false;
  return (
    element.version > 1 ||
    among.some((other) => other !== element && identityOf(other) === identityOf(element))
  );
}
