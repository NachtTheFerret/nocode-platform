import { useTranslation, Trans } from "react-i18next";

import { useReadElementIndex } from "#src/api/generated/api";
import type { DraftsDraftsItem, Project } from "#src/api/generated/api.schemas";
import { useIndexWithDrafts } from "#src/components/index-with-drafts";
import { RunsLeftSaid, useEnvironmentReadings } from "#src/components/runs-left";
import { fileName } from "#src/lib/files";
import { listOf } from "#src/lib/format";
import { type RunsLeft, runsLeftOf } from "#src/lib/retiring";

/** A version of a durable workflow that a commit leaves without code, and the runs still on it. */
interface Stranded {
  /** The file that has it in the branch. */
  path: string;
  slug: string;
  version: number;
  /** The modules whose draft goes with the one of the file. */
  undeclared: string[];
  left: RunsLeft[];
}

/**
 * The versions of durable workflows that committing `checked` leaves without code while unfinished
 * runs still use them (ADR 0022): those runs would be blocked.
 */
export function useStranded({
  project,
  branch,
  drafts,
  checked,
  enabled,
}: {
  project: Project;
  branch: string;
  /** Every draft of the branch, and those the commit takes. */
  drafts: readonly DraftsDraftsItem[];
  checked: readonly DraftsDraftsItem[];
  /** Nothing is read while the window is closed. */
  enabled: boolean;
}): Stranded[] {
  const deletes = enabled && checked.some((draft) => draft.kind === "deleted");
  const before = useReadElementIndex(
    project.id,
    { branch },
    { query: { enabled: deletes, staleTime: 30_000 } },
  ).data;
  const after = useIndexWithDrafts(project.id, branch, { enabled: deletes }).data;
  // A file only moved has the code at its new place.
  const dropped = (before?.elements ?? []).flatMap((element) => {
    if (element.kind !== "workflow" || element.trigger?.type === "http") return [];
    const { path, slug, version } = element;
    const goes = checked.some((draft) => draft.kind === "deleted" && draft.path === path);
    const stays = after?.elements.some(
      (other) => other.kind === "workflow" && other.slug === slug && other.version === version,
    );
    // Its deletion took it out of its module too: both are given up together.
    const undeclared = (element.modules ?? []).filter((module) =>
      drafts.some((draft) => draft.path === module),
    );
    return goes && stays === false && slug !== undefined
      ? [{ path, slug, version, undeclared }]
      : [];
  });
  const readings = useEnvironmentReadings(
    project.id,
    project.environments,
    enabled && dropped.length > 0,
  );
  return dropped.flatMap((code) => {
    const left = runsLeftOf(code.slug, code.version, readings);
    return left.length > 0 ? [{ ...code, left }] : [];
  });
}

/** What the commit window says of them, and how to keep the code they need. */
export function StrandedRuns({ stranded }: { stranded: Stranded[] }) {
  const { t } = useTranslation("editor");
  if (stranded.length === 0) return null;
  return (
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
  );
}
