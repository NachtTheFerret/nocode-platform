import { Link, type LinkProps, useParams, useRouter } from "@tanstack/react-router";
import {
  CircleX,
  CloudCheck,
  FolderGit2,
  Laptop,
  Server,
  TriangleAlert,
  Unplug,
} from "lucide-react";
import type { ReactNode } from "react";

import { useGetRepository, useListProjects } from "#src/api/generated/api";
import type { Project, Repository } from "#src/api/generated/api.schemas";
import { useLocalKey } from "#src/components/local-link";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import { overviewLink, placeOf, projectSettingsLink } from "#src/lib/links";
import { usePhone } from "#src/lib/media";
import { ago, useNow } from "#src/lib/time";
import { cn } from "#src/lib/utils";

/** The tone of a badge: its state at a glance. */
export type Tone = "ok" | "warning" | "danger" | "neutral";

interface Badge {
  key: string;
  tone: Tone;
  icon: ReactNode;
  /** A word or two, shown unless all is well. */
  word?: string;
  /** What hovering it says, whole. */
  message: string;
  link: LinkProps;
}

const TONE: Record<Tone, string> = {
  ok: "border-border bg-card text-status-completed hover:bg-muted",
  warning:
    "border-status-waiting/50 bg-status-waiting/10 text-status-waiting hover:bg-status-waiting/20",
  danger:
    "border-status-failed/50 bg-status-failed/10 text-status-failed hover:bg-status-failed/20",
  neutral: "border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground",
};

/**
 * The look of a badge of the header: its tone, and, with a word, as wide as it; an icon alone is
 * square. On a touch screen, its box is 32 px.
 */
export const badgeClassName = (tone: Tone, worded: boolean) =>
  cn(
    "hit-area inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md border text-xs font-medium whitespace-nowrap transition-colors pointer-coarse:h-8 [&_svg]:size-3.5 [&_svg]:shrink-0",
    TONE[tone],
    worded ? "px-2" : "w-6 justify-center pointer-coarse:w-8",
  );

/** The badges of the execution server and of the repository, from what the API says of them. */
export function repositoryBadges(
  project: Pick<Project, "slug">,
  repository: Repository,
  now: number,
): Badge[] {
  // Where each is set: the repository of the project, and the execution server behind it.
  const settings = projectSettingsLink(project.slug, "repository");
  if (repository.createdAt === null) {
    // No repository: the execution server holds nothing of the project yet, and is not asked.
    return [
      {
        key: "repository",
        tone: "warning",
        icon: <FolderGit2 aria-hidden />,
        word: "Pas de dépôt",
        message: "Ce projet n'a pas encore de dépôt : créez-le pour écrire son code.",
        link: settings,
      },
    ];
  }
  // The API cannot tell a server that starts from one that is stopped: both do not answer.
  const server: Badge =
    repository.workspace === null
      ? {
          key: "server",
          tone: "danger",
          icon: <CircleX aria-hidden />,
          word: "Serveur injoignable",
          message:
            "Le serveur d'exécution ne répond pas : les fichiers, Dev et les vérifications attendent qu'il revienne.",
          link: settings,
        }
      : {
          key: "server",
          tone: "ok",
          icon: <Server aria-hidden />,
          message: "Serveur d'exécution : prêt",
          link: settings,
        };
  const remote = repository.remote;
  const depot: Badge =
    remote === null
      ? {
          key: "repository",
          tone: "warning",
          icon: <TriangleAlert aria-hidden />,
          word: "Sans dépôt distant",
          message:
            "Le code n'existe que sur le serveur d'exécution : reliez un dépôt distant pour le garder ailleurs.",
          link: settings,
        }
      : {
          key: "repository",
          tone: "ok",
          icon: <CloudCheck aria-hidden />,
          message:
            repository.fetchedAt === null
              ? `Dépôt distant : ${remote.url}`
              : `Dépôt distant : ${remote.url}, relu ${ago(repository.fetchedAt, now)}`,
          link: settings,
        };
  return [server, depot];
}

/** Local as this browser reads it (ADR 0020), in the editor: its badge, and whether to test. */
export type LocalState =
  | { kind: "none" }
  | { kind: "unlinked"; link: LinkProps }
  | { kind: "checking" }
  | { kind: "unverified"; link: LinkProps }
  | { kind: "up"; link: LinkProps }
  | { kind: "off"; link: LinkProps; url: string | undefined };

/**
 * Whether Local answers on this machine: the environment this browser reads, with its key, as the
 * test mode reads it. Read only where it is `wanted` (the editor): elsewhere, nothing is asked.
 */
export function useLocalState(project: Project | undefined, wanted: boolean): LocalState {
  const local = wanted ? project?.environments.find((item) => item.readByBrowser) : undefined;
  const key = useLocalKey(project?.id ?? "", local?.id ?? "");
  const place = project && local ? placeOf(project, local) : undefined;
  const health = useEnvironmentHealth(key === null ? undefined : place);
  if (!place || !local) {
    return { kind: "none" };
  }
  const link = overviewLink(place);
  if (key === null) {
    return { kind: "unlinked", link };
  }
  // Data first: a failed read again keeps what was read (AGENTS.md).
  if (health.data) {
    return health.data.applications.some((application) => application.state === "up")
      ? { kind: "up", link }
      : { kind: "off", link, url: local.deployments[0]?.url };
  }
  return health.isError ? { kind: "unverified", link } : { kind: "checking" };
}

function localBadges(state: LocalState): Badge[] {
  switch (state.kind) {
    case "none":
    case "checking":
      return [];
    case "unlinked":
      return [
        {
          key: "local",
          tone: "neutral",
          icon: <Unplug aria-hidden />,
          word: "Local non relié",
          message: "Ce navigateur n'a pas la clé de Local : reliez-le depuis son tableau de bord.",
          link: state.link,
        },
      ];
    case "unverified":
      return [
        {
          key: "local",
          tone: "warning",
          icon: <Laptop aria-hidden />,
          word: "Local non vérifié",
          message: "Local n'a pas pu être vérifié : ce navigateur ne l'a pas lu.",
          link: state.link,
        },
      ];
    case "up":
      return [
        {
          key: "local",
          tone: "ok",
          icon: <Laptop aria-hidden />,
          message: "Local : connecté",
          link: state.link,
        },
      ];
    case "off":
      return [
        {
          key: "local",
          tone: "neutral",
          icon: <Unplug aria-hidden />,
          word: "Local éteint",
          message: `Local ne répond pas${state.url ? ` sur ${state.url}` : ""} : lancez pnpm dev.`,
          link: state.link,
        },
      ];
  }
}

/**
 * « État du projet », in the header of every page of a project (G2): its execution server and its
 * repository, and Local in the editor. An icon alone when all is well, an icon and a word
 * otherwise; the whole message on hover, and in the name of each badge, a link to where it is
 * set. A phone shows only what is not well, an icon each.
 */
export function ProjectStatus({ project, local }: { project: Project; local: boolean }) {
  const repository = useGetRepository(project.id);
  const localState = useLocalState(project, local);
  const now = useNow();
  const phone = usePhone();
  const badges = [
    ...(repository.data ? repositoryBadges(project, repository.data, now) : []),
    ...localBadges(localState),
  ];
  const shown = phone ? badges.filter((badge) => badge.tone !== "ok") : badges;
  if (shown.length === 0) {
    return null;
  }
  return (
    // On a touch screen, the targets of 44 px of two badges of 32 px do not overlap.
    <div
      role="group"
      aria-label="État du projet"
      className="flex shrink-0 items-center gap-1.5 pointer-coarse:gap-3"
    >
      {shown.map((badge) => {
        const worded = badge.word !== undefined && !phone;
        return (
          <Link
            key={badge.key}
            {...badge.link}
            title={badge.message}
            // Its name starts with the word it shows (WCAG 2.5.3), then says the whole message.
            aria-label={badge.word ? `${badge.word} : ${badge.message}` : badge.message}
            className={badgeClassName(badge.tone, worded)}
          >
            {badge.icon}
            {worded && <span>{badge.word}</span>}
          </Link>
        );
      })}
    </div>
  );
}

/**
 * The state of the project of the page, by the identifier of its address: nothing on a page of no
 * project, or before the projects are read; nothing either for a header drawn alone, outside the
 * app (a test of its look), which has no page.
 */
export function PageProjectStatus({ local }: { local: boolean }) {
  return useRouter({ warn: false }) ? <AddressProjectStatus local={local} /> : null;
}

function AddressProjectStatus({ local }: { local: boolean }) {
  const { project: ref } = useParams({ strict: false }) as { project?: string };
  const projects = useListProjects();
  const project = projects.data?.projects.find(
    (candidate) => candidate.slug === ref || candidate.id === ref,
  );
  return ref && project ? <ProjectStatus project={project} local={local} /> : null;
}
