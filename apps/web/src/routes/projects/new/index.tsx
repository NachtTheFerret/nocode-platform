import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { createProjectSchema, createRepositorySchema, FIXED_ENVIRONMENTS } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight, FolderGit2, Sparkles, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";

import {
  createProject,
  createRepository,
  getGetRepositoryQueryKey,
  getListProjectsQueryKey,
} from "#src/api/generated/api";
import type { Project, Projects } from "#src/api/generated/api.schemas";
import { FirstStart, FollowInstall, FollowLink, type StartStep } from "#src/components/first-start";
import { errorMessage, FormError } from "#src/components/form";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import {
  NEW_START,
  type RepositoryStart,
  repositoryRefusal,
  startBody,
  startErrors,
  hostOfAddress,
  TokenField,
} from "#src/components/repository-settings";
import { Button, buttonVariants } from "#src/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { sentenceLink } from "#src/components/ui/text-link";
import { formatMs } from "#src/lib/format";
import { homeLink, projectEditorLink, projectSettingsLink } from "#src/lib/links";
import { useStaysOn } from "#src/lib/stays-on";

export const Route = createFileRoute("/projects/new/")({ component: NewProjectPage });

/** The folder of the first application of a new monorepo: the API the starter writes. */
const FIRST_FOLDER = "api";

type FieldName = "name" | "application" | "defaultBranch" | "url" | "token";
type Errors = Partial<Record<FieldName, string>>;

/**
 * Where the creation is: nothing sent, the project being saved, then its repository, then what
 * the execution server does with it, followed until the editor opens.
 */
type Phase = "idle" | "project" | "repository" | "failed" | "started";

/** A project with its repository: what its first start follows, and how long the requests took. */
type Started = { project: Project; branch: string; from: string; took: number };

/**
 * A new project on one page (mockup V3-projet-nouveau): where its code starts, its name, and for a
 * new monorepo its branch, its first application and an optional remote. It is saved, then its
 * repository is made; its first start is followed, and the editor opens on it. A project saved
 * without its repository is not saved twice: only the fields of its repository are left.
 */
function NewProjectPage() {
  const { t } = useTranslation(["projects", "common"]);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { here, stays } = useStaysOn();
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [name, setName] = useState("");
  const [application, setApplication] = useState(() => t("new.defaultApplication"));
  const [repository, setRepository] = useState<RepositoryStart>(NEW_START);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  /** Saved, its repository not: the next try makes the repository only. */
  const [created, setCreated] = useState<Project>();
  const [phase, setPhase] = useState<Phase>("idle");
  const [failure, setFailure] = useState<string>();
  /** How long the project took to save, in milliseconds. */
  const [saving, setSaving] = useState<number>();
  const [started, setStarted] = useState<Started>();
  /** How many times a check failed: each time, the first field that says why takes the focus. */
  const [refusals, setRefusals] = useState(0);

  useEffect(() => {
    if (refusals > 0) {
      form.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus();
    }
  }, [refusals]);

  const empty = repository.start === "empty";
  const sending = phase === "project" || phase === "repository" || phase === "started";
  const set = (change: Partial<RepositoryStart>) => setRepository({ ...repository, ...change });
  const projectBody = () => ({
    name,
    // A repository that exists brings its applications: they are read in its folders apps/*.
    ...(empty ? { applications: [{ slug: FIRST_FOLDER, name: application, type: "api" }] } : {}),
  });

  /** The errors of the fields still to send; false when there is one. */
  const check = () => {
    const mine: Errors = {};
    if (created === undefined) {
      const parsed = createProjectSchema.safeParse(projectBody());
      for (const issue of parsed.success ? [] : parsed.error.issues) {
        const field = issue.path[0] === "applications" ? "application" : "name";
        mine[field] ??= issue.message;
      }
    }
    Object.assign(mine, startErrors(repository));
    setErrors(mine);
    if (Object.keys(mine).length === 0) {
      return true;
    }
    // A field of the folded remote that is wrong is shown.
    if (mine.url !== undefined || mine.token !== undefined) {
      setRemoteOpen(true);
    }
    setRefusals((count) => count + 1);
    return false;
  };

  const save = async () => {
    const from = here();
    setFailure(undefined);
    if (sending || !check()) {
      return;
    }
    let project = created;
    if (project === undefined) {
      setPhase("project");
      const asked = performance.now();
      try {
        project = await createProject(createProjectSchema.parse(projectBody()));
        setSaving(performance.now() - asked);
      } catch (error) {
        setPhase("idle");
        setFailure(errorMessage(error as Error));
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
    setPhase("repository");
    const asked = performance.now();
    try {
      const body = createRepositorySchema.parse(startBody(repository));
      const made = await createRepository(project.id, body);
      queryClient.setQueryData(getGetRepositoryQueryKey(project.id), made);
      // Production now follows the main branch of the repository (J7).
      void queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
      // A repository that exists keeps its own default branch.
      const branch = made.workspace?.defaultBranch ?? body.defaultBranch;
      setStarted({ project, branch, from, took: performance.now() - asked });
      setPhase("started");
    } catch (error) {
      // Its fields stay, in the place of what is saved: the next try sends them alone.
      setCreated(project);
      setPhase("failed");
      const refused = (error as { info?: { problem?: string } }).info?.problem === "remote_auth";
      if (refused) {
        setErrors({ token: t("new.tokenRefused") });
        setRemoteOpen(true);
        setRefusals((count) => count + 1);
      }
      setFailure(t("new.repositoryFailed", { reason: repositoryRefusal(error) }));
      return;
    }
  };

  // Left meanwhile: made all the same, and the viewer stays where they went.
  const open = () => {
    if (started && stays(started.from)) {
      void navigate(projectEditorLink(started.project.slug));
    }
  };

  const host = hostOf(repository.url);
  const steps: StartStep[] = [
    {
      label: t("new.saveProject"),
      state:
        created !== undefined || phase === "repository" || phase === "started"
          ? "done"
          : phase === "project"
            ? "running"
            : "waiting",
      ...(saving === undefined ? {} : { duration: formatMs(saving) }),
    },
    {
      label: !empty
        ? host
          ? t("new.fetchFrom", { host })
          : t("new.fetch")
        : host
          ? t("new.writeAndPush", { host })
          : t("new.write"),
      state:
        phase === "started"
          ? "done"
          : phase === "repository"
            ? "running"
            : phase === "failed"
              ? "failed"
              : "waiting",
      ...(started ? { duration: formatMs(started.took) } : {}),
    },
  ];

  const urlField = (
    <Field data-invalid={errors.url !== undefined}>
      <FieldLabel htmlFor={`${id}-url`}>{t("new.url")}</FieldLabel>
      <Input
        id={`${id}-url`}
        type="url"
        value={repository.url}
        placeholder="https://…"
        autoComplete="off"
        spellCheck={false}
        aria-invalid={errors.url !== undefined}
        aria-describedby={`${id}-url-hint`}
        onChange={(event) => set({ url: event.target.value })}
      />
      <FieldDescription id={`${id}-url-hint`}>
        {empty ? t("new.emptyUrlHint") : t("new.urlHint")}
      </FieldDescription>
      {errors.url !== undefined && <FieldError errors={[{ message: errors.url }]} />}
    </Field>
  );
  const tokenField = (
    <TokenField
      value={repository.token}
      error={errors.token}
      host={hostOfAddress(repository.url)}
      onChange={(token) => set({ token })}
    />
  );

  return (
    <>
      <PageTitle parts={[t("common:actions.newProject")]} />
      <PageHeader
        crumbs={[
          { label: t("common:nav.projects"), link: homeLink() },
          { label: t("common:actions.newProject") },
        ]}
      />
      <PageBody width="form" className="gap-6">
        <PageHeading>{t("common:actions.newProject")}</PageHeading>
        <form
          ref={form}
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {/* Frozen while it sends: what is sent is what the viewer sees. Once the project is saved,
              only the fields of its repository are left: the others would no longer be sent. */}
          <fieldset disabled={sending} className="contents">
            {created === undefined && (
              <section
                aria-labelledby={`${id}-start`}
                className="flex flex-col gap-3 rounded-xl border bg-card p-4"
              >
                <h2 id={`${id}-start`} className="text-base font-semibold">
                  {t("new.start")}
                </h2>
                <RadioGroup
                  value={repository.start}
                  disabled={sending}
                  onValueChange={(start) => {
                    set({ start: start as RepositoryStart["start"] });
                    setErrors({});
                  }}
                  aria-labelledby={`${id}-start`}
                  className="grid gap-3 @lg/page:grid-cols-2"
                >
                  <StartCard
                    value="empty"
                    icon={<Sparkles aria-hidden className="size-4" />}
                    title={t("new.scratch")}
                  >
                    {t("new.scratchHint")}
                  </StartCard>
                  <StartCard
                    value="remote"
                    icon={<FolderGit2 aria-hidden className="size-4" />}
                    title={t("new.link")}
                  >
                    {t("new.linkHint")}
                  </StartCard>
                </RadioGroup>
              </section>
            )}

            <section
              aria-labelledby={`${id}-project`}
              className="flex flex-col gap-4 rounded-xl border bg-card p-4"
            >
              <h2 id={`${id}-project`} className="text-base font-semibold">
                {created === undefined ? t("new.projectAndRepository") : t("new.projectRepository")}
              </h2>
              {created === undefined && (
                <Field data-invalid={errors.name !== undefined}>
                  <FieldLabel htmlFor={`${id}-name`}>{t("new.name")}</FieldLabel>
                  <Input
                    id={`${id}-name`}
                    value={name}
                    placeholder={t("new.namePlaceholder")}
                    autoComplete="off"
                    aria-invalid={errors.name !== undefined}
                    onChange={(event) => setName(event.target.value)}
                  />
                  {errors.name !== undefined && <FieldError errors={[{ message: errors.name }]} />}
                </Field>
              )}
              {empty ? (
                <>
                  <Field data-invalid={errors.defaultBranch !== undefined}>
                    <FieldLabel htmlFor={`${id}-branch`}>{t("new.mainBranch")}</FieldLabel>
                    <Input
                      id={`${id}-branch`}
                      value={repository.defaultBranch}
                      autoComplete="off"
                      spellCheck={false}
                      className="font-mono"
                      aria-invalid={errors.defaultBranch !== undefined}
                      aria-describedby={`${id}-branch-hint`}
                      onChange={(event) => set({ defaultBranch: event.target.value })}
                    />
                    {errors.defaultBranch !== undefined && (
                      <FieldError errors={[{ message: errors.defaultBranch }]} />
                    )}
                    {/* The editor opens on the branch of Local, which the executor makes from
                        this one when it first needs it (ADR 0020): said before it surprises. */}
                    <FieldDescription id={`${id}-branch-hint`}>
                      <Trans
                        t={t}
                        i18nKey="new.branchHint"
                        values={{
                          dev: branchOf("dev"),
                          staging: branchOf("staging"),
                          production: repository.defaultBranch || branchOf("production"),
                        }}
                        components={{ code: <code /> }}
                      />
                    </FieldDescription>
                  </Field>
                  {created === undefined && (
                    <Field data-invalid={errors.application !== undefined}>
                      <FieldLabel htmlFor={`${id}-application`}>
                        {t("new.firstApplication")}
                      </FieldLabel>
                      <div className="flex items-center gap-2">
                        <Input
                          id={`${id}-application`}
                          value={application}
                          autoComplete="off"
                          className="min-w-0 flex-1"
                          aria-invalid={errors.application !== undefined}
                          aria-describedby={`${id}-application-folder`}
                          onChange={(event) => setApplication(event.target.value)}
                        />
                        <span
                          id={`${id}-application-folder`}
                          className="shrink-0 rounded border px-1.5 py-0.5 font-mono text-xs text-muted-foreground"
                        >
                          <Trans
                            t={t}
                            i18nKey="new.inFolder"
                            values={{ folder: `apps/${FIRST_FOLDER}` }}
                            components={{ hidden: <span className="sr-only" /> }}
                          />
                        </span>
                      </div>
                      {errors.application !== undefined && (
                        <FieldError errors={[{ message: errors.application }]} />
                      )}
                    </Field>
                  )}
                  <details
                    open={remoteOpen}
                    onToggle={(event) => setRemoteOpen(event.currentTarget.open)}
                    className="group rounded-lg border"
                  >
                    <summary className="flex h-10 cursor-pointer list-none items-center gap-2 rounded-lg px-3 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-11 [&::-webkit-details-marker]:hidden">
                      <ChevronRight
                        aria-hidden
                        className="size-4 text-muted-foreground transition-transform duration-fast group-open:rotate-90"
                      />
                      <span>
                        <Trans
                          t={t}
                          i18nKey="new.remote"
                          components={{
                            optional: <span className="font-normal text-muted-foreground" />,
                          }}
                        />
                      </span>
                    </summary>
                    <div className="grid gap-4 border-t p-3 @lg/page:grid-cols-2">
                      {urlField}
                      {tokenField}
                    </div>
                  </details>
                  {repository.url.trim() === "" && (
                    <p className="flex items-start gap-2 text-sm text-muted-foreground">
                      <TriangleAlert
                        aria-hidden
                        className="mt-0.5 size-4 shrink-0 text-status-waiting"
                      />
                      {t("new.noRemoteHint")}
                    </p>
                  )}
                </>
              ) : (
                <div className="grid gap-4 @lg/page:grid-cols-2">
                  {urlField}
                  {tokenField}
                </div>
              )}
            </section>
          </fieldset>

          {phase === "started" && started ? (
            empty ? (
              <FollowInstall
                projectId={started.project.id}
                branch={started.branch}
                name={started.project.name}
                done={steps}
                onOpen={open}
              />
            ) : (
              <FollowLink
                projectId={started.project.id}
                branch={started.branch}
                name={started.project.name}
                url={repository.url.trim()}
                done={steps}
                onOpen={open}
              />
            )
          ) : (
            phase !== "idle" && (
              <FirstStart
                name={created?.name ?? name}
                steps={steps}
                note={empty ? t("firstStart.opensAtEnd") : undefined}
              />
            )
          )}

          <FormError message={failure} />
          {created && phase !== "started" && (
            <p className="text-sm">
              <Trans
                t={t}
                i18nKey="new.tryAgain"
                components={{
                  settings: (
                    <Link
                      {...projectSettingsLink(created.slug, "repository")}
                      className={sentenceLink}
                    />
                  ),
                }}
              />
            </p>
          )}
          {/* Made: what is left is followed above, and opens the editor. */}
          {phase !== "started" && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Link {...homeLink()} className={buttonVariants({ variant: "ghost" })}>
                {t("common:actions.cancel")}
              </Link>
              <Button type="submit" disabled={sending}>
                {!empty
                  ? t("new.linkAction")
                  : created
                    ? t("new.createRepository")
                    : t("new.create")}
              </Button>
            </div>
          )}
        </form>
      </PageBody>
    </>
  );
}

/** The host of an address, to name the remote; nothing when it is not one. */
function hostOf(url: string) {
  try {
    return url.trim() === "" ? undefined : new URL(url.trim()).host || undefined;
  } catch {
    return undefined;
  }
}

/** One of the two ways a project's code starts, as a card to choose. */
function StartCard({
  value,
  icon,
  title,
  children,
}: {
  value: RepositoryStart["start"];
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <Radio.Root
      value={value}
      aria-describedby={`${id}-hint`}
      className="group flex cursor-pointer items-start gap-3 rounded-lg border bg-background p-3 text-left transition-colors duration-fast outline-none hover:border-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-checked:border-primary data-checked:hover:border-primary forced-colors:data-checked:border-[Highlight] data-disabled:cursor-not-allowed"
    >
      <span
        aria-hidden
        className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border group-data-checked:border-primary group-data-checked:bg-primary"
      >
        <span className="size-1.5 rounded-full bg-primary-foreground opacity-0 group-data-checked:opacity-100" />
      </span>
      <span className="flex min-w-0 flex-col gap-1">
        <span className="flex items-center gap-2 text-sm font-medium">
          <span className="text-muted-foreground group-data-checked:text-primary">{icon}</span>
          {title}
        </span>
        <span id={`${id}-hint`} className="text-sm text-muted-foreground">
          {children}
        </span>
      </span>
    </Radio.Root>
  );
}

/** The branch an environment of a new project follows, as the project is made with them. */
function branchOf(slug: (typeof FIXED_ENVIRONMENTS)[number]["slug"]) {
  return FIXED_ENVIRONMENTS.find((environment) => environment.slug === slug)!.branch;
}
