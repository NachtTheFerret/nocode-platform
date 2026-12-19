import { Dialog } from "@base-ui/react/dialog";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CircleCheck, CirclePause, CircleX, LoaderCircle, RotateCw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import {
  deployDev,
  getListProjectsQueryKey,
  getReadDevQueryKey,
  getReadEnvironmentHealthQueryKey,
  useListJobs,
  useReadDev,
} from "#src/api/generated/api";
import type { DevStateApplicationsItem as DevApplication } from "#src/api/generated/api.schemas";
import { JobDialog, running, STEP_NAMES } from "#src/components/checks-status";
import { LoadError, Loading, StaleNotice } from "#src/components/load-state";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Time } from "#src/components/time";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { textLink } from "#src/components/ui/text-link";
import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";
import { withoutAnsi } from "#src/lib/ansi";
import { projectEditorLink } from "#src/lib/links";
import { cn } from "#src/lib/utils";

const STATUS = wordsOf<DevApplication["status"]>(["running", "restarting", "stopped"], (status) =>
  i18n.t(`environments:dev.status.${status}`),
);

const short = (commit: string) => commit.slice(0, 7);

/**
 * Logs opened on their last lines: what an application wrote last is what is looked for. Defined
 * once, so that React calls it when the logs appear, not on each render: Dev is read again every
 * 2 s while a deploy runs, and the reader stays where they scrolled.
 */
function scrollToEnd(element: HTMLElement | null) {
  element?.scrollTo({ top: element.scrollHeight });
}

/** What an application of Dev wrote, its last start included, in a dialog. */
function Logs({ application }: { application: DevApplication }) {
  const { t } = useTranslation(["environments", "common"]);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="h-7 px-2 text-xs"
        aria-label={t("dev.logs.of", { name: application.name })}
        onClick={() => setOpen(true)}
      >
        {t("dev.logs.open")}
      </Button>
      <DialogShell
        open={open}
        onOpenChange={setOpen}
        className="flex max-h-[min(calc(100dvh-2rem),48rem)] w-[min(calc(100vw-2rem),56rem)] max-w-none flex-col gap-3 p-5"
      >
        <Dialog.Title className="text-base font-semibold">
          {t("dev.logs.of", { name: application.name })}
        </Dialog.Title>
        <Dialog.Description className="text-sm text-muted-foreground">
          {application.startedAt ? (
            <Trans
              t={t}
              i18nKey="dev.logs.hintStarted"
              components={{ when: <Time value={application.startedAt} /> }}
            />
          ) : (
            t("dev.logs.hint")
          )}
        </Dialog.Description>
        {application.output === "" ? (
          <p className="text-sm text-muted-foreground">{t("dev.logs.none")}</p>
        ) : (
          <pre
            ref={scrollToEnd}
            className="min-h-0 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs whitespace-pre-wrap"
          >
            {withoutAnsi(application.output)}
          </pre>
        )}
        <div className="flex justify-end">
          <Dialog.Close render={<Button variant="ghost" />}>
            {t("common:actions.close")}
          </Dialog.Close>
        </div>
      </DialogShell>
    </>
  );
}

/**
 * The code Dev runs (ADR 0020): its branch and commit, since when, a branch that went further,
 * its latest deploy, and each API with its state and its logs. « Redéployer » deploys the head of
 * its branch again. Read again every 2 s while a deploy runs.
 */
export function DevDeployment({
  projectId,
  projectSlug,
  environmentId,
}: {
  projectId: string;
  projectSlug: string;
  environmentId: string;
}) {
  const { t } = useTranslation("environments");
  const queryClient = useQueryClient();
  const heading = useId();
  const dev = useReadDev(projectId, environmentId, {
    query: {
      refetchInterval: (query) => (running(query.state.data?.job) ? 2000 : 15_000),
    },
  });
  const [details, setDetails] = useState(false);
  const [checksShown, setChecksShown] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [starting, setStarting] = useState(false);
  const state = dev.data;
  const job = state?.job ?? null;
  const deploying = running(job);
  const held = job?.held !== undefined;
  // A deploy that ends starts its applications again, with the key the tool keeps: what could not
  // be read of them reads now, and the key of a Dev that had none is kept.
  const wasDeploying = useRef(deploying);
  useEffect(() => {
    const ended = wasDeploying.current && !deploying;
    wasDeploying.current = deploying;
    if (!ended) return;
    void queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
    void queryClient.invalidateQueries({
      queryKey: getReadEnvironmentHealthQueryKey(projectId, environmentId),
    });
  }, [deploying, queryClient, projectId, environmentId]);

  const deploy = async () => {
    setFailure(undefined);
    setStarting(true);
    try {
      // Past what holds it only for who reads so here: otherwise, the deploy held says why.
      await deployDev(projectId, environmentId, { anyway: held });
      await queryClient.invalidateQueries({
        queryKey: getReadDevQueryKey(projectId, environmentId),
      });
    } catch (error) {
      setFailure(repositoryRefusal(error));
    } finally {
      setStarting(false);
    }
  };

  // The latest checks of the commit Dev runs, of that commit alone: checks with drafts read
  // another code. Dev deploys a commit whatever its checks said, and said only « Dernier
  // déploiement réussi » over one that failed them (J35).
  const deployed = state?.commit ?? null;
  const jobs = useListJobs(
    projectId,
    { branch: state?.branch ?? "" },
    {
      query: {
        enabled: deployed !== null,
        refetchInterval: (query) => (running(query.state.data?.jobs[0]) ? 2000 : 15_000),
      },
    },
  );
  const checks = jobs.data?.jobs.find(
    (candidate) => candidate.commit === deployed && candidate.drafts === undefined,
  );
  const checksFailed = checks?.status === "failed" ? checks : undefined;
  const checksStep = checksFailed?.steps.find((step) => step.status === "failed");

  const failedStep = job?.steps.find((step) => step.status === "failed");
  const runningStep = job?.steps.find((step) => step.status === "running");
  return (
    <section
      aria-labelledby={heading}
      className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={heading} className="text-base font-semibold">
          {t("dev.title")}
        </h2>
        <Button
          variant="outline"
          size="sm"
          disabled={!state || starting || deploying}
          onClick={() => void deploy()}
        >
          <RotateCw aria-hidden /> {held ? t("dev.deployAnyway") : t("dev.redeploy")}
        </Button>
      </div>

      {/* The data first: a read again that fails keeps what Dev ran, said stale. */}
      {!state ? (
        dev.isError ? (
          <LoadError onRetry={dev.refetch}>{repositoryRefusal(dev.error)}</LoadError>
        ) : (
          <Loading>{t("dev.loading")}</Loading>
        )
      ) : (
        <>
          <StaleNotice query={dev} why={dev.isError ? repositoryRefusal(dev.error) : undefined}>
            {t("dev.stale")}
          </StaleNotice>
          <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <code className="font-mono">{state.branch}</code>
            {state.commit === null ? (
              <span className="text-muted-foreground">{t("dev.never")}</span>
            ) : (
              <>
                <span aria-hidden>·</span>
                <code className="font-mono">{short(state.commit)}</code>
                {state.deployedAt !== null && (
                  <span className="text-muted-foreground">
                    <Trans
                      t={t}
                      i18nKey="dev.deployed"
                      components={{ when: <Time value={state.deployedAt} /> }}
                    />
                  </span>
                )}
              </>
            )}
          </p>
          {state.head !== null && state.head !== state.commit && !deploying && (
            <p className="text-muted-foreground">
              <Trans
                t={t}
                i18nKey="dev.behind"
                values={{ branch: state.branch, commit: short(state.head) }}
                components={{ code: <code className="font-mono" /> }}
              />
            </p>
          )}

          {checksFailed && deployed !== null && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <CircleX aria-hidden className="size-4 text-destructive" />
              <span className="text-destructive">
                <Trans
                  t={t}
                  i18nKey={checksStep ? "dev.checksFailedAt" : "dev.checksFailed"}
                  values={{
                    commit: short(deployed),
                    step: checksStep && STEP_NAMES[checksStep.name].toLowerCase(),
                  }}
                  components={{ code: <code className="font-mono" /> }}
                />
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => setChecksShown(true)}
              >
                {t("dev.seeChecks")}
              </Button>
              <JobDialog
                job={checksFailed}
                open={checksShown}
                onOpenChange={setChecksShown}
                title={
                  <Trans
                    t={t}
                    i18nKey="dev.checksOf"
                    values={{ commit: short(deployed) }}
                    components={{ code: <code className="font-mono" /> }}
                  />
                }
              />
            </div>
          )}

          {job !== null && held && (
            <div className="flex items-start gap-2">
              <CirclePause aria-hidden className="mt-0.5 size-4 shrink-0 text-status-waiting" />
              <p>
                <Trans
                  t={t}
                  i18nKey="dev.held"
                  components={{
                    when: <Time value={job.endedAt} />,
                    to: (
                      <Link
                        {...projectEditorLink(projectSlug, { branch: job.branch, migration: true })}
                        className={textLink}
                      />
                    ),
                  }}
                />
              </p>
            </div>
          )}

          {/* Repaired or removed there, which neither the step nor its output says. */}
          {job?.status === "failed" && failedStep?.name === "database" && (
            <p>
              <Trans
                t={t}
                i18nKey="dev.migrationFailed"
                components={{
                  to: (
                    <Link
                      {...projectEditorLink(projectSlug, { branch: job.branch, migration: true })}
                      className={textLink}
                    />
                  ),
                }}
              />
            </p>
          )}

          {job !== null && !held && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {deploying ? (
                <>
                  <LoaderCircle aria-hidden className="size-4 animate-spin text-muted-foreground" />
                  <span role="status">
                    {t("dev.deploying", {
                      step: STEP_NAMES[runningStep?.name ?? "checkout"].toLowerCase(),
                    })}
                  </span>
                </>
              ) : job.status === "passed" ? (
                <>
                  <CircleCheck aria-hidden className="size-4 text-status-completed" />
                  <span>
                    <Trans
                      t={t}
                      i18nKey="dev.succeeded"
                      components={{ when: <Time value={job.endedAt} /> }}
                    />
                  </span>
                </>
              ) : (
                <>
                  <CircleX aria-hidden className="size-4 text-destructive" />
                  <span>
                    {failedStep
                      ? t("dev.failedAt", { step: STEP_NAMES[failedStep.name].toLowerCase() })
                      : t("dev.failed")}
                    {state.commit !== null && ` ${t("dev.codeBefore")}`}
                  </span>
                </>
              )}
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => setDetails(true)}
              >
                {t("dev.details")}
              </Button>
              <JobDialog
                job={job}
                open={details}
                onOpenChange={setDetails}
                title={
                  <Trans
                    t={t}
                    i18nKey="dev.deployOf"
                    values={{ branch: job.branch }}
                    components={{ code: <code className="font-mono" /> }}
                  />
                }
              />
            </div>
          )}

          {state.applications.length === 0 ? (
            <p className="text-muted-foreground">{t("dev.noApi")}</p>
          ) : (
            <ul className="flex flex-col divide-y rounded-lg border">
              {state.applications.map((application) => (
                <li
                  key={application.applicationId}
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2"
                >
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-medium">{application.name}</span>
                    <span
                      className={cn(
                        application.status === "running" && "text-status-completed",
                        application.status === "restarting" && "text-destructive",
                        application.status === "stopped" && "text-muted-foreground",
                      )}
                    >
                      {STATUS[application.status]}
                    </span>
                    {application.restarts > 0 && (
                      <span className="text-muted-foreground">
                        {t("dev.restarts", { count: application.restarts })}
                      </span>
                    )}
                    {application.stoppedFor === "memory" && (
                      <span className="text-destructive">{t("dev.overMemory")}</span>
                    )}
                    {application.status === "running" && application.startedAt !== null && (
                      <span className="text-muted-foreground">
                        <Trans
                          t={t}
                          i18nKey="dev.started"
                          components={{ when: <Time value={application.startedAt} /> }}
                        />
                      </span>
                    )}
                  </span>
                  <Logs application={application} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {failure !== undefined && <p className="text-destructive">{failure}</p>}
    </section>
  );
}
