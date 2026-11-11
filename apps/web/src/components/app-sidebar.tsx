import { Link, useParams } from "@tanstack/react-router";
import {
  CircleCheck,
  CircleDashed,
  CircleX,
  Folder,
  FolderOpen,
  Keyboard,
  LayoutDashboard,
  List,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
} from "lucide-react";
import type { ReactNode } from "react";

import { useCheckEnvironment, useListProjects } from "#src/api/generated/api";
import type { Environment, Project } from "#src/api/generated/api.schemas";
import { Button } from "#src/components/ui/button";
import { keyLabel, KEYMAP } from "#src/lib/keymap";
import { setPreferences, usePreferences } from "#src/lib/preferences";
import { PROBLEM } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

/** How often each environment is asked how it is doing: the home page asks as often. */
export const STATE_INTERVAL_MS = 10_000;

/**
 * The projects and their environments, each with whether it answers and its failures of the last
 * 24 hours; the sections of the environment open. Folded, an icon rail.
 */
export function AppSidebar({
  onOpenPalette,
  onOpenShortcuts,
}: {
  onOpenPalette: () => void;
  onOpenShortcuts: () => void;
}) {
  const { sidebar } = usePreferences();
  const open = sidebar === "open";
  const projects = useListProjects();
  const params = useParams({ strict: false }) as { projectId?: string; environmentId?: string };

  return (
    <nav
      aria-label="Navigation"
      className={cn(
        "sticky top-0 flex h-dvh shrink-0 flex-col gap-1 overflow-y-auto border-r bg-sidebar p-2 text-sm text-sidebar-foreground",
        open ? "w-60" : "w-12 items-center",
      )}
    >
      <div className={cn("flex items-center gap-2 px-1 py-1", !open && "flex-col")}>
        <Link
          to="/"
          className="flex min-w-0 items-center gap-2 rounded-md font-semibold tracking-tight"
          aria-label="Accueil de l'outil"
        >
          <span
            aria-hidden
            className="grid size-6 shrink-0 place-items-center rounded-md bg-primary text-[0.7rem] font-bold text-primary-foreground"
          >
            nc
          </span>
          {open && <span className="truncate">Outil no-code</span>}
        </Link>
        <Button
          variant="ghost"
          size="icon-sm"
          className={cn(open && "ml-auto")}
          aria-label={open ? "Replier la barre latérale" : "Déplier la barre latérale"}
          title={`${open ? "Replier" : "Déplier"} (${keyLabel(KEYMAP.sidebar.keys)})`}
          onClick={() => setPreferences({ sidebar: open ? "closed" : "open" })}
        >
          {open ? <PanelLeftClose aria-hidden /> : <PanelLeftOpen aria-hidden />}
        </Button>
      </div>

      <button
        type="button"
        onClick={onOpenPalette}
        title={`Aller à… (${keyLabel(KEYMAP.palette.keys)})`}
        aria-label="Aller à un projet, un environnement ou un run"
        className={cn(
          "mb-2 flex items-center gap-2 rounded-md border bg-background/60 text-muted-foreground hover:text-foreground",
          open ? "px-2 py-1.5" : "size-8 justify-center",
        )}
      >
        <Search aria-hidden className="size-4 shrink-0" />
        {open && (
          <>
            <span>Aller à…</span>
            <kbd className="ml-auto rounded border bg-muted px-1 font-mono text-[0.68rem]">
              {keyLabel(KEYMAP.palette.keys)}
            </kbd>
          </>
        )}
      </button>

      <NavLink to="/" icon={<LayoutDashboard aria-hidden />} open={open} exact label="Projets" />

      {open && projects.data && projects.data.projects.length > 0 && (
        <div className="mt-3 flex flex-col gap-0.5">
          <span className="px-2 pb-1 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase">
            Projets
          </span>
          {projects.data.projects.map((project) => (
            <ProjectEntry
              key={project.id}
              project={project}
              current={params.projectId === project.id}
              environmentId={params.environmentId}
            />
          ))}
        </div>
      )}

      <div className={cn("mt-auto flex flex-col gap-0.5 pt-3", !open && "items-center")}>
        <NavLink to="/settings" icon={<Settings aria-hidden />} open={open} label="Réglages" />
        <button
          type="button"
          onClick={onOpenShortcuts}
          title={`Raccourcis (${keyLabel(KEYMAP.shortcuts.keys)})`}
          className={cn(
            "flex items-center gap-2 rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground [&_svg]:size-4",
            open ? "px-2 py-1.5" : "size-8 justify-center",
          )}
        >
          <Keyboard aria-hidden />
          {open ? (
            <>
              <span>Raccourcis</span>
              <kbd className="ml-auto font-mono text-[0.68rem]">?</kbd>
            </>
          ) : (
            <span className="sr-only">Raccourcis</span>
          )}
        </button>
      </div>
    </nav>
  );
}

function NavLink({
  to,
  icon,
  open,
  exact = false,
  label,
}: {
  to: "/" | "/settings";
  icon: ReactNode;
  open: boolean;
  exact?: boolean;
  label: string;
}) {
  return (
    <Link
      to={to}
      activeOptions={{ exact }}
      title={open ? undefined : label}
      className={cn(
        "flex items-center gap-2 rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-sidebar-accent-foreground [&_svg]:size-4 [&_svg]:shrink-0",
        open ? "px-2 py-1.5" : "size-8 justify-center",
      )}
    >
      {icon}
      {open ? <span>{label}</span> : <span className="sr-only">{label}</span>}
    </Link>
  );
}

function ProjectEntry({
  project,
  current,
  environmentId,
}: {
  project: Project;
  current: boolean;
  environmentId: string | undefined;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <Link
        to="/projects/$projectId"
        params={{ projectId: project.id }}
        activeOptions={{ exact: true }}
        className="flex items-center gap-2 rounded-md px-2 py-1.5 font-medium hover:bg-sidebar-accent aria-[current=page]:bg-sidebar-accent [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
      >
        {current ? <FolderOpen aria-hidden /> : <Folder aria-hidden />}
        <span className="truncate">{project.name}</span>
      </Link>
      {project.environments.map((environment) => (
        <EnvironmentEntry
          key={environment.id}
          projectId={project.id}
          environment={environment}
          current={environment.id === environmentId}
        />
      ))}
    </div>
  );
}

function EnvironmentEntry({
  projectId,
  environment,
  current,
}: {
  projectId: string;
  environment: Environment;
  current: boolean;
}) {
  const state = useCheckEnvironment(projectId, environment.id, {
    query: { refetchInterval: STATE_INTERVAL_MS },
  });
  const data = state.data;
  // A failed check keeps the data of the one before: its failures are no longer known.
  const up = !state.isError && data?.state === "up" ? data : undefined;
  const failed = up?.recent?.failed;
  const params = { projectId, environmentId: environment.id };
  const Icon =
    state.isError || (data && data.state !== "up") ? CircleX : up ? CircleCheck : CircleDashed;
  const tone =
    state.isError || (data && data.state !== "up")
      ? "text-status-failed"
      : up
        ? "text-status-completed"
        : "text-muted-foreground";
  const hours = up?.recent?.hours ?? 24;
  const why = state.isError
    ? "L'outil n'a pas pu vérifier cet environnement"
    : data && data.state !== "up"
      ? PROBLEM[data.state]
      : up
        ? "Joignable"
        : "Vérification…";
  return (
    <div className="flex flex-col gap-0.5">
      <Link
        to="/projects/$projectId/environments/$environmentId"
        params={params}
        activeOptions={{ exact: true }}
        className="ml-4 flex items-center gap-2 rounded-md px-2 py-1 hover:bg-sidebar-accent aria-[current=page]:bg-sidebar-accent"
      >
        <Icon aria-hidden className={cn("size-3.5 shrink-0", tone)} />
        <span className="truncate" title={why}>
          {environment.name}
        </span>
        <span className="sr-only">, {why}</span>
        {failed !== undefined && failed > 0 && (
          <span
            title={`${failed} échec${failed > 1 ? "s" : ""} en ${hours} h`}
            className="ml-auto rounded bg-status-failed/15 px-1.5 font-mono text-[0.68rem] text-status-failed"
          >
            {failed}
            <span className="sr-only">
              {" "}
              échec{failed > 1 ? "s" : ""} en {hours} h
            </span>
          </span>
        )}
      </Link>
      {current && (
        <Link
          to="/projects/$projectId/environments/$environmentId/runs"
          params={params}
          className="ml-8 flex items-center gap-2 rounded-md px-2 py-1 text-muted-foreground hover:bg-sidebar-accent hover:text-foreground aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-foreground [&_svg]:size-3.5"
        >
          <List aria-hidden />
          Runs
        </Link>
      )}
    </div>
  );
}
