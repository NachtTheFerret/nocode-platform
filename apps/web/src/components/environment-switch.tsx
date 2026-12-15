import { Menu } from "@base-ui/react/menu";
import { Link, useParams } from "@tanstack/react-router";
import { Check, ChevronsUpDown, Layers } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useListProjects, useReadEnvironmentHealth } from "#src/api/generated/api";
import type { Environment, EnvironmentHealth, Project } from "#src/api/generated/api.schemas";
import { type ApplicationLook, StateDisc } from "#src/components/sidebar-place";
import { MenuPopup, MenuRoot, menuItem } from "#src/components/ui/menu";
import { i18n } from "#src/i18n/i18n";
import { accentOf, PLACE_ICON } from "#src/lib/appearance";
import { type EnvironmentSlugs, overviewLink, placeOf, runsLink } from "#src/lib/links";
import { ROOMY, useMediaQuery } from "#src/lib/media";
import { POLL_MS } from "#src/lib/polling";
import { PROBLEM_SHORT } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

/** The environments not shown are read less often: their state is a hint, not the page. */
const OTHER_POLL_MS = 30_000;

/** How an environment is doing as a whole, from the health of its applications. */
export function overallOf(health: EnvironmentHealth | undefined, failed: boolean): ApplicationLook {
  // A check that failed keeps the data of the one before, which is no longer known to hold.
  if (failed) {
    return {
      tone: "text-status-waiting",
      disc: "question",
      words: i18n.t("environments:overall.notChecked"),
      short: i18n.t("environments:overall.notChecked"),
    };
  }
  if (!health) {
    return {
      tone: "text-muted-foreground",
      disc: "dots",
      words: i18n.t("environments:overall.checkingNow"),
      short: i18n.t("environments:overall.checking"),
    };
  }
  if (health.environment.state === "none") {
    return {
      tone: "text-muted-foreground",
      disc: null,
      words: i18n.t("environments:overall.noApi"),
      short: i18n.t("environments:overall.noApi"),
    };
  }
  const down = health.applications.filter((application) => application.state !== "up");
  if (health.environment.state === "unread" && down.length === health.applications.length) {
    return {
      tone: "text-status-failed",
      disc: "cross",
      words: i18n.t("environments:overall.noAnswer"),
      short: i18n.t("environments:problemShort.unreachable"),
    };
  }
  if (down.length === 0) {
    return {
      tone: "text-status-completed",
      disc: null,
      words: i18n.t("environments:overall.up"),
      short: i18n.t("environments:overall.up"),
    };
  }
  const first = down[0]!;
  const words = i18n.t("environments:overall.some", {
    up: health.applications.length - down.length,
    total: health.applications.length,
  });
  if (first.state === "refused") {
    return { tone: "text-status-waiting", disc: "key", words, short: PROBLEM_SHORT.refused };
  }
  return {
    tone: "text-status-failed",
    disc: first.state === "unreachable" || first.state === "blocked" ? "cross" : "bang",
    words,
    short: PROBLEM_SHORT[first.state as keyof typeof PROBLEM_SHORT] ?? words,
  };
}

/**
 * The environment of the page among those of its project: one link each, to the same page in
 * that environment, the one of the page marked current. A list of links, not radio buttons: each
 * goes to another page.
 */
export function EnvironmentSwitch({ place }: { place: EnvironmentSlugs }) {
  const { t } = useTranslation(["environments", "common"]);
  const projects = useListProjects();
  const roomy = useMediaQuery(ROOMY);
  const project = projects.data?.projects.find((candidate) => candidate.slug === place.project);
  if (!project || project.environments.length === 0) {
    return null;
  }
  const current = project.environments.find((item) => item.slug === place.environment);
  // The four of a project hold beside the crumbs from 1 280 px only (a tablet squeezed its crumbs
  // to nothing), and more than four nowhere: the menu then. Rendered only where they show, the
  // segments read the health of their environments only there.
  if (roomy && project.environments.length <= 4) {
    return (
      <ul
        aria-label={t("common:words.environment")}
        className="flex min-w-0 items-center gap-0.5 rounded-md border p-0.5"
      >
        {project.environments.map((environment) => (
          <Segment
            key={environment.id}
            project={project}
            environment={environment}
            current={environment === current}
          />
        ))}
      </ul>
    );
  }
  if (!current) {
    return null;
  }
  // The environment of the page alone, which opens the others.
  return (
    <MenuRoot>
      <Menu.Trigger
        aria-label={t("switch.label", { name: current.name })}
        // Its height from its line, never fixed: a box of a fixed height in the sticky header makes
        // Chromium scroll the page as it takes the focus.
        className="hit-area flex items-center gap-1 rounded-md border px-2 py-0.5 text-sm leading-6 font-medium [&_svg]:size-3.5"
      >
        <span title={current.name} className="max-w-[8rem] truncate">
          {current.name}
        </span>
        <ChevronsUpDown aria-hidden className="text-muted-foreground" />
      </Menu.Trigger>
      <MenuPopup className="w-56">
        {project.environments.map((environment) => (
          <Menu.Item
            key={environment.id}
            className={menuItem}
            render={<Link {...overviewLink(placeOf(project, environment))} />}
          >
            <span title={environment.name} className="min-w-0 flex-1 truncate">
              {environment.name}
            </span>
            {environment === current && (
              <Check aria-label={t("switch.current")} className="size-4" />
            )}
          </Menu.Item>
        ))}
      </MenuPopup>
    </MenuRoot>
  );
}

/**
 * The failures of an environment in its last hours, beside its name: the count, then what it
 * counts for a screen reader, apart from the name: « Production 2 échecs en 24 h ».
 */
export function FailureCount({ failed, hours }: { failed: number; hours: number }) {
  const { t } = useTranslation("environments");
  return (
    <span className="font-mono text-xs text-status-failed">
      {" "}
      {failed} <span className="sr-only">{t("failuresAfterCount", { count: failed, hours })}</span>
    </span>
  );
}

function Segment({
  project,
  environment,
  current,
}: {
  project: Project;
  environment: Environment;
  current: boolean;
}) {
  const { t } = useTranslation(["environments", "common"]);
  const other = placeOf(project, environment);
  const health = useReadEnvironmentHealth(other.projectId, other.environmentId, {
    // Read again at its pace: a failed read is said at once, not tried three times first.
    query: { retry: false, refetchInterval: current ? POLL_MS.environment : OTHER_POLL_MS },
  });
  const look = overallOf(health.data, health.isError);
  const recent =
    !health.isError && health.data?.environment.state === "up"
      ? health.data.environment.recent
      : null;
  const failing = recent && recent.failed > 0 ? recent : null;
  const params = useParams({ strict: false }) as { runId?: string };
  const accent = accentOf(environment);
  const Icon = environment.icon ? PLACE_ICON[environment.icon] : Layers;
  const said = t("common:labelled", {
    label: environment.name,
    text: failing
      ? t("overall.withFailures", {
          state: look.words,
          count: failing.failed,
          hours: failing.hours,
        })
      : look.words,
  });
  const className = cn(
    "hit-area flex min-w-0 items-center gap-1.5 rounded px-2 py-0.5 text-sm leading-5 text-muted-foreground transition-colors hover:text-foreground [&_svg]:size-3.5",
    current && "bg-sidebar-accent font-medium text-foreground",
    current && accent && cn(accent.tint, accent.text),
  );
  const content = (
    <>
      <span aria-hidden className="relative flex shrink-0">
        <Icon className={look.tone} />
        <StateDisc
          disc={look.disc}
          className="-right-0.5 -bottom-0.5 size-2 ring-1 ring-background"
        />
      </span>
      {/* Its name is its visible text, then what a screen reader also says: the visible text
          comes first in it, whole, as a voice control reads it. */}
      <span title={environment.name} className="truncate">
        {environment.name}
      </span>
      {!current && failing && <FailureCount failed={failing.failed} hours={failing.hours} />}
      <span className="sr-only">: {look.words}</span>
    </>
  );
  return (
    <li className="min-w-0">
      {params.runId ? (
        // A run is in one environment: in another, the runs of the same page.
        <Link
          {...runsLink(other)}
          title={said}
          aria-current={current ? "page" : undefined}
          className={className}
        >
          {content}
        </Link>
      ) : (
        <Link
          to="."
          params={(previous: Record<string, string>) => ({
            ...previous,
            environment: environment.slug,
          })}
          search={(previous: Record<string, unknown>) => ({
            ...previous,
            run: undefined,
            after: undefined,
          })}
          title={said}
          aria-current={current ? "page" : undefined}
          className={className}
        >
          {content}
        </Link>
      )}
    </li>
  );
}
