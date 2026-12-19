import { Menu } from "@base-ui/react/menu";
import { Link, type LinkProps, useMatch, useParams } from "@tanstack/react-router";
import {
  Activity,
  AppWindow,
  Check,
  ChevronsUpDown,
  CodeXml,
  Database,
  FolderOpen,
  GitPullRequest,
  Layers,
  LayoutDashboard,
  List,
  Plus,
  Server,
  Settings2,
  SlidersHorizontal,
  Waypoints,
  Workflow,
  Zap,
} from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useListProjects, useReadEnvironmentHealth } from "#src/api/generated/api";
import type { Environment, EnvironmentHealth, Project } from "#src/api/generated/api.schemas";
import { ProjectMark } from "#src/components/place-mark";
import { MenuPopup, MenuRoot, menuItem } from "#src/components/ui/menu";
import { Separator } from "#src/components/ui/separator";
import { i18n } from "#src/i18n/i18n";
import { accentOf, PLACE_ICON } from "#src/lib/appearance";
import { byGroup } from "#src/lib/application-groups";
import { useApplicationsRead } from "#src/lib/applications-read";
import { defaultEnvironmentOf } from "#src/lib/environment";
import {
  applicationLink,
  databaseLink,
  type EnvironmentPlace,
  environmentSettingsLink,
  eventsLink,
  fluxLink,
  homeLink,
  monitoringLink,
  newProjectLink,
  overviewLink,
  placeOf,
  mergeRequestsLink,
  projectEditorLink,
  projectLink,
  projectSettingsLink,
  runsLink,
  workflowsLink,
} from "#src/lib/links";
import { POLL_MS } from "#src/lib/polling";
import { usePreference } from "#src/lib/preferences";
import { PROBLEM, PROBLEM_SHORT } from "#src/lib/runs";
import { rememberPlace } from "#src/lib/test-mode";
import { useNow } from "#src/lib/time";
import { cn } from "#src/lib/utils";

/** The page the viewer is on: a stronger shade, and a heavier weight, in both themes. */
const CURRENT =
  "aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-medium aria-[current=page]:text-sidebar-accent-foreground";

/** A row of the sidebar: a link or a button, its icon then its name; 44 px on a touch screen. */
export const ROW =
  "flex items-center gap-2 rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground active:bg-sidebar-accent pointer-coarse:min-h-11 [&_svg]:size-4 [&_svg]:shrink-0";

/** An item of the folded sidebar, an icon alone: a 44 px target on a touch screen. */
export const RAIL_ITEM = "size-8 justify-center pointer-coarse:size-11";

/** How each application of an environment is doing, read every 10 s once its place is known. */
export function useEnvironmentHealth(place: EnvironmentPlace | undefined) {
  return useReadEnvironmentHealth(place?.projectId ?? "", place?.environmentId ?? "", {
    query: { enabled: place !== undefined, retry: false, refetchInterval: POLL_MS.environment },
  });
}

/**
 * The project and the environment the sidebar is about: those of the page, else the last ones
 * visited, else the first project and its Dev. A page with no environment keeps the one visited
 * last.
 */
export function useSidebarPlace() {
  const projects = useListProjects();
  const slugs = useParams({ strict: false }) as { project?: string; environment?: string };
  const last = usePreference((preferences) => preferences.lastPlace);
  const list = projects.data?.projects ?? [];
  const project =
    list.find((candidate) => candidate.slug === slugs.project) ??
    list.find((candidate) => candidate.slug === last?.project) ??
    list[0];
  const environment =
    project?.environments.find((candidate) => candidate.slug === slugs.environment) ??
    (last?.project === project?.slug
      ? project?.environments.find((candidate) => candidate.slug === last?.environment)
      : undefined) ??
    (project && defaultEnvironmentOf(project));
  return { list, project, environment };
}

/**
 * The places of the sidebar: the project, chosen in a menu; its overview; the pages of its
 * environment, its monitoring among them; its applications, each in the state it is in there.
 */
export function SidebarPlace({ rail }: { rail: boolean }) {
  const { t } = useTranslation(["shell", "common"]);
  const { list, project, environment } = useSidebarPlace();
  // Its applications are its folders apps/*: read again as its pages open.
  useApplicationsRead(project?.id);
  if (!project) {
    return null;
  }
  return (
    <div className={cn("flex flex-col gap-0.5", rail && "items-center")}>
      <ProjectPicker project={project} projects={list} rail={rail} />
      <PlaceLink
        link={projectLink(project.slug)}
        exact
        icon={<FolderOpen aria-hidden />}
        label={t("common:nav.project")}
        rail={rail}
      />
      <PlaceLink
        link={mergeRequestsLink(project.slug)}
        icon={<GitPullRequest aria-hidden />}
        label={t("common:nav.mergeRequests")}
        rail={rail}
      />
      <PlaceLink
        link={projectEditorLink(project.slug)}
        icon={<CodeXml aria-hidden />}
        label={t("common:nav.editor")}
        rail={rail}
      />
      <PlaceLink
        link={projectSettingsLink(project.slug)}
        exact
        icon={<Settings2 aria-hidden />}
        label={t("common:nav.projectSettings")}
        rail={rail}
      />
      {environment && <EnvironmentGroup project={project} environment={environment} rail={rail} />}
    </div>
  );
}

/**
 * A place of the sidebar: its icon and its name, the icon alone in the rail (its name in its
 * tooltip, and for a screen reader). Current on its pages, whatever their search.
 */
export function PlaceLink({
  link,
  exact = false,
  icon,
  label,
  name,
  rail,
}: {
  link: LinkProps;
  /** Current on its own page only, not under it. */
  exact?: boolean;
  icon: ReactNode;
  label: string;
  /** Its name, when the label alone would be another place's: it starts with the label. */
  name?: string;
  rail: boolean;
}) {
  return (
    <Link
      {...link}
      activeOptions={{ exact, includeSearch: false }}
      aria-label={name}
      title={rail ? (name ?? label) : undefined}
      className={cn(ROW, CURRENT, rail ? RAIL_ITEM : "px-2 py-1.5")}
    >
      {icon}
      <span className={cn(rail && "sr-only")}>{label}</span>
    </Link>
  );
}

/** The project of the sidebar, and a menu to go to another one, to all of them, or to a new one. */
function ProjectPicker({
  project,
  projects,
  rail,
}: {
  project: Project;
  projects: Project[];
  rail: boolean;
}) {
  const { t } = useTranslation("shell");
  return (
    <MenuRoot>
      <Menu.Trigger
        title={t("place.switchProject")}
        className={cn(
          "flex items-center gap-2 rounded-md font-medium hover:bg-sidebar-accent active:bg-sidebar-accent pointer-coarse:min-h-11 [&_svg]:size-4 [&_svg]:shrink-0",
          rail ? RAIL_ITEM : "w-full px-2 py-1.5 text-left",
        )}
      >
        <ProjectMark project={project} />
        {/* Cut in a narrow sidebar: whole in its tooltip. */}
        <span title={project.name} className={cn("min-w-0 flex-1 truncate", rail && "sr-only")}>
          {project.name}
        </span>
        {!rail && <ChevronsUpDown aria-hidden className="text-muted-foreground" />}
      </Menu.Trigger>
      <MenuPopup className="w-60">
        {projects.map((item) => (
          <Menu.Item
            key={item.id}
            className={menuItem}
            render={<Link {...projectLink(item.slug)} />}
          >
            <ProjectMark project={item} />
            <span title={item.name} className="min-w-0 flex-1 truncate">
              {item.name}
            </span>
            {item.id === project.id && (
              <Check aria-label={t("place.currentProject")} className="size-4" />
            )}
          </Menu.Item>
        ))}
        <Menu.Separator className="my-1 h-px bg-border" />
        <Menu.Item className={menuItem} render={<Link {...homeLink()} />}>
          <List aria-hidden className="size-4" />
          {t("place.allProjects")}
        </Menu.Item>
        <Menu.Item className={menuItem} render={<Link {...newProjectLink()} />}>
          <Plus aria-hidden className="size-4" />
          {t("place.newProject")}
        </Menu.Item>
      </MenuPopup>
    </MenuRoot>
  );
}

/**
 * The environment of the console, and a menu to go to another one: to the same page there on a
 * page of an environment (to its runs from a run, which is in one environment only), else to its
 * dashboard. The editor stays: the environment chosen there is the one its test mode drives.
 */
function EnvironmentPicker({
  project,
  environment,
  rail,
}: {
  project: Project;
  environment: Environment;
  rail: boolean;
}) {
  const { t } = useTranslation("shell");
  const params = useParams({ strict: false }) as { environment?: string; runId?: string };
  const editor = useMatch({ from: "/projects/$project/editor/", shouldThrow: false });
  const accent = accentOf(environment);
  const linkTo = (other: Environment) => {
    const place = placeOf(project, other);
    if (params.runId) {
      return <Link {...runsLink(place)} />;
    }
    if (params.environment) {
      return (
        <Link
          to="."
          params={(previous: Record<string, string>) => ({
            ...previous,
            environment: other.slug,
          })}
          search={(previous: Record<string, unknown>) => ({
            ...previous,
            run: undefined,
            after: undefined,
          })}
        />
      );
    }
    return <Link {...overviewLink(place)} />;
  };
  return (
    <MenuRoot>
      <Menu.Trigger
        // Its name starts with what it shows (WCAG 2.5.3).
        aria-label={t("place.consoleEnvironment", { name: environment.name })}
        title={t("place.switchEnvironment")}
        className={cn(
          "flex items-center gap-2 rounded-md font-medium hover:bg-sidebar-accent active:bg-sidebar-accent pointer-coarse:min-h-11 [&_svg]:size-4 [&_svg]:shrink-0",
          rail ? RAIL_ITEM : "w-full px-2 py-1.5 text-left",
          accent?.text,
        )}
      >
        <EnvironmentIcon environment={environment} />
        {/* Cut in a narrow sidebar: whole in its tooltip. */}
        <span
          title={environment.name}
          className={cn("min-w-0 flex-1 truncate text-foreground", rail && "sr-only")}
        >
          {environment.name}
        </span>
        {!rail && <ChevronsUpDown aria-hidden className="text-muted-foreground" />}
      </Menu.Trigger>
      <MenuPopup className="w-60">
        {project.environments.map((item) => (
          <Menu.Item
            key={item.id}
            className={menuItem}
            // The last place visited is the environment of the sidebar on a page that has none.
            {...(editor
              ? { onClick: () => rememberPlace(project.slug, item) }
              : { render: linkTo(item) })}
          >
            <span className={cn("flex [&_svg]:size-4", accentOf(item)?.text)}>
              <EnvironmentIcon environment={item} />
            </span>
            <span title={item.name} className="min-w-0 flex-1 truncate">
              {item.name}
            </span>
            {item.id === environment.id && (
              <Check aria-label={t("place.currentEnvironment")} className="size-4" />
            )}
          </Menu.Item>
        ))}
      </MenuPopup>
    </MenuRoot>
  );
}

/**
 * The console of an environment: its picker, its pages, then its applications. « Console » over
 * them, the environment chosen under it: the project's pages above are those of every environment.
 */
function EnvironmentGroup({
  project,
  environment,
  rail,
}: {
  project: Project;
  environment: Environment;
  rail: boolean;
}) {
  const { t } = useTranslation(["shell", "common", "projects"]);
  const place = placeOf(project, environment);
  const health = useEnvironmentHealth(place);
  // An application whose folder is gone was removed, or is on its way out: the settings still
  // list it, to be deleted, but there is nothing left to open (#460). One to come is shown.
  const shown = project.applications.filter(
    (application) => application.upcoming || application.missingSince === null,
  );
  return (
    <>
      {rail ? (
        <Separator className="my-1" />
      ) : (
        <p className="mt-3 px-2 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase">
          {t("place.console")}
        </p>
      )}
      <EnvironmentPicker project={project} environment={environment} rail={rail} />
      <PlaceLink
        link={overviewLink(place)}
        exact
        icon={<LayoutDashboard aria-hidden />}
        label={t("common:nav.dashboard")}
        rail={rail}
      />
      <PlaceLink
        link={monitoringLink(place)}
        icon={<Activity aria-hidden />}
        label={t("common:nav.monitoring")}
        rail={rail}
      />
      <PlaceLink
        link={fluxLink(place)}
        icon={<Waypoints aria-hidden />}
        label={t("common:nav.flow")}
        rail={rail}
      />
      <PlaceLink
        link={workflowsLink(place)}
        icon={<Workflow aria-hidden />}
        label={t("common:nav.workflows")}
        rail={rail}
      />
      <PlaceLink
        link={runsLink(place)}
        icon={<List aria-hidden />}
        label={t("common:nav.runs")}
        rail={rail}
      />
      <PlaceLink
        link={eventsLink(place)}
        icon={<Zap aria-hidden />}
        label={t("common:nav.events")}
        rail={rail}
      />
      <PlaceLink
        link={databaseLink(place)}
        icon={<Database aria-hidden />}
        label={t("common:nav.database")}
        rail={rail}
      />
      <PlaceLink
        link={environmentSettingsLink(place)}
        icon={<SlidersHorizontal aria-hidden />}
        label={t("common:nav.settings")}
        name={t("projects:matrix.settingsOf", { name: environment.name })}
        rail={rail}
      />
      {shown.length > 0 && (
        <>
          {!rail && (
            <p className="mt-3 px-2 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase">
              {t("common:nav.applications")}
            </p>
          )}
          {/* Those on their own, then each group under its name. */}
          {byGroup(shown).map(({ group, applications }) => (
            <div key={group ?? ""} className="flex flex-col gap-0.5">
              {group !== null &&
                (rail ? (
                  <Separator className="my-1" />
                ) : (
                  <p className="mt-2 truncate px-2 text-xs text-muted-foreground" title={group}>
                    {group}
                  </p>
                ))}
              <ul
                aria-label={
                  group === null
                    ? t("place.applicationsIn", { environment: environment.name })
                    : t("place.groupIn", { group, environment: environment.name })
                }
                className="flex flex-col gap-0.5"
              >
                {applications.map((application) => (
                  <ApplicationRow
                    key={application.id}
                    application={application}
                    place={place}
                    environment={environment}
                    health={health.data}
                    failed={health.isError}
                    rail={rail}
                  />
                ))}
              </ul>
            </div>
          ))}
        </>
      )}
    </>
  );
}

/** What a state of an application looks like: the tone of its icon, the disc over it, its words. */
export type ApplicationLook = {
  tone: string;
  disc: "key" | "cross" | "bang" | "question" | "dots" | null;
  words: string;
  short: string;
};

/** The look of an application in an environment, from its health. */
export function lookOf(
  deployed: boolean,
  health: EnvironmentHealth["applications"][number] | undefined,
  failed: boolean,
): ApplicationLook {
  if (!deployed) {
    return {
      tone: "text-muted-foreground",
      disc: null,
      words: i18n.t("shell:application.notDeployed"),
      short: i18n.t("shell:application.notDeployed"),
    };
  }
  // A check that failed keeps the data of the one before, which is no longer known to hold.
  if (failed) {
    return {
      tone: "text-status-waiting",
      disc: "question",
      words: i18n.t("shell:application.notChecked"),
      short: i18n.t("shell:application.notChecked"),
    };
  }
  if (!health) {
    return {
      tone: "text-muted-foreground",
      disc: "dots",
      words: i18n.t("shell:application.checkingNow"),
      short: i18n.t("shell:application.checking"),
    };
  }
  if (health.state === "up") {
    return {
      tone: "text-status-completed",
      disc: null,
      words: i18n.t("shell:application.up"),
      short: i18n.t("shell:application.up"),
    };
  }
  const words = PROBLEM[health.state];
  const short = PROBLEM_SHORT[health.state];
  if (health.state === "refused") {
    return { tone: "text-status-waiting", disc: "key", words, short };
  }
  if (health.state === "unreachable" || health.state === "blocked") {
    return { tone: "text-status-failed", disc: "cross", words, short };
  }
  return { tone: "text-status-failed", disc: "bang", words, short };
}

/** The glyph over the icon of an application in a state: drawn, of 10 px, on a disc. */
export function StateDisc({
  disc,
  className,
}: {
  disc: ApplicationLook["disc"];
  className?: string;
}) {
  if (disc === null) {
    return null;
  }
  const fill =
    disc === "key" || disc === "question"
      ? "fill-status-waiting"
      : disc === "dots"
        ? "fill-muted-foreground"
        : "fill-status-failed";
  return (
    <svg
      aria-hidden
      viewBox="0 0 10 10"
      className={cn("absolute -right-1 -bottom-1 size-2.5 rounded-full", className)}
    >
      <circle cx="5" cy="5" r="5" className={fill} />
      <g className="fill-none stroke-[#0d1014]" strokeWidth={1.8} strokeLinecap="round">
        {disc === "key" && (
          <>
            <circle cx="3.4" cy="5" r="1.6" strokeWidth={1.5} />
            <path d="M5 5 H8.4 M7.2 5 V6.8" strokeWidth={1.5} />
          </>
        )}
        {disc === "cross" && <path d="M3.4 3.4 L6.6 6.6 M6.6 3.4 L3.4 6.6" />}
        {disc === "bang" && (
          <>
            <path d="M5 2.6 V5.6" />
            <circle cx="5" cy="7.6" r="0.75" className="fill-[#0d1014] stroke-none" />
          </>
        )}
        {disc === "question" && (
          <>
            <path d="M3.7 3.9 A1.4 1.4 0 1 1 5.75 5.1 C5.25 5.4 5 5.7 5 6.2" />
            <circle cx="5" cy="7.9" r="0.7" className="fill-[#0d1014] stroke-none" />
          </>
        )}
        {disc === "dots" &&
          [2.8, 5, 7.2].map((cx) => (
            <circle key={cx} cx={cx} cy="5" r="0.8" className="fill-[#0d1014] stroke-none" />
          ))}
      </g>
    </svg>
  );
}

/** An application in the environment: its type, in the colour of its state, and its failures. */
function ApplicationRow({
  application,
  place,
  environment,
  health,
  failed,
  rail,
}: {
  application: Project["applications"][number];
  place: EnvironmentPlace;
  environment: Environment;
  health: EnvironmentHealth | undefined;
  failed: boolean;
  rail: boolean;
}) {
  const { t } = useTranslation(["shell", "common"]);
  const deployed = environment.deployments.some(
    (deployment) => deployment.applicationId === application.id,
  );
  const mine = health?.applications.find((item) => item.applicationId === application.id);
  const look = lookOf(deployed, mine, failed);
  const failures = failed ? 0 : (mine?.figures?.recent?.failed ?? 0);
  const now = useNow();
  const last = mine?.figures?.lastFailedAt;
  // An incident is under way for an hour after the last failure: then its badge is filled.
  const lately = last !== null && last !== undefined && now - Date.parse(last) < 60 * 60 * 1000;
  const Icon = application.type === "web" ? AppWindow : Server;
  // Made in the settings, its folder not yet on a branch read.
  const said = application.upcoming
    ? t("application.upcomingHint")
    : failures > 0
      ? t("application.failures", {
          state: look.short,
          environment: environment.name,
          count: failures,
        })
      : t("application.stateIn", { state: look.short, environment: environment.name });
  return (
    <li>
      <Link
        {...applicationLink(place, application.slug)}
        title={`${application.name} · ${said}`}
        className={cn(
          ROW,
          CURRENT,
          "group/app text-sm text-foreground",
          rail ? RAIL_ITEM : "px-2 py-1",
          !deployed && "opacity-70",
        )}
      >
        <span
          aria-hidden
          className={cn(
            "relative flex size-4 shrink-0 items-center justify-center",
            !deployed &&
              "rounded-sm outline-1 outline-offset-1 outline-muted-foreground outline-dashed",
          )}
        >
          <Icon className={cn("size-4", look.tone)} />
          <StateDisc disc={look.disc} className="ring-2 ring-sidebar" />
        </span>
        <span className={cn("flex min-w-0 flex-1 flex-col", rail && "sr-only")}>
          <span title={application.name} className="truncate">
            {application.name}
          </span>
          {/* A touch screen has no tooltip: why it does not answer, under its name. */}
          {look.disc !== null && (
            <span
              aria-hidden
              className="hidden text-xs whitespace-nowrap text-muted-foreground group-aria-[current=page]/app:text-sidebar-accent-foreground pointer-coarse:block"
            >
              {look.short}
            </span>
          )}
        </span>
        <span className="sr-only">{said}</span>
        {!rail && application.upcoming && (
          <span aria-hidden className="shrink-0 text-xs text-muted-foreground">
            {t("common:upcoming")}
          </span>
        )}
        {!rail && failures > 0 && (
          <span
            aria-hidden
            className={cn(
              "shrink-0 rounded px-1.5 font-mono text-xs text-status-failed",
              // On the row of the page, the tint of the row under it: the tint of the page.
              lately && "bg-status-failed/10 group-aria-[current=page]/app:bg-background",
            )}
          >
            {failures}
          </span>
        )}
      </Link>
    </li>
  );
}

/** The icon an environment chose. */
function EnvironmentIcon({ environment }: { environment: Environment }) {
  const Icon = environment.icon ? PLACE_ICON[environment.icon] : Layers;
  return <Icon aria-hidden />;
}
