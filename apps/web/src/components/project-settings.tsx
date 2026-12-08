import { MAX_PROJECT_TAGS, PROJECT_DESCRIPTION_MAX, renameProjectSchema } from "@repo/schemas";
import { useNavigate } from "@tanstack/react-router";
import { useId, useRef, useState } from "react";

import { deleteProject, renameProject, useListProjects } from "#src/api/generated/api";
import type { Project } from "#src/api/generated/api.schemas";
import { AppearanceFields } from "#src/components/appearance-fields";
import { ApplicationsSection } from "#src/components/applications-section";
import { ConfirmDeletion } from "#src/components/confirm-deletion";
import { EditorDefaults } from "#src/components/editor-defaults";
import { FormError } from "#src/components/form";
import {
  refusalOf,
  useWriteProject,
  type WriteProject as Write,
} from "#src/components/project-writes";
import { RepositorySection } from "#src/components/repository-settings";
import { Button } from "#src/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { type PageTab, PageTabs } from "#src/components/ui/page-tabs";
import { useApplicationsRead } from "#src/lib/applications-read";
import { fieldErrors } from "#src/lib/field-errors";
import { homeLink } from "#src/lib/links";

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
  const read = useApplicationsRead(project.id);
  const keys = project.environments.flatMap((environment) =>
    environment.deployments.filter((deployment) => deployment.keySetAt !== null),
  );
  const general = (
    <>
      <NameSection project={project} write={write} />

      <ApplicationsSection
        project={project}
        read={read.data}
        isError={read.isError}
        write={write}
      />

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

/** What a field of a group says: a name, or none when it is left empty. */
const groupOf = (value: string) => (value.trim() === "" ? null : value);
