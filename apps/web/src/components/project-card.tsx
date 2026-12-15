import type { EnvironmentProblem } from "@repo/schemas";
import { Link, type LinkProps } from "@tanstack/react-router";
import {
  ArrowLeftRight,
  CircleAlert,
  CircleDashed,
  CircleHelp,
  CodeXml,
  KeyRound,
  List,
  Lock,
  type LucideIcon,
  Settings2,
  Unplug,
} from "lucide-react";
import type { ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";

import type { Environment, Project } from "#src/api/generated/api.schemas";
import { type EnvironmentSummary, summaryOf } from "#src/components/environment-state";
import { ProjectMark } from "#src/components/place-mark";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import { Time } from "#src/components/time";
import { buttonVariants } from "#src/components/ui/button";
import { textLink } from "#src/components/ui/text-link";
import { accentOf, PLACE_COLOR } from "#src/lib/appearance";
import { defaultEnvironmentOf } from "#src/lib/environment";
import { formatCount } from "#src/lib/format";
import {
  overviewLink,
  placeOf,
  projectEditorLink,
  projectLink,
  projectSettingsLink,
  runsLink,
} from "#src/lib/links";
import { usePreference } from "#src/lib/preferences";
import { useNow } from "#src/lib/time";
import { cn } from "#src/lib/utils";

/**
 * A link of a line of text: 24 px tall at least with a mouse, 44 px on a touch screen. Its colour
 * changes in a moment under the pointer; pressed, at once: a tap has no hover.
 */
const lineLink =
  "inline-flex min-h-[max(1.5rem,24px)] items-center transition-colors pointer-coarse:min-h-11 pointer-coarse:min-w-11 hover:underline active:underline active:transition-none";

/**
 * The card of a project on the home page (P2 C of the big test): a banner in its colour, its mark
 * over the edge, its name, its tags, what it is for, a pill per environment, when it was opened
 * here and the ways to its editor, the runs of its Dev and its settings.
 */
export function ProjectCard({
  project,
  heading: Heading = "h2",
}: {
  project: Project;
  /** `h3` under the heading of its group. */
  heading?: "h2" | "h3";
}) {
  const { t } = useTranslation(["projects", "common"]);
  const color = project.color ? PLACE_COLOR[project.color] : undefined;
  const opened = usePreference((preferences) => preferences.opened[project.id]);
  const dev = defaultEnvironmentOf(project);
  return (
    <li className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card">
      <div
        aria-hidden
        className={cn(
          "relative h-18 shrink-0",
          color ? cn(color.tint, color.text) : "bg-muted text-muted-foreground",
        )}
      >
        {/* A fine dot pattern, in the colour of the project. */}
        <div className="absolute inset-0 bg-[radial-gradient(currentColor_1px,transparent_1.5px)] [background-size:12px_12px] opacity-20" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2.5 px-4 pb-3">
        {/* Its mark over the edge of the banner, in a ring of the card: a tint alone would let the
            banner through. Positioned, it is drawn after the banner, which is too. */}
        <span className="relative -mt-5 self-start rounded-[10px] bg-card ring-3 ring-card">
          <ProjectMark
            project={project}
            className="size-10 rounded-[10px] text-base [&_svg]:size-5!"
          />
        </span>
        <Heading className="min-w-0 text-base font-semibold">
          <Link {...projectLink(project.slug)} className={cn(lineLink, textLink, "max-w-full")}>
            <span className="truncate" title={project.name}>
              {project.name}
            </span>
          </Link>
        </Heading>
        {project.tags.length > 0 && (
          <ul
            aria-label={t("card.tags", { name: project.name })}
            className="flex min-w-0 flex-wrap gap-1.5"
          >
            {project.tags.map((tag) => (
              <li
                key={tag}
                title={tag}
                className="max-w-full truncate rounded-md border border-primary/25 bg-primary/10 px-1.5 text-xs leading-5 font-medium"
              >
                {tag}
              </li>
            ))}
          </ul>
        )}
        {project.description !== "" && (
          // Two lines of it: the whole in its tooltip.
          <p className="line-clamp-2 text-sm text-muted-foreground" title={project.description}>
            {project.description}
          </p>
        )}
        {project.environments.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("card.noEnvironment")}</p>
        ) : (
          <ul
            aria-label={t("card.environments", { name: project.name })}
            className="flex min-w-0 flex-wrap gap-1.5"
          >
            {project.environments.map((environment) => (
              <EnvironmentPill key={environment.id} project={project} environment={environment} />
            ))}
          </ul>
        )}
        <div className="mt-auto flex min-w-0 items-center gap-2 border-t pt-2">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">
            {opened ? <OpenedAt at={opened} /> : t("card.neverOpened")}
          </p>
          <div
            role="group"
            aria-label={t("card.links", { name: project.name })}
            className="flex shrink-0"
          >
            <QuickLink
              link={projectEditorLink(project.slug)}
              label={t("common:nav.editor")}
              project={project.name}
              icon={<CodeXml aria-hidden />}
            />
            {dev && (
              <QuickLink
                link={runsLink(placeOf(project, dev))}
                label={t("card.runsOf", { name: dev.name })}
                project={project.name}
                icon={<List aria-hidden />}
              />
            )}
            <QuickLink
              link={projectSettingsLink(project.slug)}
              label={t("common:nav.settings")}
              project={project.name}
              icon={<Settings2 aria-hidden />}
            />
          </div>
        </div>
      </div>
    </li>
  );
}

/**
 * When the project was last opened in this browser: « Ouvert il y a 2 heures », « Ouvert le
 * 10/11/2026 18:39:52 », as the viewer reads dates.
 */
function OpenedAt({ at }: { at: string }) {
  const { t } = useTranslation("projects");
  const dates = usePreference((preferences) => preferences.dates);
  const now = useNow();
  // Just opened, the clock of the page may still be a few seconds behind: « dans 3 secondes »,
  // or « maintenant », which beside « Ouvert » would read as open now.
  if (dates === "relative" && now - Date.parse(at) < 60_000) {
    return t("card.justOpened");
  }
  return (
    <Trans
      t={t}
      i18nKey={dates === "relative" ? "card.openedAgo" : "card.openedOn"}
      components={{ date: <Time value={at} /> }}
    />
  );
}

/**
 * A way to a page of the project, as an icon: its name in its tooltip, with the project's for a
 * screen reader, among the same links of the other cards.
 */
function QuickLink({
  link,
  label,
  project,
  icon,
}: {
  link: LinkProps;
  label: string;
  project: string;
  icon: ReactNode;
}) {
  const { t } = useTranslation("projects");
  return (
    <Link
      {...link}
      aria-label={t("card.linkOf", { link: label, project })}
      title={label}
      className={cn(buttonVariants({ variant: "ghost", size: "icon-xs" }), "text-muted-foreground")}
    >
      {icon}
    </Link>
  );
}

/** The icon of what does not answer: the plug of an address with no answer, the key refused… */
const PROBLEM_ICON: Partial<Record<EnvironmentProblem, LucideIcon>> = {
  unreachable: Unplug,
  refused: KeyRound,
  closed: Lock,
  mismatch: ArrowLeftRight,
};

/**
 * An environment on the card of its project: a dot of its colour, its name, and what needs a look
 * (its failures, or what does not answer); all of it in its tooltip and, after its name, for a
 * screen reader. A link to its dashboard. Its name is its text, not an `aria-label`: a label
 * would have to hold the count it shows too (WCAG 2.5.3).
 */
function EnvironmentPill({ project, environment }: { project: Project; environment: Environment }) {
  const { t } = useTranslation(["projects", "common"]);
  const ids = placeOf(project, environment);
  const health = useEnvironmentHealth(ids);
  const summary = summaryOf(health.data, health.isError);
  const label = t("common:labelled", { label: environment.name, text: summary.text });
  return (
    <li className="max-w-full min-w-0">
      <Link
        {...overviewLink(ids)}
        title={label}
        className="inline-flex min-h-[max(1.5rem,24px)] max-w-full items-center gap-1.5 rounded-full border px-2 text-xs font-medium transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 active:transition-none pointer-coarse:min-h-11"
      >
        <span
          aria-hidden
          className={cn(
            "size-2 shrink-0 rounded-full",
            accentOf(environment)?.swatch ?? "bg-muted-foreground",
          )}
        />
        <span className="truncate">{environment.name}</span>
        <SummaryMark summary={summary} />
        <span className="sr-only">{t("common:afterLabel", { text: summary.text })}</span>
      </Link>
    </li>
  );
}

/** What a pill shows of how its environment is doing: its failures as a count, or an icon. */
function SummaryMark({ summary }: { summary: EnvironmentSummary }) {
  switch (summary.kind) {
    case "up":
      return summary.failed > 0 ? (
        <span
          aria-hidden
          className="rounded-full bg-status-failed/15 px-1.5 leading-4 font-semibold text-status-failed tabular-nums"
        >
          {formatCount(summary.failed)}
        </span>
      ) : null;
    case "none":
      return <CircleDashed aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
    case "checking":
      return null;
    case "unverified":
    case "problem": {
      const Icon =
        summary.kind === "unverified"
          ? CircleHelp
          : ((summary.problem && PROBLEM_ICON[summary.problem]) ?? CircleAlert);
      return <Icon aria-hidden className="size-3.5 shrink-0 text-status-failed" />;
    }
  }
}
