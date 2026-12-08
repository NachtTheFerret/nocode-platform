import {
  createProjectSchema,
  createRepositorySchema,
  MAX_APPLICATIONS,
  type PlaceColor,
  type PlaceIcon,
  slugOf,
} from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Check, Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import {
  createProject,
  createRepository,
  getGetRepositoryQueryKey,
  getListProjectsQueryKey,
} from "#src/api/generated/api";
import type { Project, Projects, Repository } from "#src/api/generated/api.schemas";
import { AppearanceFields } from "#src/components/appearance-fields";
import {
  type DeploymentDraft,
  DeploymentFields,
  deploymentInput,
  emptyDeployment,
  missingKey,
  retests,
  testBody,
  useConnectionTests,
} from "#src/components/deployment-fields";
import { errorMessage, FormError } from "#src/components/form";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import {
  NEW_START,
  repositoryRefusal,
  RepositoryStartFields,
  startBody,
  startErrors,
} from "#src/components/repository-settings";
import { Button, buttonVariants } from "#src/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { Segmented } from "#src/components/ui/segmented";
import { sentenceLink, textLink } from "#src/components/ui/text-link";
import { fieldErrors } from "#src/lib/field-errors";
import { countOf } from "#src/lib/format";
import { homeLink, overviewLink, projectLink, projectSettingsLink } from "#src/lib/links";
import { useStaysOn } from "#src/lib/stays-on";
import { cn } from "#src/lib/utils";

export const Route = createFileRoute("/projects/new/")({ component: NewProjectPage });

const STEPS = ["Nom", "Applications", "Premier environnement"] as const;

interface ApplicationDraft {
  /** Stable across edits: the key of its fields, and of its errors. */
  key: number;
  name: string;
  slug: string;
  /** The viewer typed the identifier: the name no longer proposes one. */
  slugTyped: boolean;
  type: "api" | "web";
}

/**
 * What the form refused, by the path of the field: `name`, `repository.url`; an application by
 * the key of its draft, not its place: `applications.<key>.slug`, `environment.deployments.<key>.key`.
 */
type Errors = Record<string, string>;

/**
 * The field of an issue of the schema, which names an application by its place: by the key of its
 * draft here, so that its errors stay with it when one before it is removed.
 */
const fieldOf = (applications: readonly ApplicationDraft[]) => (path: readonly PropertyKey[]) => {
  // Where the place of an application is: `applications.0.…`, `environment.deployments.0.…`.
  const at =
    path[0] === "applications"
      ? 1
      : path[0] === "environment" && path[1] === "deployments"
        ? 2
        : -1;
  return path
    .map((part, index) =>
      index === at && typeof part === "number" ? String(applications[part]?.key) : String(part),
    )
    .join(".");
};

/**
 * A project, in three steps: its name, its identifier and where its code starts, its applications,
 * its first environment and what it deploys of each. It is saved at the last step, in one request,
 * then its repository in a second; what is typed stays when the server refuses it, and a project
 * saved without its repository is not saved twice: only the fields of its repository are left.
 */
function NewProjectPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { here, stays } = useStaysOn();
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTyped, setSlugTyped] = useState(false);
  const [look, setLook] = useState<{ icon: PlaceIcon | null; color: PlaceColor | null }>({
    icon: null,
    color: null,
  });
  const [nextKey, setNextKey] = useState(2);
  const [applications, setApplications] = useState<ApplicationDraft[]>([
    { key: 1, name: "API principale", slug: "api", slugTyped: false, type: "api" },
  ]);
  const [environment, setEnvironment] = useState("Local");
  const [deployments, setDeployments] = useState<Record<number, DeploymentDraft>>({});
  const [errors, setErrors] = useState<Errors>({});
  const [repository, setRepository] = useState(NEW_START);
  /** Saved, its repository not: the next try makes the repository only. */
  const [created, setCreated] = useState<Project>();
  const [failure, setFailure] = useState<string>();
  const [sending, setSending] = useState(false);
  /** How many times the server refused a field: each time, that field takes the focus. */
  const [refusals, setRefusals] = useState(0);
  const tests = useConnectionTests();
  const id = useId();
  const form = useRef<HTMLFormElement>(null);

  // Refused by the server, the field that says why takes the focus, at its step.
  useEffect(() => {
    if (refusals > 0) {
      form.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus();
    }
  }, [refusals]);

  // Proposed from the name once there is one; typed, it is the viewer's.
  const projectSlug = slugTyped ? slug : name.trim() === "" ? "" : slugOf(name, "projet");
  const draftOf = (key: number) => deployments[key] ?? emptyDeployment();
  const body = () => ({
    name,
    slug: projectSlug,
    ...look,
    applications: applications.map((application) => ({
      slug: application.slug,
      name: application.name,
      type: application.type,
    })),
    environment: {
      name: environment,
      deployments: applications.map((application) =>
        deploymentInput(application.slug, application, draftOf(application.key)),
      ),
    },
  });

  /**
   * The errors of the fields of a step: those before it are checked again on the way. Once the
   * project is saved, only its repository is left to check.
   */
  const check = (upTo: number) => {
    const mine: Errors = {};
    if (created === undefined) {
      const parsed = createProjectSchema.safeParse(body());
      const all = parsed.success ? {} : fieldErrors(parsed.error.issues, fieldOf(applications));
      for (const [path, message] of Object.entries(all)) {
        if (
          upTo === 0
            ? path === "name" || path === "slug"
            : upTo === 1
              ? path === "name" || path === "slug" || path.startsWith("applications")
              : true
        ) {
          mine[path] = message;
        }
      }
      // An API deployed needs its key, which the schema leaves to the server.
      if (upTo === 2) {
        for (const application of applications) {
          const missing = missingKey(application, draftOf(application.key), undefined);
          if (missing !== undefined) {
            mine[`environment.deployments.${application.key}.key`] ??= missing;
          }
        }
      }
    }
    // Where its code starts is chosen at the first step.
    for (const [field, message] of Object.entries(startErrors(repository))) {
      mine[`repository.${field}`] = message;
    }
    setErrors(mine);
    return Object.keys(mine).length === 0;
  };

  const next = () => {
    if (check(step)) {
      setStep(step + 1);
    }
  };

  /** Why the server refused the project: an identifier taken is said by its field, at its step. */
  const refused = (error: Error & { status?: number }) => {
    const message = errorMessage(error);
    if (error.status === 409 && /identifier .* is taken/.test(message)) {
      setErrors({ slug: "Un autre projet a déjà cet identifiant" });
      setStep(0);
      setRefusals((count) => count + 1);
    } else {
      setFailure(message);
    }
  };

  const save = async () => {
    const from = here();
    setFailure(undefined);
    if (!check(2)) {
      return;
    }
    setSending(true);
    try {
      let project = created;
      if (project === undefined) {
        try {
          project = await createProject(createProjectSchema.parse(body()));
        } catch (error) {
          refused(error as Error & { status?: number });
          return;
        }
        const saved = project;
        // Its pages read it from the list: in it at once, from the answer.
        queryClient.setQueryData<Projects>(
          getListProjectsQueryKey(),
          (list) => list && { projects: [...list.projects, saved] },
        );
        void queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
      }
      let made: Repository;
      try {
        made = await createRepository(
          project.id,
          createRepositorySchema.parse(startBody(repository)),
        );
      } catch (error) {
        // Its fields stay, in the place of what is saved: the next try sends them alone, from the
        // last step, whose button makes the repository.
        setCreated(project);
        setStep(2);
        setFailure(
          `Le projet est enregistré, mais pas encore son dépôt. ${repositoryRefusal(error)}`,
        );
        return;
      }
      queryClient.setQueryData(getGetRepositoryQueryKey(project.id), made);
      // Left meanwhile: made all the same, and the viewer stays where they went.
      if (stays(from)) {
        const first = project.environments[0];
        await navigate(
          first
            ? overviewLink({ project: project.slug, environment: first.slug })
            : projectLink(project.slug),
        );
      }
    } finally {
      setSending(false);
    }
  };

  const update = (key: number, change: Partial<ApplicationDraft>) =>
    setApplications((list) =>
      list.map((application) => {
        if (application.key !== key) {
          return application;
        }
        const updated = { ...application, ...change };
        // The identifier follows the name until the viewer types one.
        if (change.name !== undefined && !updated.slugTyped) {
          updated.slug = slugOf(change.name, "application");
        }
        return updated;
      }),
    );

  /** An application removed takes its errors with it: the others keep theirs. */
  const remove = (key: number) => {
    setApplications((list) => list.filter((item) => item.key !== key));
    setErrors((all) =>
      Object.fromEntries(
        Object.entries(all).filter(
          ([path]) =>
            !path.startsWith(`applications.${key}.`) &&
            !path.startsWith(`environment.deployments.${key}.`),
        ),
      ),
    );
  };

  return (
    <>
      <PageTitle parts={["Nouveau projet"]} />
      <PageHeader crumbs={[{ label: "Projets", link: homeLink() }, { label: "Nouveau projet" }]} />
      <PageBody width="form" className="gap-6">
        <div className="flex flex-col gap-1">
          <PageHeading>Nouveau projet</PageHeading>
          <p className="text-sm text-muted-foreground">
            Trois étapes. Le projet est enregistré à la dernière.
          </p>
        </div>
        <nav aria-label="Étapes de la création du projet">
          <ol className="flex flex-wrap gap-2">
            {STEPS.map((label, index) => (
              <li
                key={label}
                aria-current={index === step ? "step" : undefined}
                className={cn(
                  "flex items-center gap-2 rounded-md border px-2.5 py-1 text-sm",
                  index === step ? "border-primary font-medium" : "text-muted-foreground",
                )}
              >
                <span
                  aria-hidden
                  className="grid size-5 place-items-center rounded-full bg-muted text-xs"
                >
                  {index < step ? <Check className="size-3" /> : index + 1}
                </span>
                {/* Saved, a step done is no longer one to go back to; being sent, not yet. */}
                {index < step && created === undefined ? (
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => setStep(index)}
                    className={textLink}
                  >
                    {label}
                    <span className="sr-only">
                      {" "}
                      : étape {index + 1} terminée, revenir à cette étape
                    </span>
                  </button>
                ) : (
                  <span>
                    {label}
                    <span className="sr-only">
                      {index < step
                        ? ` : étape ${index + 1} terminée`
                        : index === step
                          ? ` : étape ${index + 1}, en cours`
                          : ` : étape ${index + 1}, à venir`}
                    </span>
                  </span>
                )}
              </li>
            ))}
          </ol>
        </nav>

        <form
          ref={form}
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (step < 2) {
              next();
            } else {
              void save();
            }
          }}
        >
          {/* Frozen while it sends: what is sent is what the viewer sees. Once the project is saved,
              only the fields of its repository are left: the others would no longer be sent. */}
          <fieldset disabled={sending} className="contents">
            {step === 0 && created === undefined && (
              <section
                aria-labelledby={`${id}-name`}
                className="flex flex-col gap-4 rounded-xl border bg-card p-4"
              >
                <h2 id={`${id}-name`} className="text-base font-semibold">
                  Nom du projet
                </h2>
                <Field data-invalid={errors.name !== undefined}>
                  <FieldLabel htmlFor={`${id}-project-name`}>Nom</FieldLabel>
                  <Input
                    id={`${id}-project-name`}
                    value={name}
                    autoComplete="off"
                    aria-invalid={errors.name !== undefined}
                    onChange={(event) => setName(event.target.value)}
                  />
                  {errors.name !== undefined && <FieldError errors={[{ message: errors.name }]} />}
                </Field>
                <Field data-invalid={errors.slug !== undefined}>
                  <FieldLabel htmlFor={`${id}-project-slug`}>Identifiant</FieldLabel>
                  <Input
                    id={`${id}-project-slug`}
                    value={projectSlug}
                    autoComplete="off"
                    aria-invalid={errors.slug !== undefined}
                    aria-describedby={`${id}-project-slug-description`}
                    onChange={(event) => {
                      setSlug(event.target.value);
                      setSlugTyped(true);
                    }}
                  />
                  <FieldDescription id={`${id}-project-slug-description`}>
                    Dans les adresses de la console. Il ne change plus ensuite.
                  </FieldDescription>
                  {errors.slug !== undefined && <FieldError errors={[{ message: errors.slug }]} />}
                </Field>
                <AppearanceFields
                  what="du projet"
                  icon={look.icon}
                  color={look.color}
                  onChange={setLook}
                />
              </section>
            )}

            {/* Chosen at the first step; once the project is saved, all that is left to send. */}
            {(step === 0 || created !== undefined) && (
              <section
                aria-labelledby={`${id}-code`}
                className="flex flex-col gap-4 rounded-xl border bg-card p-4"
              >
                <h2 id={`${id}-code`} className="text-base font-semibold">
                  Code du projet
                </h2>
                <RepositoryStartFields
                  value={repository}
                  errors={{
                    defaultBranch: errors["repository.defaultBranch"],
                    url: errors["repository.url"],
                    token: errors["repository.token"],
                  }}
                  onChange={setRepository}
                />
              </section>
            )}

            {step === 1 && created === undefined && (
              <section
                aria-labelledby={`${id}-apps`}
                className="flex flex-col gap-3 rounded-xl border bg-card p-4"
              >
                <div className="flex items-baseline justify-between gap-3">
                  <h2 id={`${id}-apps`} className="text-base font-semibold">
                    Applications du projet
                  </h2>
                  <span className="text-sm text-muted-foreground">
                    {countOf(applications.length, "application")}
                  </span>
                </div>
                <p className="text-sm text-muted-foreground">
                  Déclarez chaque application : son nom, son identifiant et son type. Plus tard,
                  l'outil les lira dans la définition du projet.
                </p>
                {errors.applications !== undefined && (
                  <p role="alert" className="text-sm text-destructive">
                    {errors.applications}
                  </p>
                )}
                {applications.map((application, index) => {
                  const nameError = errors[`applications.${application.key}.name`];
                  const slugError = errors[`applications.${application.key}.slug`];
                  return (
                    <fieldset
                      key={application.key}
                      className="flex flex-col gap-3 rounded-lg border p-3"
                    >
                      <legend className="sr-only">
                        Application {index + 1} : {application.name || "sans nom"}
                      </legend>
                      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 @lg/page:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
                        <Field data-invalid={nameError !== undefined}>
                          <FieldLabel htmlFor={`${id}-app-${application.key}-name`}>Nom</FieldLabel>
                          <Input
                            id={`${id}-app-${application.key}-name`}
                            value={application.name}
                            autoComplete="off"
                            aria-invalid={nameError !== undefined}
                            onChange={(event) =>
                              update(application.key, { name: event.target.value })
                            }
                          />
                          {nameError !== undefined && (
                            <FieldError errors={[{ message: nameError }]} />
                          )}
                        </Field>
                        <Field
                          className="max-@lg/page:col-start-1 max-@lg/page:row-start-2"
                          data-invalid={slugError !== undefined}
                        >
                          <FieldLabel htmlFor={`${id}-app-${application.key}-slug`}>
                            Identifiant
                          </FieldLabel>
                          <Input
                            id={`${id}-app-${application.key}-slug`}
                            value={application.slug}
                            autoComplete="off"
                            aria-invalid={slugError !== undefined}
                            aria-describedby={`${id}-app-${application.key}-slug-description`}
                            onChange={(event) =>
                              update(application.key, {
                                slug: event.target.value,
                                slugTyped: true,
                              })
                            }
                          />
                          <FieldDescription id={`${id}-app-${application.key}-slug-description`}>
                            Celui de sa définition. Il ne change plus ensuite.
                          </FieldDescription>
                          {slugError !== undefined && (
                            <FieldError errors={[{ message: slugError }]} />
                          )}
                        </Field>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          // Down by the height of a label and the gap under it: level with the
                          // fields.
                          className="col-start-2 row-start-1 mt-[calc(var(--text-sm)*var(--leading-snug)+--spacing(2))] @lg/page:col-start-3"
                          aria-label={`Retirer ${application.name || `l'application ${index + 1}`}`}
                          title={`Retirer ${application.name || `l'application ${index + 1}`}`}
                          onClick={() => remove(application.key)}
                        >
                          <Trash2 aria-hidden />
                        </Button>
                      </div>
                      <div className="flex flex-wrap items-center gap-3">
                        <span
                          id={`${id}-app-${application.key}-type`}
                          className="text-sm font-medium"
                        >
                          Type
                        </span>
                        <Segmented
                          label={`Type de ${application.name || `l'application ${index + 1}`}`}
                          value={application.type}
                          options={[
                            { value: "api", label: "API" },
                            { value: "web", label: "Web" },
                          ]}
                          onChange={(type) => update(application.key, { type })}
                        />
                        <span className="text-xs text-muted-foreground">
                          Bot et Mobile : à venir
                        </span>
                      </div>
                    </fieldset>
                  );
                })}
                <Button
                  type="button"
                  variant="outline"
                  className="self-start"
                  disabled={applications.length >= MAX_APPLICATIONS}
                  onClick={() => {
                    setApplications((list) => [
                      ...list,
                      { key: nextKey, name: "", slug: "", slugTyped: false, type: "api" },
                    ]);
                    setNextKey(nextKey + 1);
                  }}
                >
                  <Plus aria-hidden /> Ajouter une application
                </Button>
              </section>
            )}

            {step === 2 && created === undefined && (
              <section
                aria-labelledby={`${id}-env`}
                className="flex flex-col gap-3 rounded-xl border bg-card p-4"
              >
                <h2 id={`${id}-env`} className="text-base font-semibold">
                  Premier environnement
                </h2>
                <Field data-invalid={errors["environment.name"] !== undefined}>
                  <FieldLabel htmlFor={`${id}-env-name`}>Nom</FieldLabel>
                  <Input
                    id={`${id}-env-name`}
                    value={environment}
                    autoComplete="off"
                    aria-invalid={errors["environment.name"] !== undefined}
                    onChange={(event) => setEnvironment(event.target.value)}
                  />
                  {errors["environment.name"] !== undefined && (
                    <FieldError errors={[{ message: errors["environment.name"] }]} />
                  )}
                </Field>
                {applications.map((application) => {
                  const draft = draftOf(application.key);
                  return (
                    <DeploymentFields
                      key={application.key}
                      application={application}
                      environmentName={environment}
                      value={draft}
                      disabled={sending}
                      onChange={(value) => {
                        setDeployments((all) => ({ ...all, [application.key]: value }));
                        if (retests(draft, value)) {
                          tests.forget(String(application.key));
                        }
                      }}
                      test={tests.tests[String(application.key)]}
                      onTest={() =>
                        void tests.run(
                          String(application.key),
                          testBody(application, draft, undefined),
                        )
                      }
                      errors={{
                        url: errors[`environment.deployments.${application.key}.url`],
                        key: errors[`environment.deployments.${application.key}.key`],
                      }}
                    />
                  );
                })}
              </section>
            )}
          </fieldset>

          <FormError message={failure} />
          {created && (
            <p className="text-sm">
              Réessayez, ou{" "}
              <Link {...projectSettingsLink(created.slug, "repository")} className={sentenceLink}>
                créez le dépôt plus tard dans les réglages du projet
              </Link>
              .
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {step > 0 && created === undefined && (
              <Button
                type="button"
                variant="ghost"
                disabled={sending}
                onClick={() => setStep(step - 1)}
              >
                <ArrowLeft aria-hidden /> {STEPS[step - 1]}
                <span className="sr-only"> : revenir à l'étape</span>
              </Button>
            )}
            <Link {...homeLink()} className={cn(buttonVariants({ variant: "ghost" }), "ml-auto")}>
              Annuler
            </Link>
            <Button type="submit" disabled={sending}>
              {step < 2
                ? `Suivant : ${STEPS[step + 1]!.toLowerCase()}`
                : created
                  ? "Créer le dépôt"
                  : "Créer le projet"}
            </Button>
          </div>
        </form>
      </PageBody>
    </>
  );
}
