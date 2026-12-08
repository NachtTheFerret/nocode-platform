import {
  MAX_APPLICATIONS,
  MAX_PROJECT_TAGS,
  PROJECT_DESCRIPTION_MAX,
  renameApplicationSchema,
  renameProjectSchema,
} from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { AppWindow, FolderX, Server } from "lucide-react";
import { type RefObject, useId, useRef, useState } from "react";

import {
  deleteApplication,
  deleteProject,
  getListProjectsQueryKey,
  renameApplication,
  renameProject,
  useListProjects,
} from "#src/api/generated/api";
import type {
  Application,
  ApplicationsRead,
  Project,
  Projects,
} from "#src/api/generated/api.schemas";
import { AppearanceFields } from "#src/components/appearance-fields";
import { ConfirmDeletion } from "#src/components/confirm-deletion";
import { EditorDefaults } from "#src/components/editor-defaults";
import { errorMessage, FormError } from "#src/components/form";
import { RepositorySection } from "#src/components/repository-settings";
import { Button } from "#src/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { type PageTab, PageTabs } from "#src/components/ui/page-tabs";
import { useApplicationsRead } from "#src/lib/applications-read";
import { fieldErrors } from "#src/lib/field-errors";
import { countOf } from "#src/lib/format";
import { homeLink } from "#src/lib/links";

/** The project in the list of the projects, changed: its pages read it from there. */
function useWriteProject() {
  const queryClient = useQueryClient();
  return (projectId: string, change: (project: Project) => Project | undefined) => {
    queryClient.setQueryData<Projects>(
      getListProjectsQueryKey(),
      (list) =>
        list && {
          projects: list.projects.flatMap((project) => {
            if (project.id !== projectId) {
              return [project];
            }
            const changed = change(project);
            return changed ? [changed] : [];
          }),
        },
    );
    void queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
  };
}

/** Why the server refused, in the words of the page. */
function refusalOf(error: Error & { status?: number }) {
  const message = errorMessage(error);
  if (error.status === 409) {
    if (/application named/.test(message)) {
      return "Ce projet a déjà une application de ce nom.";
    }
    if (/has its folder/.test(message)) {
      return "Son dossier est revenu dans le dépôt : elle n'est plus à supprimer.";
    }
  }
  return message;
}

/** The names of the environments that deploy an application, in their order. */
function deployedIn(project: Project, applicationId: string) {
  return project.environments.filter((environment) =>
    environment.deployments.some((deployment) => deployment.applicationId === applicationId),
  );
}

/**
 * The settings of a project: its name (its identifier is fixed, it is in the addresses), its
 * applications (the folders apps/* of its repository, renamed, filed, deleted once their folder is
 * gone), its repository, and its deletion.
 */
/** The tabs of the settings of a project, in their order (V2-reglages). */
export const PROJECT_SETTINGS_TABS = ["general", "editor", "repository"] as const;
export type ProjectSettingsTab = (typeof PROJECT_SETTINGS_TABS)[number];

/**
 * The settings of a project, in tabs: « Général » (the project, its applications, its deletion),
 * « Éditeur » and « Dépôt ». The tabs of the mockup with nothing behind them yet (Variables, IA,
 * Journal) are left out.
 */
export function ProjectSettings({
  project,
  tab,
  onTab,
}: {
  project: Project;
  tab: ProjectSettingsTab;
  onTab: (tab: ProjectSettingsTab) => void;
}) {
  const id = useId();
  const write = useWriteProject();
  const navigate = useNavigate();
  const applicationsHeading = useRef<HTMLHeadingElement>(null);
  const read = useApplicationsRead(project.id);
  const keys = project.environments.flatMap((environment) =>
    environment.deployments.filter((deployment) => deployment.keySetAt !== null),
  );
  const general = (
    <>
      <NameSection project={project} write={write} />

      <section
        id="applications"
        aria-labelledby={`${id}-apps`}
        className="flex scroll-mt-[calc(var(--header-h)+1rem)] flex-col gap-3"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <h2
            ref={applicationsHeading}
            id={`${id}-apps`}
            tabIndex={-1}
            className="text-base font-semibold outline-none"
          >
            Applications
          </h2>
          <p className="text-sm text-muted-foreground">
            {countOf(project.applications.length, "application")} sur {MAX_APPLICATIONS} au plus
          </p>
        </div>
        <ApplicationsSource
          read={read.data}
          isError={read.isError}
          count={project.applications.length}
        />
        {project.applications.map((application) => (
          <ApplicationRow
            key={application.id}
            project={project}
            application={application}
            read={read.data}
            write={write}
            focusAfter={applicationsHeading}
          />
        ))}
        <UnrecognisedFolders project={project} read={read.data} />
      </section>

      <section
        aria-labelledby={`${id}-danger`}
        className="flex flex-col gap-3 rounded-xl border border-destructive/40 p-4"
      >
        <h2 id={`${id}-danger`} className="text-base font-semibold">
          Zone de danger
        </h2>
        <p className="text-sm">
          Supprimer le projet {project.name} : l'outil oublie ses environnements, leurs adresses et
          leurs clés, et ses applications. Rien n'est supprimé dans les applications qui tournent.
        </p>
        <div>
          <ConfirmDeletion
            what="le projet"
            noun="Nom du projet"
            name={project.name}
            label="Supprimer le projet…"
            forgets={[
              ...(project.environments.length > 0
                ? [
                    project.environments.length === 1
                      ? `son environnement (${project.environments[0]!.name})`
                      : `ses ${project.environments.length} environnements (${project.environments.map((environment) => environment.name).join(", ")})`,
                  ]
                : []),
              ...(keys.length > 0
                ? [
                    keys.length === 1
                      ? "la clé d'administration enregistrée"
                      : `les ${keys.length} clés d'administration enregistrées`,
                  ]
                : []),
              ...(project.applications.length > 0
                ? [
                    project.applications.length === 1
                      ? `son application déclarée (${project.applications[0]!.name})`
                      : `ses ${project.applications.length} applications déclarées (${project.applications.map((application) => application.name).join(", ")})`,
                  ]
                : []),
              "ce que l'outil a lu de chaque application (workflows, événements)",
            ]}
            keeps="Rien n'est supprimé dans les applications qui tournent : leur code, leurs bases et leurs runs restent où ils sont."
            again={
              keys.length > 0 ? "Pour le recréer, il faudra saisir les clés à nouveau." : undefined
            }
            onDelete={async () => {
              // Already gone (another tab): deleted all the same.
              await deleteProject(project.id).catch((error: unknown) => {
                if ((error as { status?: number }).status !== 404) {
                  throw error;
                }
              });
              write(project.id, () => undefined);
              await navigate(homeLink());
            }}
          />
        </div>
      </section>
    </>
  );
  const tabs: PageTab<ProjectSettingsTab>[] = [
    { value: "general", label: "Général", content: general },
    { value: "editor", label: "Éditeur", content: <EditorDefaults /> },
    { value: "repository", label: "Dépôt", content: <RepositorySection project={project} /> },
  ];
  return (
    <PageTabs label="Parties des réglages du projet" value={tab} onChange={onTab} tabs={tabs} />
  );
}

type Write = ReturnType<typeof useWriteProject>;

/** The tags as their field holds them, separated by commas: each trimmed, none empty. */
const tagsOf = (value: string) =>
  value
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag !== "");

/** The groups the projects are filed in on the home page, by name. */
function projectGroupsOf(projects: Project[]) {
  return [...new Set(projects.flatMap((project) => project.group ?? []))].toSorted((a, b) =>
    a.localeCompare(b),
  );
}

/**
 * The general settings of a project: its name, its icon and its colour; what its card on the home
 * page says of it, a description, tags, and the group it is filed in.
 */
function NameSection({ project, write }: { project: Project; write: Write }) {
  const id = useId();
  const projects = useListProjects();
  const [name, setName] = useState(project.name);
  const [look, setLook] = useState({ icon: project.icon, color: project.color });
  const [description, setDescription] = useState(project.description);
  const [tags, setTags] = useState(project.tags.join(", "));
  const [group, setGroup] = useState(project.group ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const changed =
    name !== project.name ||
    look.icon !== project.icon ||
    look.color !== project.color ||
    description.trim() !== project.description ||
    tagsOf(tags).join("\u0000") !== project.tags.join("\u0000") ||
    (groupOf(group)?.trim() ?? null) !== project.group;
  const typed = (set: (value: string) => void) => (value: string) => {
    set(value);
    setSaved(false);
  };
  return (
    <form
      noValidate
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-4 rounded-xl border bg-card p-4"
      onSubmit={async (event) => {
        event.preventDefault();
        setFailure(undefined);
        setSaved(false);
        const parsed = renameProjectSchema.safeParse({
          name,
          ...look,
          description,
          tags: tagsOf(tags),
          group: groupOf(group),
        });
        if (!parsed.success) {
          const refused = fieldErrors(parsed.error.issues, ([first]) => String(first));
          setErrors(refused);
          if (refused.name !== undefined) {
            field.current?.focus();
          }
          return;
        }
        setErrors({});
        setSending(true);
        try {
          const renamed = await renameProject(project.id, parsed.data);
          write(project.id, (current) => ({
            ...current,
            name: renamed.name,
            icon: renamed.icon,
            color: renamed.color,
            description: renamed.description,
            tags: renamed.tags,
            group: renamed.group,
          }));
          // What was saved, as it was saved: trimmed.
          setDescription(renamed.description);
          setTags(renamed.tags.join(", "));
          setGroup(renamed.group ?? "");
          setSaved(true);
        } catch (failed) {
          setFailure(refusalOf(failed as Error & { status?: number }));
        } finally {
          setSending(false);
        }
      }}
    >
      <h2 id={`${id}-title`} className="text-base font-semibold">
        Projet
      </h2>
      <div className="grid gap-4 @lg/page:grid-cols-2">
        <Field data-invalid={errors.name !== undefined}>
          <FieldLabel htmlFor={`${id}-name`}>Nom</FieldLabel>
          <Input
            ref={field}
            id={`${id}-name`}
            value={name}
            autoComplete="off"
            aria-invalid={errors.name !== undefined}
            onChange={(event) => typed(setName)(event.target.value)}
          />
          {errors.name !== undefined && <FieldError errors={[{ message: errors.name }]} />}
        </Field>
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">Identifiant</span>
          <code className="py-1 font-mono text-sm">{project.slug}</code>
          <p className="text-sm text-muted-foreground">
            L'identifiant ne change plus : il est dans les adresses.
          </p>
        </div>
      </div>
      <AppearanceFields
        what="du projet"
        icon={look.icon}
        color={look.color}
        onChange={(value) => {
          setLook(value);
          setSaved(false);
        }}
      />
      <Field data-invalid={errors.description !== undefined}>
        <FieldLabel htmlFor={`${id}-description`}>Description</FieldLabel>
        <textarea
          id={`${id}-description`}
          value={description}
          rows={2}
          maxLength={PROJECT_DESCRIPTION_MAX}
          placeholder="À quoi sert ce projet, en une phrase."
          aria-invalid={errors.description !== undefined}
          aria-describedby={`${id}-description-help`}
          onChange={(event) => typed(setDescription)(event.target.value)}
          className="w-full resize-y rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-base outline-none placeholder:text-muted-foreground hover:border-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive md:text-sm dark:bg-input/14"
        />
        <FieldDescription id={`${id}-description-help`}>
          Sur la carte du projet, à l'accueil : deux lignes s'en lisent.
        </FieldDescription>
        {errors.description !== undefined && (
          <FieldError errors={[{ message: errors.description }]} />
        )}
      </Field>
      <div className="grid gap-4 @lg/page:grid-cols-2">
        <Field data-invalid={errors.tags !== undefined}>
          <FieldLabel htmlFor={`${id}-tags`}>Tags</FieldLabel>
          <Input
            id={`${id}-tags`}
            value={tags}
            autoComplete="off"
            placeholder="client, e-commerce"
            aria-invalid={errors.tags !== undefined}
            aria-describedby={`${id}-tags-help`}
            onChange={(event) => typed(setTags)(event.target.value)}
          />
          <FieldDescription id={`${id}-tags-help`}>
            Séparés par des virgules, {MAX_PROJECT_TAGS} au plus : l'accueil filtre les projets par
            tag.
          </FieldDescription>
          {errors.tags !== undefined && <FieldError errors={[{ message: errors.tags }]} />}
        </Field>
        <Field data-invalid={errors.group !== undefined}>
          <FieldLabel htmlFor={`${id}-group`}>Groupe</FieldLabel>
          <Input
            id={`${id}-group`}
            value={group}
            list={`${id}-groups`}
            autoComplete="off"
            placeholder="Aucun"
            aria-invalid={errors.group !== undefined}
            aria-describedby={`${id}-group-help`}
            onChange={(event) => typed(setGroup)(event.target.value)}
          />
          <datalist id={`${id}-groups`}>
            {projectGroupsOf(projects.data?.projects ?? []).map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <FieldDescription id={`${id}-group-help`}>
            L'accueil range les projets par groupe : un groupe existant, ou un nouveau.
          </FieldDescription>
          {errors.group !== undefined && <FieldError errors={[{ message: errors.group }]} />}
        </Field>
      </div>
      <FormError message={failure} />
      <div className="flex flex-wrap items-center justify-end gap-3">
        <p role="status" className="text-sm text-muted-foreground">
          {saved ? "Enregistré." : ""}
        </p>
        <Button type="submit" variant="outline" disabled={sending || !changed}>
          Enregistrer
        </Button>
      </div>
    </form>
  );
}

/** The groups the applications of the project are filed in, by name. */
function groupsOf(project: Project) {
  return [
    ...new Set(project.applications.flatMap((application) => application.group ?? [])),
  ].toSorted((a, b) => a.localeCompare(b));
}

/** What a field of a group says: a name, or none when it is left empty. */
const groupOf = (value: string) => (value.trim() === "" ? null : value);

/** The groups already there, proposed as the field is typed in. */
function GroupList({ id, project }: { id: string; project: Project }) {
  return (
    <datalist id={id}>
      {groupsOf(project).map((group) => (
        <option key={group} value={group} />
      ))}
    </datalist>
  );
}

function ApplicationRow({
  project,
  application,
  read,
  write,
  focusAfter,
}: {
  project: Project;
  application: Application;
  /** The last read of the folders apps/*, once there is one. */
  read: ApplicationsRead | undefined;
  write: Write;
  focusAfter: RefObject<HTMLElement | null>;
}) {
  const id = useId();
  const [name, setName] = useState(application.name);
  const [group, setGroup] = useState(application.group ?? "");
  const [error, setError] = useState<string>();
  const [groupError, setGroupError] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [sending, setSending] = useState(false);
  const Icon = application.type === "web" ? AppWindow : Server;
  // Its folder gone, or no longer an application: why, as the last read says it.
  const missing = application.missingSince !== null;
  const reason = read?.unrecognised.find((folder) => folder.folder === application.slug)?.reason;
  // An application whose folder is there would come back at the next read: only one without a
  // folder is deleted, or any while the project has no repository to read.
  const deletable = missing || read?.problem === "no_repository";
  const environments = deployedIn(project, application.id);
  const keys = environments.filter((environment) =>
    environment.deployments.some(
      (deployment) => deployment.applicationId === application.id && deployment.keySetAt !== null,
    ),
  );
  return (
    <form
      noValidate
      aria-label={application.name}
      className="flex flex-col gap-3 rounded-lg border bg-card p-4"
      onSubmit={async (event) => {
        event.preventDefault();
        setFailure(undefined);
        setSaved(false);
        const parsed = renameApplicationSchema.safeParse({ name, group: groupOf(group) });
        if (!parsed.success) {
          const issues = parsed.error.issues;
          setError(issues.find((issue) => issue.path[0] === "name")?.message);
          setGroupError(issues.find((issue) => issue.path[0] === "group")?.message);
          return;
        }
        setError(undefined);
        setGroupError(undefined);
        setSending(true);
        try {
          const renamed = await renameApplication(project.id, application.id, parsed.data);
          write(project.id, (current) => ({
            ...current,
            applications: current.applications.map((candidate) =>
              candidate.id === renamed.id ? renamed : candidate,
            ),
          }));
          setSaved(true);
        } catch (failed) {
          setFailure(refusalOf(failed as Error & { status?: number }));
        } finally {
          setSending(false);
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Icon aria-hidden className="size-4 text-muted-foreground" />
        <span className="font-mono text-xs text-muted-foreground">
          apps/{application.slug} · {application.type === "web" ? "Web" : "API"}
        </span>
        <span className="text-xs text-muted-foreground">
          {environments.length === 0
            ? "déployée nulle part"
            : `déployée dans ${environments.map((environment) => environment.name).join(", ")}`}
        </span>
      </div>
      {missing && (
        <p className="flex items-start gap-2 text-sm text-status-waiting">
          <FolderX aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>
            {reason === undefined
              ? `Pas de dossier dans le dépôt : apps/${application.slug} n'est plus sur la branche ${read?.branch ?? "par défaut"}. Ses adresses restent jusqu'à ce que vous la supprimiez.`
              : `Pas reconnue : ${reason}`}
          </span>
        </p>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <Field data-invalid={error !== undefined} className="min-w-0 flex-1 basis-56">
          <FieldLabel htmlFor={`${id}-name`}>Nom</FieldLabel>
          <Input
            id={`${id}-name`}
            value={name}
            autoComplete="off"
            aria-invalid={error !== undefined}
            onChange={(event) => {
              setName(event.target.value);
              setSaved(false);
            }}
          />
          {error !== undefined && <FieldError errors={[{ message: error }]} />}
        </Field>
        <Field data-invalid={groupError !== undefined} className="min-w-0 flex-1 basis-44">
          <FieldLabel htmlFor={`${id}-group`}>Groupe</FieldLabel>
          <Input
            id={`${id}-group`}
            value={group}
            list={`${id}-groups`}
            autoComplete="off"
            placeholder="Aucun"
            aria-invalid={groupError !== undefined}
            onChange={(event) => {
              setGroup(event.target.value);
              setSaved(false);
            }}
          />
          <GroupList id={`${id}-groups`} project={project} />
          {groupError !== undefined && <FieldError errors={[{ message: groupError }]} />}
        </Field>
        <Button
          type="submit"
          variant="outline"
          aria-label={`Enregistrer ${application.name}`}
          disabled={
            sending ||
            (name === application.name && (groupOf(group)?.trim() ?? null) === application.group)
          }
        >
          Enregistrer
        </Button>
        {deletable && (
          <ConfirmDeletion
            what="l'application"
            noun="Nom de l'application"
            name={application.name}
            label="Supprimer…"
            triggerLabel={`Supprimer l'application ${application.name}…`}
            triggerVariant="ghost"
            focusAfter={focusAfter}
            forgets={[
              ...(environments.length > 0
                ? [
                    environments.length === 1
                      ? `son adresse dans ${environments[0]!.name}`
                      : `ses adresses dans ${environments.length} environnements (${environments.map((environment) => environment.name).join(", ")})`,
                  ]
                : []),
              ...(keys.length > 0
                ? [
                    keys.length === 1
                      ? "sa clé d'administration enregistrée"
                      : `ses ${keys.length} clés d'administration enregistrées`,
                  ]
                : []),
              "ce que l'outil a lu d'elle (workflows, événements)",
            ]}
            keeps="Rien n'est supprimé dans l'application qui tourne : son code, sa base et ses runs restent où ils sont."
            again={
              keys.length > 0
                ? "Si son dossier revient, il faudra saisir ses clés à nouveau."
                : undefined
            }
            onDelete={async () => {
              await deleteApplication(project.id, application.id).catch((failed: unknown) => {
                if ((failed as { status?: number }).status !== 404) {
                  throw failed;
                }
              });
              write(project.id, (current) => ({
                ...current,
                applications: current.applications.filter(
                  (candidate) => candidate.id !== application.id,
                ),
                environments: current.environments.map((environment) => ({
                  ...environment,
                  deployments: environment.deployments.filter(
                    (deployment) => deployment.applicationId !== application.id,
                  ),
                })),
              }));
            }}
          />
        )}
      </div>
      <FormError message={failure} />
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {saved ? "Enregistré." : ""}
      </p>
    </form>
  );
}

/**
 * Where the applications come from: the folders apps/* of the default branch, or why they were not
 * read again.
 */
function ApplicationsSource({
  read,
  isError,
  count,
}: {
  read: ApplicationsRead | undefined;
  isError: boolean;
  /** How many applications the project has. */
  count: number;
}) {
  return (
    <div className="flex flex-col gap-1 text-sm text-muted-foreground">
      <p>
        Lues dans les dossiers apps/* de la branche {read?.branch ?? "par défaut"} du dépôt. Leur
        nom et leur groupe se règlent ici ; l'adresse et la clé de chaque environnement, dans le
        formulaire de l'environnement.
      </p>
      {read?.problem === null && count === 0 && read.unrecognised.length === 0 && (
        <p>
          Le dépôt n'a encore aucun dossier dans apps/ : chaque application du projet y sera un
          dossier.
        </p>
      )}
      {read?.problem === "no_repository" && (
        <p>
          Ce projet n'a pas encore de dépôt : ses applications viendront de ses dossiers apps/*.
        </p>
      )}
      {(read?.problem === "executor_unavailable" || isError) && (
        <p role="status">
          Le dépôt n'a pas pu être relu : voici les applications telles que lues la dernière fois.
        </p>
      )}
    </div>
  );
}

/**
 * The folders of apps/* that are not applications, and why: those no application of the project
 * has (an application whose folder is no longer one says it in its own row).
 */
function UnrecognisedFolders({
  project,
  read,
}: {
  project: Project;
  read: ApplicationsRead | undefined;
}) {
  const id = useId();
  const folders = (read?.unrecognised ?? []).filter(
    (folder) => !project.applications.some((application) => application.slug === folder.folder),
  );
  if (folders.length === 0) {
    return null;
  }
  return (
    <div className="flex flex-col gap-2">
      <h3 id={id} className="text-sm font-semibold">
        Pas reconnues
      </h3>
      <ul aria-labelledby={id} className="flex flex-col gap-2">
        {folders.map((folder) => (
          <li
            key={folder.folder}
            className="flex flex-col gap-1 rounded-lg border border-dashed p-3 text-sm"
          >
            <span className="font-mono text-xs">apps/{folder.folder}</span>
            <span className="text-muted-foreground">{folder.reason}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
