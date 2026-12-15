import { Dialog } from "@base-ui/react/dialog";
import { useQueryClient } from "@tanstack/react-query";
import { CircleCheck, CircleX, LoaderCircle, RotateCw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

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
import { withoutAnsi } from "#src/lib/ansi";
import { cn } from "#src/lib/utils";

const STATUS: Record<DevApplication["status"], string> = {
  running: "en marche",
  restarting: "redémarre",
  stopped: "arrêtée",
};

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
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="h-7 px-2 text-xs"
        aria-label={`Journaux de ${application.name}`}
        onClick={() => setOpen(true)}
      >
        Journaux
      </Button>
      <DialogShell
        open={open}
        onOpenChange={setOpen}
        className="flex max-h-[min(calc(100dvh-2rem),48rem)] w-[min(calc(100vw-2rem),56rem)] max-w-none flex-col gap-3 p-5"
      >
        <Dialog.Title className="text-base font-semibold">
          Journaux de {application.name}
        </Dialog.Title>
        <Dialog.Description className="text-sm text-muted-foreground">
          La fin de ce qu'elle a écrit dans Dev, les dernières lignes en bas.
          {application.startedAt ? (
            <>
              {" "}
              Elle a démarré <Time value={application.startedAt} />.
            </>
          ) : null}
        </Dialog.Description>
        {application.output === "" ? (
          <p className="text-sm text-muted-foreground">Elle n'a rien écrit.</p>
        ) : (
          <pre
            ref={scrollToEnd}
            className="min-h-0 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs whitespace-pre-wrap"
          >
            {withoutAnsi(application.output)}
          </pre>
        )}
        <div className="flex justify-end">
          <Dialog.Close render={<Button variant="ghost" />}>Fermer</Dialog.Close>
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
  environmentId,
}: {
  projectId: string;
  environmentId: string;
}) {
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
      await deployDev(projectId, environmentId);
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
          Code déployé
        </h2>
        <Button
          variant="outline"
          size="sm"
          disabled={!state || starting || deploying}
          onClick={() => void deploy()}
        >
          <RotateCw aria-hidden /> Redéployer
        </Button>
      </div>

      {/* The data first: a read again that fails keeps what Dev ran, said stale. */}
      {!state ? (
        dev.isError ? (
          <LoadError onRetry={dev.refetch}>{repositoryRefusal(dev.error)}</LoadError>
        ) : (
          <Loading>Lecture de Dev…</Loading>
        )
      ) : (
        <>
          <StaleNotice query={dev} why={dev.isError ? repositoryRefusal(dev.error) : undefined}>
            Dev n'a pas pu être relu : il est montré tel qu'il était.
          </StaleNotice>
          <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <code className="font-mono">{state.branch}</code>
            {state.commit === null ? (
              <span className="text-muted-foreground">· pas encore déployé</span>
            ) : (
              <>
                <span aria-hidden>·</span>
                <code className="font-mono">{short(state.commit)}</code>
                {state.deployedAt !== null && (
                  <span className="text-muted-foreground">
                    · déployé <Time value={state.deployedAt} />
                  </span>
                )}
              </>
            )}
          </p>
          {state.head !== null && state.head !== state.commit && !deploying && (
            <p className="text-muted-foreground">
              <code className="font-mono">{state.branch}</code> a avancé depuis :{" "}
              <code className="font-mono">{short(state.head)}</code> n'est pas encore déployé.
            </p>
          )}

          {checksFailed && deployed !== null && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <CircleX aria-hidden className="size-4 text-destructive" />
              <span className="text-destructive">
                Le commit <code className="font-mono">{short(deployed)}</code> que Dev fait tourner
                a échoué à ses vérifications
                {checksStep ? ` : ${STEP_NAMES[checksStep.name].toLowerCase()}` : ""}.
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => setChecksShown(true)}
              >
                Voir les vérifications
              </Button>
              <JobDialog
                job={checksFailed}
                open={checksShown}
                onOpenChange={setChecksShown}
                title={
                  <>
                    Vérifications de <code className="font-mono">{short(deployed)}</code>
                  </>
                }
              />
            </div>
          )}

          {job !== null && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {deploying ? (
                <>
                  <LoaderCircle aria-hidden className="size-4 animate-spin text-muted-foreground" />
                  <span role="status">
                    Déploiement en cours :{" "}
                    {STEP_NAMES[runningStep?.name ?? "checkout"].toLowerCase()}
                  </span>
                </>
              ) : job.status === "passed" ? (
                <>
                  <CircleCheck aria-hidden className="size-4 text-status-completed" />
                  <span>
                    Dernier déploiement réussi <Time value={job.endedAt} />
                  </span>
                </>
              ) : (
                <>
                  <CircleX aria-hidden className="size-4 text-destructive" />
                  <span>
                    Dernier déploiement en échec
                    {failedStep ? ` : ${STEP_NAMES[failedStep.name].toLowerCase()}` : ""}.
                    {state.commit !== null && " Dev fait tourner le code d'avant."}
                  </span>
                </>
              )}
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => setDetails(true)}
              >
                Voir le détail
              </Button>
              <JobDialog
                job={job}
                open={details}
                onOpenChange={setDetails}
                title={
                  <>
                    Déploiement de <code className="font-mono">{job.branch}</code>
                  </>
                }
              />
            </div>
          )}

          {state.applications.length === 0 ? (
            <p className="text-muted-foreground">Le projet n'a pas encore d'API à faire tourner.</p>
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
                        · relancée {application.restarts} fois
                      </span>
                    )}
                    {application.status === "running" && application.startedAt !== null && (
                      <span className="text-muted-foreground">
                        · démarrée <Time value={application.startedAt} />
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
