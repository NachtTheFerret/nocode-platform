import { KEPT_VERSION, kindOfPath, restoreVersion } from "@repo/element-index";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import { getReadRepositoryFileQueryOptions, useReadElementIndex } from "#src/api/generated/api";
import type { Drafts, DraftsDraftsItem, Project } from "#src/api/generated/api.schemas";
import { useIndexWithDrafts } from "#src/components/index-with-drafts";
import { saveCreation, settledFile } from "#src/components/new-element";
import { repositoryRefusal } from "#src/components/repository-settings";
import { RunsLeftSaid, useEnvironmentReadings } from "#src/components/runs-left";
import { Button } from "#src/components/ui/button";
import { announce } from "#src/lib/announce";
import { fileName } from "#src/lib/files";
import { listOf } from "#src/lib/format";
import { type RunsLeft, retiringOf, runsLeftOf } from "#src/lib/retiring";

/** A version of a durable workflow that a commit leaves without code, where runs need it. */
interface Stranded {
  /** The file that has it in the branch. */
  path: string;
  slug: string;
  version: number;
  /**
   * What the commit does of it: the file goes, its workflow takes a higher number, so that the old
   * code can stay beside it, or the file has something else (another slug, a lower number).
   */
  how: "deleted" | "raised" | "changed";
  /** The modules that list it, the first one where the old code would be listed too. */
  modules: string[];
  /** The unfinished runs that use it, by environment. */
  left: RunsLeft[];
  /** None is known to, but these environments do not say. */
  silent: { name: string; why: string }[];
}

/**
 * The versions of durable workflows that committing `checked` leaves without code while unfinished
 * runs use them, or may (ADR 0022): those runs would be blocked. However they go: their file
 * deleted (test of 2026-12-15, K22), or their number changed by hand (M6).
 */
export function useStranded({
  project,
  branch,
  drafts,
  checked,
  raised,
  enabled,
}: {
  project: Project;
  branch: string;
  /** Every draft of the branch, and those the commit takes. */
  drafts: readonly DraftsDraftsItem[];
  checked: readonly DraftsDraftsItem[];
  /** The files whose old code the commit keeps by itself, as it raises their version. */
  raised: readonly string[];
  /** Nothing is read while the window is closed. */
  enabled: boolean;
}): Stranded[] {
  const touches =
    enabled &&
    checked.some((draft) => draft.kind !== "added" && kindOfPath(draft.path) === "workflow");
  const before = useReadElementIndex(
    project.id,
    { branch },
    { query: { enabled: touches, staleTime: 30_000 } },
  ).data;
  const drafted = useIndexWithDrafts(project.id, branch, { enabled: touches }).data;
  // The branch as the commit leaves it: a file left out of it stays as it was.
  const out = new Set(drafts.flatMap((draft) => (checked.includes(draft) ? [] : [draft.path])));
  const after =
    before && drafted
      ? [
          ...drafted.elements.filter((element) => !out.has(element.path)),
          ...before.elements.filter((element) => out.has(element.path)),
        ]
      : undefined;
  const dropped = (before?.elements ?? []).flatMap((element) => {
    if (element.kind !== "workflow" || element.trigger?.type === "http") return [];
    const { path, slug, version, modules = [] } = element;
    const draft = checked.find((candidate) => candidate.path === path);
    if (!draft || !after || slug === undefined || raised.includes(path)) return [];
    // A file only moved has the code at its new place.
    const stays = after.some(
      (other) => other.kind === "workflow" && other.slug === slug && other.version === version,
    );
    if (stays) return [];
    const now = after.find((other) => other.kind === "workflow" && other.path === path);
    const how: Stranded["how"] =
      draft.kind === "deleted"
        ? "deleted"
        : now?.kind === "workflow" &&
            now.slug === slug &&
            now.version > version &&
            !KEPT_VERSION.test(path)
          ? "raised"
          : "changed";
    return [{ path, slug, version, how, modules }];
  });
  const readings = useEnvironmentReadings(
    project.id,
    project.environments,
    enabled && dropped.length > 0,
  );
  return dropped.flatMap((code): Stranded[] => {
    const left = runsLeftOf(code.slug, code.version, readings);
    const retiring = retiringOf(code.slug, code.version, readings);
    // « Supprimer » said already which environments do not answer, before it made the draft.
    const silent =
      code.how !== "deleted" && left.length === 0 && retiring.kind === "waiting"
        ? retiring.environments
        : [];
    return left.length > 0 || silent.length > 0 ? [{ ...code, left, silent }] : [];
  });
}

/**
 * What the commit window says of them, and how to keep the code they need: for a number raised by
 * hand, « Garder l'ancien code » writes it beside the workflow, as drafts of the same commit.
 */
export function StrandedRuns({
  project,
  branch,
  drafts,
  stranded,
  disabled,
  onKeeping,
  onKept,
}: {
  project: Project;
  branch: string;
  drafts: Drafts;
  stranded: Stranded[];
  disabled: boolean;
  /** While the old code is being written: the commit waits for it. */
  onKeeping: (keeping: boolean) => void;
  /** The files written, to commit with the others. */
  onKept: (paths: string[]) => void;
}) {
  const { t } = useTranslation("editor");
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState<string>();

  const keep = async ({ path, version, modules: [modulePath] }: Stranded) => {
    setFailure(undefined);
    if (modulePath === undefined) {
      setFailure(t("commit.noModule", { path, version }));
      return;
    }
    onKeeping(true);
    try {
      // The code of the branch, as the window compares the draft with it.
      const [old, module] = await Promise.all([
        queryClient.fetchQuery(getReadRepositoryFileQueryOptions(project.id, { branch, path })),
        settledFile(project.id, branch, modulePath),
      ]);
      if ("failure" in module) {
        setFailure(module.failure);
        return;
      }
      if (old.content === null || !module.shown) {
        setFailure(t("commit.unread", { path: module.shown ? path : modulePath }));
        return;
      }
      const kept = restoreVersion({
        path,
        text: old.content,
        version,
        module: { path: modulePath, text: module.shown.text },
      });
      if ("refused" in kept) {
        setFailure(kept.refused);
        return;
      }
      await saveCreation({
        projectId: project.id,
        branch,
        drafts,
        files: kept.files,
        read: new Map([[modulePath, module.shown]]),
        queryClient,
      });
      onKept(kept.files.map((file) => file.path));
      announce(t("commit.kept", { version, file: fileName(kept.keptPath) }));
    } catch (error) {
      setFailure(t("commit.notKept", { reason: repositoryRefusal(error) }));
    } finally {
      onKeeping(false);
    }
  };

  const line = (one: Stranded) => {
    const { path, slug, version, how, left, silent } = one;
    // Its deletion took it out of its modules too: both are given up together.
    const undeclared = one.modules.filter((module) =>
      drafts.drafts.some((draft) => draft.path === module),
    );
    const key =
      silent.length > 0
        ? "commit.runsUnknown"
        : how === "deleted"
          ? undeclared.length > 0
            ? "commit.strandedWith"
            : "commit.strandedOne"
          : how === "raised"
            ? "commit.strandedRaised"
            : "commit.strandedChanged";
    return (
      <li key={`${path}:${version}`} className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span>
          <Trans
            t={t}
            i18nKey={key}
            values={{
              file: fileName(path),
              slug,
              version,
              others: listOf(undeclared.map(fileName)),
              environments: silent.map(({ name, why }) => `${name} ${why}`).join(", "),
            }}
            components={{
              b: <span className="font-medium" />,
              code: <code className="font-mono" />,
              runs: (
                <RunsLeftSaid
                  slug={slug}
                  version={version}
                  left={left}
                  without={how === "deleted" ? "file" : "code"}
                />
              ),
            }}
          />
        </span>
        {how === "raised" && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={disabled}
            aria-label={t("commit.keepNamed", { version, slug })}
            onClick={() => void keep(one)}
          >
            {t("commit.keep")}
          </Button>
        )}
      </li>
    );
  };
  const blocked = stranded.filter(({ left }) => left.length > 0);
  const unknown = stranded.filter(({ left }) => left.length === 0);
  return (
    <>
      {blocked.length > 0 && (
        <ul
          aria-label={t("commit.stranded")}
          className="flex flex-col gap-1 rounded-lg bg-status-failed/12 px-3 py-2 text-sm"
        >
          {blocked.map(line)}
        </ul>
      )}
      {unknown.length > 0 && (
        <ul
          aria-label={t("commit.maybeStranded")}
          className="flex flex-col gap-1 rounded-lg bg-muted/60 px-3 py-2 text-sm"
        >
          {unknown.map(line)}
        </ul>
      )}
      {failure !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
    </>
  );
}
