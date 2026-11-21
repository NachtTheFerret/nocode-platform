import { Dialog } from "@base-ui/react/dialog";
import { useQueryClient } from "@tanstack/react-query";
import { CircleCheck, CircleX, LoaderCircle, Play, RefreshCw } from "lucide-react";
import { type ReactNode, useState } from "react";

import { getListJobsQueryKey, startChecks, useListJobs } from "#src/api/generated/api";
import type { Job } from "#src/api/generated/api.schemas";
import { Loading } from "#src/components/load-state";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Time } from "#src/components/time";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { cn } from "#src/lib/utils";

export const STEP_NAMES: Record<Job["steps"][number]["name"], string> = {
  checkout: "Récupération du code",
  install: "Installation (pnpm install)",
  checks: "Vérifications (types, lint)",
  build: "Construction",
  database: "Base et Valkey",
  start: "Démarrage des applications",
  generate: "Migrations (drizzle-kit)",
  commit: "Commit des migrations",
};

const STEP_STATES: Record<Job["steps"][number]["status"], string> = {
  pending: "à venir",
  running: "en cours",
  passed: "réussie",
  failed: "en échec",
  skipped: "sautée",
};

/** A job that has not ended yet: its page reads it again. */
export const running = (job: Job | null | undefined) =>
  job?.status === "queued" || job?.status === "running";

/** The steps of a job, each with what it wrote, in a dialog. */
export function JobDialog({
  job,
  open,
  onOpenChange,
  title,
}: {
  job: Job;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
}) {
  return (
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      className="flex max-h-[min(calc(100dvh-2rem),48rem)] w-[min(calc(100vw-2rem),56rem)] max-w-none flex-col gap-3 p-5"
    >
      <Dialog.Title className="text-base font-semibold">{title}</Dialog.Title>
      <Dialog.Description className="text-sm text-muted-foreground">
        {job.commit ? (
          <>
            Commit <code className="font-mono">{job.commit.slice(0, 7)}</code>, lancé{" "}
            <Time value={job.createdAt} />.
          </>
        ) : (
          "En attente du serveur d'exécution."
        )}
      </Dialog.Description>
      <ol className="flex min-h-0 flex-col gap-3 overflow-auto">
        {job.steps.map((step) => (
          <li key={step.name} className="flex flex-col gap-1">
            <span className="text-sm">
              <span className="font-medium">{STEP_NAMES[step.name]}</span> :{" "}
              <span
                className={cn(
                  step.status === "failed" && "text-destructive",
                  step.status === "passed" && "text-status-completed",
                )}
              >
                {STEP_STATES[step.status]}
              </span>
              {step.exitCode !== null && step.exitCode !== 0 && ` (code ${step.exitCode})`}
            </span>
            {step.output !== "" && (
              <pre className="max-h-64 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs whitespace-pre-wrap">
                {step.output}
              </pre>
            )}
          </li>
        ))}
      </ol>
      <div className="flex justify-end">
        <Dialog.Close render={<Button variant="ghost" />}>Fermer</Dialog.Close>
      </div>
    </DialogShell>
  );
}

/**
 * The checks of the branch, the CI of the tool (ADR 0019): the latest job, read again while it
 * runs; its steps and what they wrote in a dialog; a button to run them again.
 */
export function ChecksStatus({ projectId, branch }: { projectId: string; branch: string }) {
  const queryClient = useQueryClient();
  const jobs = useListJobs(
    projectId,
    { branch },
    {
      query: {
        refetchInterval: (query) => (running(query.state.data?.jobs[0]) ? 2000 : false),
      },
    },
  );
  const [open, setOpen] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [starting, setStarting] = useState(false);
  const latest = jobs.data?.jobs[0];

  const run = async () => {
    setFailure(undefined);
    setStarting(true);
    try {
      await startChecks(projectId, { branch });
      await queryClient.invalidateQueries({
        queryKey: getListJobsQueryKey(projectId, { branch }),
      });
    } catch (error) {
      setFailure(repositoryRefusal(error));
    } finally {
      setStarting(false);
    }
  };

  const failedStep = latest?.steps.find((step) => step.status === "failed");
  // The jobs first: a later read that fails keeps them. Without them, reading or failed is not
  // « none ».
  if (jobs.data === undefined) {
    return (
      <div className="flex flex-col gap-1 text-xs">
        {jobs.isPending ? (
          <Loading>Lecture des vérifications…</Loading>
        ) : (
          <>
            <p className="text-destructive">
              Les vérifications n'ont pas pu se lire. {repositoryRefusal(jobs.error)}
            </p>
            <div className="flex gap-1">
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-1.5 text-xs"
                onClick={() => void jobs.refetch()}
              >
                <RefreshCw aria-hidden /> Réessayer
              </Button>
            </div>
          </>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1 text-xs">
      <div className="flex items-center gap-1.5">
        {latest === undefined ? (
          <span className="text-muted-foreground">Aucune vérification sur cette branche.</span>
        ) : running(latest) ? (
          <>
            <LoaderCircle aria-hidden className="size-3.5 animate-spin text-muted-foreground" />
            <span role="status">
              Vérifications en cours :{" "}
              {STEP_NAMES[
                latest.steps.find((step) => step.status === "running")?.name ?? "checkout"
              ].toLowerCase()}
            </span>
          </>
        ) : latest.status === "passed" ? (
          <>
            <CircleCheck aria-hidden className="size-3.5 text-status-completed" />
            <span>
              Vérifications réussies <Time value={latest.endedAt} />
            </span>
          </>
        ) : (
          <>
            <CircleX aria-hidden className="size-3.5 text-destructive" />
            <span>
              Vérifications en échec
              {failedStep ? ` : ${STEP_NAMES[failedStep.name].toLowerCase()}` : ""}
            </span>
          </>
        )}
      </div>
      <div className="flex gap-1">
        {latest !== undefined && (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-xs"
            onClick={() => setOpen(true)}
          >
            Voir le détail
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-1.5 text-xs"
          disabled={starting || running(latest)}
          onClick={() => void run()}
        >
          <Play aria-hidden /> {latest === undefined ? "Vérifier" : "Relancer"}
        </Button>
      </div>
      {failure !== undefined && <p className="text-destructive">{failure}</p>}
      {latest !== undefined && (
        <JobDialog
          job={latest}
          open={open}
          onOpenChange={setOpen}
          title={
            <>
              Vérifications de <code className="font-mono">{branch}</code>
            </>
          }
        />
      )}
    </div>
  );
}
