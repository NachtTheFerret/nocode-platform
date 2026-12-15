import { Dialog } from "@base-ui/react/dialog";
import { saveEnvironmentSchema } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";

import { getListProjectsQueryKey, saveEnvironment } from "#src/api/generated/api";
import type { Environment, Project, Projects } from "#src/api/generated/api.schemas";
import { AppearanceFields } from "#src/components/appearance-fields";
import {
  type DeploymentApplication,
  type DeploymentDraft,
  DeploymentFields,
  deploymentInput,
  emptyDeployment,
  emptyKey,
  EnvironmentKeyField,
  type KeptDeployment,
  type KeyDraft,
  missingKey,
  resultOk,
  resultShort,
  resultText,
  retests,
  testBody,
  useConnectionTests,
  waitsForKey,
} from "#src/components/deployment-fields";
import { errorMessage, FormError } from "#src/components/form";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Button, buttonVariants } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { Switch } from "#src/components/ui/switch";
import { textLink } from "#src/components/ui/text-link";
import { i18n } from "#src/i18n/i18n";
import { isProduction } from "#src/lib/environment";
import { fieldErrors } from "#src/lib/field-errors";
import { overviewLink } from "#src/lib/links";
import { useStaysOn } from "#src/lib/stays-on";
import { cn } from "#src/lib/utils";

/** What the form refused, by field: `name`, `branch`, `key`, `<application id>.url`. */
type Errors = Record<string, string>;

/** What an environment deploys of each application, as the form starts from it. */
function draftsOf(project: Project, environment: Environment) {
  return Object.fromEntries(
    project.applications.map((application) => {
      const deployment = environment.deployments.find(
        (candidate) => candidate.applicationId === application.id,
      );
      const draft: DeploymentDraft = {
        ...emptyDeployment(),
        deployed: deployment !== undefined,
        url: deployment?.url ?? "",
      };
      return [application.id, draft];
    }),
  );
}

/**
 * What an environment is, fixed with its project (ADR 0020): said on its form, which changes its
 * name, its branch and its addresses, not that.
 */
function kindOf(environment: Environment) {
  if (environment.readByBrowser) {
    return {
      label: i18n.t("environments:form.localTitle"),
      text: i18n.t("environments:form.localHint"),
    };
  }
  if (environment.deployedByTool) {
    return {
      label: i18n.t("environments:form.devTitle"),
      text: i18n.t("environments:form.devHint"),
    };
  }
  return {
    label: i18n.t("environments:form.yoursTitle"),
    text: i18n.t("environments:form.yoursHint"),
  };
}

/** Why the server refused, in the words of the page. */
function refusalOf(error: Error & { status?: number; info?: unknown }) {
  // The generated client keeps the body of the answer in `info`: what the server said. A problem
  // is the executor's, which deploys Dev as it is saved: said as the repository says it.
  if ((error.info as { problem?: unknown } | undefined)?.problem !== undefined) {
    return repositoryRefusal(error);
  }
  const message = errorMessage(error);
  if (error.status === 409) {
    if (/environment named/.test(message)) {
      return i18n.t("environments:form.nameTaken");
    }
    if (/out of date/.test(message)) {
      return i18n.t("environments:form.applicationsChanged");
    }
  }
  return message;
}

/**
 * One of the four environments of a project and what it deploys of each application, changed on
 * one page: its name (its identifier is fixed, it is in the addresses), an address for each
 * application, the key its APIs share (ADR 0022), tested before it is saved. Saving tests what was
 * not; a failed test asks before saving anyway (decision 7 of the plan). The key is never shown
 * again: once saved, its field is emptied. What it is (Local, Dev) comes with the project.
 */
export function EnvironmentForm({
  project,
  environment,
}: {
  project: Project;
  environment: Environment;
}) {
  const { t } = useTranslation(["environments", "common", "projects"]);
  const queryClient = useQueryClient();
  const { here, stays } = useStaysOn();
  const id = useId();
  const [name, setName] = useState(environment.name);
  const [look, setLook] = useState({ icon: environment.icon, color: environment.color });
  const [branch, setBranch] = useState(environment.branch ?? "");
  const [protectedBranch, setProtectedBranch] = useState(environment.protected);
  // Dev (ADR 0020): the executor deploys it; its addresses and keys are the tool's own.
  const byTool = environment.deployedByTool;
  // Local (ADR 0020): the browser reads it on this machine, with a key it keeps; the server of the
  // tool never reaches it.
  const byBrowser = environment.readByBrowser;
  const kind = kindOf(environment);
  const [drafts, setDrafts] = useState(() => draftsOf(project, environment));
  const [keyDraft, setKeyDraft] = useState<KeyDraft>(emptyKey);
  const [errors, setErrors] = useState<Errors>({});
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [sending, setSending] = useState(false);
  const [failures, setFailures] =
    useState<{ application: DeploymentApplication; text: string }[]>();
  const tests = useConnectionTests();
  const form = useRef<HTMLFormElement>(null);

  // Refused, the first field that says why takes the focus.
  useEffect(() => {
    if (attempt > 0) {
      form.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus();
    }
  }, [attempt]);

  const where = name.trim() || t("form.thisEnvironment");
  const stored = { projectId: project.id, environmentId: environment.id };
  const keptOf = (applicationId: string): KeptDeployment | undefined =>
    environment.deployments.find((deployment) => deployment.applicationId === applicationId);
  const draftOf = (applicationId: string) => drafts[applicationId] ?? emptyDeployment();
  const deployed = byTool
    ? []
    : project.applications.filter((application) => draftOf(application.id).deployed);
  // The key the tool keeps for the environment, said by each address it goes to.
  const sealedAt =
    environment.deployments.find((deployment) => deployment.keySetAt !== null)?.keySetAt ?? null;
  const apis = deployed.filter((application) => application.type === "api");
  const keyMissing = (application: DeploymentApplication & { id: string }) =>
    waitsForKey(application, draftOf(application.id), keptOf(application.id), keyDraft);
  // An API at an address the kept key does not go to: the key is asked again.
  const moved =
    sealedAt !== null &&
    apis.some(
      (application) => draftOf(application.id).url.trim() !== "" && keyMissing(application),
    );
  const takesKey = !byTool && !byBrowser && project.applications.some((app) => app.type === "api");

  const body = () => ({
    name,
    icon: look.icon,
    color: look.color,
    branch: branch.trim() === "" ? null : branch.trim(),
    protected: protectedBranch,
    ...(takesKey && keyDraft.key.trim() !== "" ? { key: keyDraft.key } : {}),
    deployments: (byTool ? [] : project.applications).map((application) =>
      deploymentInput(application.id, draftOf(application.id)),
    ),
  });

  const check = () => {
    const parsed = saveEnvironmentSchema.safeParse(body());
    // A deployment is named by its application, as its fields are.
    const found: Errors = parsed.success
      ? {}
      : fieldErrors(parsed.error.issues, ([first, index, field]) =>
          first === "deployments" && typeof index === "number"
            ? `${project.applications[index]?.id}.${String(field)}`
            : String(first),
        );
    // The key is the server's to require; said here first, by its field. Local has none: the
    // browser keeps it.
    for (const application of takesKey ? apis : []) {
      const missing = missingKey(
        application,
        draftOf(application.id),
        keptOf(application.id),
        keyDraft,
        sealedAt !== null,
      );
      if (missing !== undefined) {
        found.key ??= missing;
      }
    }
    setErrors(found);
    setAttempt((count) => count + 1);
    return Object.keys(found).length === 0;
  };

  /** Sends the environment, asked from the page at `from`. */
  const send = async (from: string) => {
    setSending(true);
    setFailure(undefined);
    try {
      const result = await saveEnvironment(
        project.id,
        environment.id,
        saveEnvironmentSchema.parse(body()),
      );
      // Its pages read it from the list: in it at once, from the answer.
      queryClient.setQueryData<Projects>(
        getListProjectsQueryKey(),
        (list) =>
          list && {
            projects: list.projects.map((candidate) =>
              candidate.id === project.id
                ? {
                    ...candidate,
                    environments: candidate.environments.map((other) =>
                      other.id === result.id ? result : other,
                    ),
                  }
                : candidate,
            ),
          },
      );
      void queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
      if (!stays(from)) {
        // Left meanwhile: saved all the same, and the viewer stays where they went.
        return;
      }
      // The key is sealed: its field empty, the kept one said.
      setDrafts(draftsOf(project, result));
      setKeyDraft(emptyKey());
      setSaved(true);
    } catch (error) {
      setFailure(refusalOf(error as Error & { status?: number }));
    } finally {
      setSending(false);
    }
  };

  const save = async () => {
    const from = here();
    setFailure(undefined);
    setSaved(false);
    if (!check()) {
      return;
    }
    setSending(true);
    // What was not tested is, now; what was keeps its answer. Local is the browser's to read.
    const results = await Promise.all(
      (byBrowser ? [] : deployed).map((application) => {
        const test = tests.tests[application.id];
        return test?.status === "done"
          ? Promise.resolve(test.result)
          : tests.run(
              application.id,
              testBody(
                application,
                draftOf(application.id),
                keptOf(application.id),
                keyDraft,
                stored,
              ),
            );
      }),
    );
    setSending(false);
    if (!stays(from)) {
      // Left while it tested: nothing is saved that the viewer did not stay to see.
      return;
    }
    const failed = (byBrowser ? [] : deployed).flatMap((application, index) => {
      const result = results[index]!;
      return resultOk(result, application.slug)
        ? []
        : [{ application, text: resultText(result, application.slug) }];
    });
    if (failed.length > 0) {
      setFailures(failed);
      return;
    }
    await send(from);
  };

  const change = (applicationId: string, value: DeploymentDraft) => {
    const draft = draftOf(applicationId);
    setDrafts((all) => ({ ...all, [applicationId]: value }));
    if (retests(draft, value)) {
      tests.forget(applicationId);
    }
    setSaved(false);
  };

  const changeKey = (value: KeyDraft) => {
    setKeyDraft(value);
    // What tested the APIs with the key before is stale.
    for (const application of project.applications) {
      if (application.type === "api") {
        tests.forget(application.id);
      }
    }
    setSaved(false);
  };

  const done = deployed.map((application) => tests.tests[application.id]);
  const failing = deployed.filter((application, index) => {
    const test = done[index];
    return test?.status === "done" && !resultOk(test.result, application.slug);
  }).length;
  const untested = done.filter((test) => test?.status !== "done").length;
  const summary = byTool
    ? t("form.byTool")
    : byBrowser
      ? t("form.byBrowser")
      : deployed.length === 0
        ? t("form.noneDeployed")
        : failing === 0 && untested === 0
          ? t("form.allUp")
          : t("form.testEach", {
              left: [
                failing > 0 ? t("form.failures", { count: failing }) : undefined,
                untested > 0 ? t("form.untested", { count: untested }) : undefined,
              ]
                .filter(Boolean)
                .join(", "),
            });

  return (
    <>
      <form
        ref={form}
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!sending) {
            void save();
          }
        }}
      >
        {/* Frozen while it tests and sends: what is sent is what the viewer sees. */}
        <fieldset disabled={sending} className="contents">
          <section
            aria-labelledby={`${id}-name`}
            className="flex flex-col gap-4 rounded-xl border bg-card p-4"
          >
            <h2 id={`${id}-name`} className="text-base font-semibold">
              {t("common:fields.name")}
            </h2>
            <div className="grid gap-4 @lg/page:grid-cols-2">
              <Field data-invalid={errors.name !== undefined}>
                <FieldLabel htmlFor={`${id}-env-name`}>{t("common:fields.name")}</FieldLabel>
                <Input
                  id={`${id}-env-name`}
                  value={name}
                  autoComplete="off"
                  placeholder="Staging, Production…"
                  aria-invalid={errors.name !== undefined}
                  onChange={(event) => {
                    setName(event.target.value);
                    setSaved(false);
                  }}
                />
                {errors.name !== undefined && <FieldError errors={[{ message: errors.name }]} />}
              </Field>
              <div className="flex flex-col gap-1.5">
                <span className="text-sm font-medium">{t("projects:settings.slug")}</span>
                <code className="py-1 font-mono text-sm">{environment.slug}</code>
                <p className="text-sm text-muted-foreground">{t("form.slugHint")}</p>
              </div>
            </div>
            <p className="text-sm text-muted-foreground">
              <span className="font-medium text-foreground">{kind.label}</span> {kind.text}
            </p>
            {/* Its colour is the accent of its pages: where one is, at a glance. */}
            <AppearanceFields
              of="environment"
              icon={look.icon}
              color={look.color}
              onChange={(value) => {
                setLook(value);
                setSaved(false);
              }}
            />
            <div className="grid gap-4 @lg/page:grid-cols-2">
              <Field data-invalid={errors.branch !== undefined}>
                <FieldLabel htmlFor={`${id}-branch`}>{t("form.branch")}</FieldLabel>
                <Input
                  id={`${id}-branch`}
                  value={branch}
                  placeholder={byTool ? "dev" : "main"}
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono"
                  aria-invalid={errors.branch !== undefined}
                  aria-describedby={`${id}-branch-description`}
                  onChange={(event) => {
                    setBranch(event.target.value);
                    setSaved(false);
                  }}
                />
                <FieldDescription id={`${id}-branch-description`}>
                  {t("form.branchHint")}
                </FieldDescription>
                {errors.branch !== undefined && (
                  <FieldError errors={[{ message: errors.branch }]} />
                )}
              </Field>
              <div className="flex flex-col gap-1.5">
                <label className="flex items-center gap-2 text-sm font-medium">
                  <Switch
                    checked={protectedBranch}
                    disabled={sending}
                    aria-describedby={`${id}-protected-description`}
                    onCheckedChange={(checked) => {
                      setProtectedBranch(checked);
                      setSaved(false);
                    }}
                  />
                  {t("form.protected")}
                </label>
                <p id={`${id}-protected-description`} className="text-sm text-muted-foreground">
                  {t("form.protectedHint")}
                </p>
              </div>
            </div>
          </section>

          <section aria-labelledby={`${id}-apps`} className="flex flex-col gap-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <h2 id={`${id}-apps`} className="text-base font-semibold">
                {t("common:nav.applications")}
              </h2>
              <p className="text-sm text-muted-foreground">
                {t("common:counts.application", { count: project.applications.length })} ·{" "}
                {byBrowser ? t("form.addressesLocal") : t("form.addressesIn", { where })}
              </p>
            </div>
            {takesKey && apis.length > 0 && (
              <div className="rounded-lg border bg-card p-4">
                <EnvironmentKeyField
                  value={keyDraft}
                  onChange={changeKey}
                  sealedAt={sealedAt}
                  moved={moved}
                  error={errors.key}
                />
              </div>
            )}
            {byTool && (
              <ul className="flex flex-col gap-1.5 rounded-xl border bg-card p-4 text-sm">
                {project.applications.map((application) => {
                  const kept = keptOf(application.id);
                  return (
                    <li key={application.id} className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-medium">{application.name}</span>
                      <span className="text-muted-foreground">
                        {application.type === "web"
                          ? t("form.notDeployedByTool")
                          : kept
                            ? kept.url
                            : t("form.givenOnSave")}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {!byTool &&
              project.applications.map((application) => {
                const draft = draftOf(application.id);
                const kept = keptOf(application.id);
                return (
                  <DeploymentFields
                    key={application.id}
                    application={application}
                    environmentName={name}
                    value={draft}
                    keyMissing={!byBrowser && keyMissing(application)}
                    onChange={(value) => change(application.id, value)}
                    browser={byBrowser}
                    disabled={sending}
                    test={tests.tests[application.id]}
                    onTest={() =>
                      void tests.run(
                        application.id,
                        testBody(application, draft, kept, keyDraft, stored),
                      )
                    }
                    errors={{ url: errors[`${application.id}.url`] }}
                  />
                );
              })}
          </section>

          <section
            aria-labelledby={`${id}-guards`}
            className="flex flex-col gap-3 rounded-xl border bg-card p-4"
          >
            <div className="flex items-center gap-2">
              <h2 id={`${id}-guards`} className="text-base font-semibold">
                {t("form.safeguards")}
              </h2>
              <span
                id={`${id}-guards-later`}
                className="rounded border px-1.5 py-0.5 text-xs text-muted-foreground"
              >
                {t("common:upcoming")}
              </span>
            </div>
            <div className="flex items-start gap-3 text-sm">
              <Switch
                disabled
                checked={isProduction(name)}
                aria-labelledby={`${id}-guard-name`}
                aria-describedby={`${id}-guards-why ${id}-guards-later`}
                className="mt-0.5"
              />
              <span className="flex flex-col gap-0.5">
                <span id={`${id}-guard-name`} className="font-medium">
                  {t("form.guarded")}
                </span>
                <span id={`${id}-guards-why`} className="text-muted-foreground">
                  {t("form.guardedHint")}
                </span>
              </span>
            </div>
          </section>

          {!byTool && !byBrowser && (
            <section
              aria-labelledby={`${id}-check`}
              className="flex flex-col gap-3 rounded-xl border bg-card p-4"
            >
              <h2 id={`${id}-check`} className="text-base font-semibold">
                {t("form.check")}
              </h2>
              <ul className="flex flex-col gap-1.5 text-sm pointer-coarse:gap-6">
                {project.applications.map((application) => {
                  const draft = draftOf(application.id);
                  const test = tests.tests[application.id];
                  const text = !draft.deployed
                    ? t("form.notDeployed")
                    : test === undefined
                      ? t("form.toTest")
                      : test.status === "testing"
                        ? t("form.testing")
                        : resultShort(test.result, application.slug);
                  return (
                    <li key={application.id} className="flex flex-wrap items-baseline gap-x-2">
                      <Link
                        to="."
                        hash={application.slug}
                        className={cn("hit-area font-medium", textLink)}
                      >
                        {application.name}
                      </Link>
                      <span
                        className={cn(
                          test?.status === "done" &&
                            draft.deployed &&
                            (resultOk(test.result, application.slug)
                              ? "text-status-completed"
                              : "text-destructive"),
                          (test?.status !== "done" || !draft.deployed) && "text-muted-foreground",
                        )}
                      >
                        {text}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </fieldset>

        <FormError message={failure} />
        {/* On a phone, what the tests say comes first, on its own line, then the two buttons. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Link
            {...overviewLink({ project: project.slug, environment: environment.slug })}
            className={buttonVariants({ variant: "ghost" })}
          >
            {t("common:actions.cancel")}
          </Link>
          <p
            role="status"
            className="order-first basis-full text-sm text-muted-foreground @lg/page:order-none @lg/page:ml-auto @lg/page:basis-auto"
          >
            {sending ? t("form.testingConnections") : saved ? t("common:saved") : summary}
          </p>
          <Button type="submit" disabled={sending} className="ml-auto @lg/page:ml-0">
            {t("common:actions.save")}
          </Button>
        </div>
      </form>

      <DialogShell
        alert
        open={failures !== undefined}
        onOpenChange={(open) => {
          if (!open) {
            setFailures(undefined);
          }
        }}
        className="max-w-[27.5rem] p-5"
      >
        <div className="flex flex-col gap-4">
          <Dialog.Title className="text-base font-semibold">
            {t("form.saveAnywayTitle")}
          </Dialog.Title>
          <Dialog.Description render={<div />} className="flex flex-col gap-3 text-sm">
            <p>{t("form.unexpected", { count: failures?.length ?? 0 })}</p>
            <ul className="flex list-disc flex-col gap-1 pl-5">
              {failures?.map(({ application, text }) => (
                <li key={application.slug}>
                  <Trans
                    t={t}
                    i18nKey="form.failureOf"
                    values={{ name: application.name, text }}
                    components={{ name: <span className="font-medium" /> }}
                  />
                </li>
              ))}
            </ul>
            <p className="text-muted-foreground">
              {t("form.savedAllTheSame", { count: failures?.length ?? 0 })}
            </p>
          </Dialog.Description>
          <div className="flex flex-wrap justify-end gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
            <Dialog.Close render={<Button variant="ghost" />}>{t("form.backToForm")}</Dialog.Close>
            <Button
              onClick={() => {
                setFailures(undefined);
                void send(here());
              }}
            >
              {t("form.saveAnyway")}
            </Button>
          </div>
        </div>
      </DialogShell>
    </>
  );
}
