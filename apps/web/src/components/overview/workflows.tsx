import { Link } from "@tanstack/react-router";
import { ArrowRight, ChevronRight, Workflow } from "lucide-react";

import { useListEnvironmentWorkflows } from "#src/api/generated/api";
import type { AdminWorkflows, AdminWorkflowsWorkflowsItem } from "#src/api/generated/api.schemas";
import { StaleNotice } from "#src/components/load-state";
import type { UpState } from "#src/components/overview/tiles";
import { Panel, PanelQuery } from "#src/components/panel";
import { RunStatusLabel, STATUS_TEXT } from "#src/components/status";
import { Time } from "#src/components/time";
import { countOf, formatCount } from "#src/lib/format";
import { type EnvironmentPlace, runsLink } from "#src/lib/links";
import { environmentQuery } from "#src/lib/polling";
import { cn } from "#src/lib/utils";

/** The most rows drawn invisible while the workflows load: past it, the page is long anyway. */
const GHOST_ROWS = 30;

/**
 * As many workflows as the state counted, as they usually read (a name, a last run): the height of
 * the panel while they load.
 */
function ghostOf(state: UpState): AdminWorkflows {
  return {
    workflows: Array.from({ length: Math.min(state.workflows, GHOST_ROWS) }, (_, index) => ({
      slug: `workflow-${index}`,
      name: "Le nom du workflow",
      enabled: true,
      currentVersion: 1,
      versions: [{ version: 1, status: "active", trigger: "event", createdAt: null }],
      runs: {},
      counts: state.counts,
      recent: state.recent ? { hours: 24, since: null, runs: 0, failed: 0 } : undefined,
      lastRunAt: state.revision >= 1 ? null : undefined,
    })),
  };
}

/**
 * The workflows of the environment, read as often as the tiles: their numbers add up to theirs.
 * A table when the panel is 56rem wide, cards under that: the table needs that much, and a
 * tablet, or a laptop beside the sidebar, has less. Both are drawn, the other hidden by the width
 * of the panel: nothing to measure, nothing that swaps after a frame.
 */
export function Workflows({ ids, state }: { ids: EnvironmentPlace; state: UpState }) {
  const workflows = useListEnvironmentWorkflows(ids.projectId, ids.environmentId, {
    query: environmentQuery,
  });
  return (
    <Panel title="Workflows" icon={Workflow}>
      <StaleNotice query={workflows} className="px-4 pt-3">
        Les workflows n'ont pas pu être relus : ils sont montrés tels qu'ils étaient.
      </StaleNotice>
      <PanelQuery query={workflows} loading="Chargement des workflows…" ghost={ghostOf(state)}>
        {(data) =>
          data.workflows.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">
              Aucun workflow : le projet n'en a synchronisé aucun.
            </p>
          ) : (
            <>
              <WorkflowCards data={data} ids={ids} />
              <WorkflowsTable data={data} ids={ids} />
            </>
          )
        }
      </PanelQuery>
    </Panel>
  );
}

/** What the workflows of a project of this revision give. */
function givenOf(data: AdminWorkflows) {
  return {
    // Revision 1 counts the active runs and the last 24 hours; revision 0, every run by status.
    active: data.workflows[0]?.counts === "active",
    // Before revision 1, no last run is given: a dash would say the workflow never ran.
    lastRun: data.workflows.some((workflow) => workflow.lastRunAt !== undefined),
  };
}

/** What a row and a card both say of a workflow. */
function factsOf(workflow: AdminWorkflowsWorkflowsItem) {
  return {
    trigger:
      workflow.versions.find((version) => version.version === workflow.currentVersion)?.trigger ??
      "—",
    counts: Object.entries(workflow.runs).filter(([, count]) => count > 0),
    failed: workflow.recent?.failed ?? 0,
  };
}

/** The runs of a workflow by status: a status word and its count each, in its colour. */
function Counts({ counts }: { counts: [string, number][] }) {
  return (
    <span className="flex flex-wrap gap-x-2 gap-y-0.5">
      {counts.map(([status, count]) => (
        <span key={status} className="inline-flex items-center gap-1 whitespace-nowrap">
          <RunStatusLabel status={status} className="text-xs" />
          <span className="font-mono text-xs">{formatCount(count)}</span>
        </span>
      ))}
    </span>
  );
}

/**
 * A card a workflow, one column, two from 42rem. The slug is the link to its runs, and the whole
 * card its target (a stretched link): a tap anywhere on it goes there.
 */
function WorkflowCards({ data, ids }: { data: AdminWorkflows; ids: EnvironmentPlace }) {
  const { active, lastRun } = givenOf(data);
  return (
    <ul aria-label="Workflows" className="grid grid-cols-1 gap-3 p-4 @2xl:grid-cols-2 @4xl:hidden">
      {data.workflows.map((workflow) => {
        const { trigger, counts, failed } = factsOf(workflow);
        return (
          <li
            key={workflow.slug}
            className="relative flex min-w-0 flex-col gap-1 rounded-lg border bg-background p-3 pr-9 text-xs text-muted-foreground hover:bg-row-hover active:bg-row-focus has-focus-visible:ring-2 has-focus-visible:ring-ring"
          >
            <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <Link
                {...runsLink(ids, { workflow: workflow.slug })}
                className="min-w-0 font-mono text-[0.8rem] font-medium wrap-anywhere text-foreground outline-none after:absolute after:inset-0 after:rounded-lg"
              >
                <span className="sr-only">Les runs de </span>
                {workflow.slug}
              </Link>
              <span className="font-mono text-foreground">v{workflow.currentVersion}</span>
              {workflow.versions.length > 1 && (
                <span>{countOf(workflow.versions.length, "version")}</span>
              )}
              {!workflow.enabled && <span className="text-status-waiting">désactivé</span>}
            </span>
            <ChevronRight
              aria-hidden
              className="absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
            {workflow.name !== workflow.slug && <span>{workflow.name}</span>}
            <span>
              {trigger}
              {lastRun && (
                <>
                  {" · "}
                  {workflow.lastRunAt ? (
                    <>
                      dernier run <Time value={workflow.lastRunAt} />
                    </>
                  ) : (
                    "aucun run"
                  )}
                </>
              )}
            </span>
            {counts.length === 0 ? (
              <span>{active ? "Aucun run actif" : "Aucun run"}</span>
            ) : (
              <Counts counts={counts} />
            )}
            {active && workflow.recent && (
              <span>
                {workflow.recent.hours}&nbsp;h : {countOf(workflow.recent.runs, "run")},{" "}
                <span className={cn(failed > 0 && STATUS_TEXT.failed)}>
                  {countOf(failed, "échec")}
                </span>
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * A row a workflow, from 56rem. Its cells keep to one line, but the workflow's (a slug and a name)
 * and the active runs': as wide as that makes them, the table fits its panel at that width; a
 * workflow of the project too long for it scrolls in its box, at any width, not as data comes.
 */
function WorkflowsTable({ data, ids }: { data: AdminWorkflows; ids: EnvironmentPlace }) {
  const { active, lastRun } = givenOf(data);
  return (
    <div className="hidden overflow-x-auto @4xl:block">
      <table aria-label="Workflows" className="w-full text-sm">
        <thead className="text-left text-xs whitespace-nowrap text-muted-foreground">
          <tr className="border-b">
            <th className="px-4 py-2 font-medium">Workflow</th>
            <th className="px-3 py-2 font-medium">Version</th>
            <th className="px-3 py-2 font-medium">Déclencheur</th>
            <th className="px-3 py-2 font-medium">{active ? "Actifs" : "Runs par statut"}</th>
            {active && <th className="px-3 py-2 text-right font-medium">24 h</th>}
            {active && <th className="px-3 py-2 text-right font-medium">Échecs 24 h</th>}
            {lastRun && <th className="px-3 py-2 font-medium">Dernier run</th>}
            <th className="px-3 py-2">
              <span className="sr-only">Runs</span>
            </th>
          </tr>
        </thead>
        <tbody className="whitespace-nowrap">
          {data.workflows.map((workflow) => {
            const { trigger, counts, failed } = factsOf(workflow);
            return (
              <tr key={workflow.slug} className="border-b last:border-0 hover:bg-row-hover">
                <td className="min-w-44 px-4 py-2 whitespace-normal">
                  <div className="font-mono text-[0.8rem]">{workflow.slug}</div>
                  {workflow.name !== workflow.slug && (
                    <div className="text-xs text-muted-foreground">{workflow.name}</div>
                  )}
                  {!workflow.enabled && (
                    <div className="text-xs text-status-waiting">désactivé</div>
                  )}
                </td>
                <td className="px-3 py-2 font-mono">
                  v{workflow.currentVersion}
                  {workflow.versions.length > 1 && (
                    <span
                      className="ml-1 text-xs text-muted-foreground"
                      title={workflow.versions
                        .map((version) => `v${version.version} : ${version.status}`)
                        .join("\n")}
                    >
                      +{workflow.versions.length - 1}
                    </span>
                  )}
                </td>
                <td className="px-3 py-2 text-muted-foreground">{trigger}</td>
                <td className="min-w-40 px-3 py-2 whitespace-normal">
                  {counts.length === 0 ? (
                    <span className="text-muted-foreground">—</span>
                  ) : (
                    <Counts counts={counts} />
                  )}
                </td>
                {active && (
                  <td className="px-3 py-2 text-right font-mono">
                    {formatCount(workflow.recent?.runs ?? 0)}
                  </td>
                )}
                {active && (
                  <td
                    className={cn(
                      "px-3 py-2 text-right font-mono",
                      failed > 0 && STATUS_TEXT.failed,
                    )}
                  >
                    {formatCount(failed)}
                  </td>
                )}
                {lastRun && (
                  <td className="px-3 py-2 text-muted-foreground">
                    <Time value={workflow.lastRunAt ?? null} />
                  </td>
                )}
                <td className="px-3 py-1 text-right">
                  <Link
                    {...runsLink(ids, { workflow: workflow.slug })}
                    aria-label={`Les runs de ${workflow.slug}`}
                    className="inline-flex min-h-[max(1.5rem,24px)] items-center gap-1 rounded px-1 text-xs text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
                  >
                    Runs <ArrowRight aria-hidden className="size-3.5" />
                  </Link>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
