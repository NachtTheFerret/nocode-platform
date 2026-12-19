import { Dialog } from "@base-ui/react/dialog";
import { Popover } from "@base-ui/react/popover";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  CircleCheck,
  CirclePause,
  CircleX,
  Database,
  ListChecks,
  LoaderCircle,
  Play,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import {
  type FormEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import { useTranslation, Trans } from "react-i18next";

import {
  getListDraftsQueryKey,
  getListJobsQueryKey,
  getReadDraftQueryKey,
  getReadRepositoryFileQueryKey,
  getReadRepositoryFilesQueryKey,
  getReadRepositoryTreeQueryKey,
  readDraft,
  readRepositoryFile,
  saveDraft,
  startChecks,
  startLockfile,
  startMigrations,
  useListDrafts,
  useListJobs,
  useReadDev,
} from "#src/api/generated/api";
import type { Job, Project } from "#src/api/generated/api.schemas";
import { blockingMigration, RemoveMigrationsDialog } from "#src/components/blocking-migrations";
import { Loading } from "#src/components/load-state";
import { badgeClassName, type Tone } from "#src/components/project-status";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Time } from "#src/components/time";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Input } from "#src/components/ui/input";
import { PopoverPopup, PopoverRoot } from "#src/components/ui/menu";
import { Select } from "#src/components/ui/select";
import { textLink } from "#src/components/ui/text-link";
import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";
import { withoutAnsi } from "#src/lib/ansi";
import { overviewLink } from "#src/lib/links";
import { withValueForRows } from "#src/lib/migration-values";
import { cn } from "#src/lib/utils";

export const STEP_NAMES = wordsOf<Job["steps"][number]["name"]>(
  [
    "checkout",
    "install",
    "checks",
    "build",
    "database",
    "migrate",
    "start",
    "generate",
    "lock",
    "commit",
  ],
  (step) => i18n.t(`checks:steps.${step}`),
);

/** A step of a job in words: what is committed is not the same for each kind of job. */
const stepName = (job: Job, step: Job["steps"][number]["name"]) =>
  job.kind === "lockfile" && step === "commit"
    ? i18n.t("checks:packages.commit")
    : STEP_NAMES[step];

const STEP_STATES = wordsOf<Job["steps"][number]["status"]>(
  ["pending", "running", "passed", "failed", "skipped"],
  (state) => i18n.t(`checks:states.${state}`),
);

/** A number of drafts, as a sentence counts them. */
const draftCount = (count: number) => i18n.t("checks:drafts", { count });

/** What the checks are at, with the drafts they took besides their commit. */
const runningText = (job: Job) =>
  job.drafts
    ? i18n.t("checks:running.withDrafts", {
        drafts: draftCount(job.drafts.count),
        step: stepAt(job),
      })
    : i18n.t("checks:running.alone", { step: stepAt(job) });

const passedText = (job: Job) =>
  job.drafts
    ? i18n.t("checks:passed.withDrafts", { drafts: draftCount(job.drafts.count) })
    : i18n.t("checks:passed.alone");

/** That the checks failed, and the step that did when one is known. */
function failedText(job: Job) {
  const step = failedStepOf(job);
  const drafts = job.drafts && draftCount(job.drafts.count);
  if (step === undefined) {
    return drafts ? i18n.t("checks:failed.withDrafts", { drafts }) : i18n.t("checks:failed.alone");
  }
  return drafts
    ? i18n.t("checks:failed.withDraftsAt", { drafts, step })
    : i18n.t("checks:failed.aloneAt", { step });
}

/** The step a job failed at, as a sentence ends with it. */
function failedStepOf(job: Job) {
  const failed = job.steps.find((step) => step.status === "failed");
  return failed && stepName(job, failed.name).toLowerCase();
}

/** A job that has not ended yet: its page reads it again. */
export const running = (job: Job | null | undefined) =>
  job?.status === "queued" || job?.status === "running";

/** The steps of a job, each with what it wrote, in a dialog. */
export function JobDialog({
  job,
  open,
  onOpenChange,
  title,
  finalFocus,
}: {
  job: Job;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  /** What takes the focus once it closes, when what opened it is gone. */
  finalFocus?: RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation(["checks", "common"]);
  return (
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      finalFocus={finalFocus}
      className="flex max-h-[min(calc(100dvh-2rem),48rem)] w-[min(calc(100vw-2rem),56rem)] max-w-none flex-col gap-3 p-5"
    >
      <Dialog.Title className="text-base font-semibold">{title}</Dialog.Title>
      <Dialog.Description className="text-sm text-muted-foreground">
        {job.commit ? (
          <Trans
            t={t}
            i18nKey={job.drafts ? "job.startedWithDrafts" : "job.started"}
            values={{
              commit: job.commit.slice(0, 7),
              drafts: job.drafts && draftCount(job.drafts.count),
            }}
            components={{
              code: <code className="font-mono" />,
              when: <Time value={job.createdAt} />,
            }}
          />
        ) : (
          t("job.waiting")
        )}
      </Dialog.Description>
      <ol className="flex min-h-0 flex-col gap-3 overflow-auto">
        {job.steps.map((step) => (
          <li key={step.name} className="flex flex-col gap-1">
            <span className="text-sm">
              <Trans
                t={t}
                i18nKey={step.exitCode ? "job.stepWithCode" : "job.step"}
                values={{
                  step: stepName(job, step.name),
                  state: STEP_STATES[step.status],
                  code: String(step.exitCode),
                }}
                components={{
                  name: <span className="font-medium" />,
                  state: (
                    <span
                      className={cn(
                        step.status === "failed" && "text-destructive",
                        step.status === "passed" && "text-status-completed",
                      )}
                    />
                  ),
                }}
              />
            </span>
            {step.output !== "" && (
              <pre className="max-h-64 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs whitespace-pre-wrap">
                {withoutAnsi(step.output)}
              </pre>
            )}
          </li>
        ))}
      </ol>
      <div className="flex justify-end">
        <Dialog.Close render={<Button variant="ghost" />}>{t("common:actions.close")}</Dialog.Close>
      </div>
    </DialogShell>
  );
}

/**
 * A badge of the header for a job of the branch, beside the state of the project and with its
 * look (the owner's ask of 2026-12-09: the explorer keeps nothing under « Changements »): an icon
 * alone when all is well, an icon and a word otherwise, the whole sentence on hover and in its
 * name. What it says in full, and what acts on it, opens under it.
 */
function JobBadge({
  tone,
  icon,
  word,
  message,
  label,
  open,
  onOpenChange,
  trigger,
  className,
  children,
}: {
  tone: Tone;
  icon: ReactNode;
  /** A word or two, shown unless all is well: the start of `message`, which names the badge. */
  word?: string | undefined;
  message: string;
  /** The name of what opens under it. */
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: RefObject<HTMLButtonElement | null>;
  className?: string;
  children: ReactNode;
}) {
  return (
    <PopoverRoot open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger
        ref={trigger}
        title={message}
        aria-label={message}
        className={badgeClassName(tone, word !== undefined)}
      >
        {icon}
        {word !== undefined && <span>{word}</span>}
      </Popover.Trigger>
      <PopoverPopup
        label={label}
        align="end"
        className={cn("flex max-w-[calc(100vw-2rem)] flex-col gap-2 p-3 text-xs", className)}
      >
        {children}
      </PopoverPopup>
    </PopoverRoot>
  );
}

/** The step a job is at, as a sentence ends with it. */
const stepAt = (job: Job) =>
  stepName(
    job,
    job.steps.find((step) => step.status === "running")?.name ?? "checkout",
  ).toLowerCase();

/**
 * The checks of the branch, the CI of the tool (ADR 0019), in the header of the editor: the
 * latest job, read again while it runs; under its badge, its state, a button to run them again,
 * and its steps with what they wrote in a dialog.
 */
export function ChecksStatus({ projectId, branch }: { projectId: string; branch: string }) {
  const { t } = useTranslation(["checks", "common"]);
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
  const [shown, setShown] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [failure, setFailure] = useState<string>();
  const [starting, setStarting] = useState(false);
  const latest = jobs.data?.jobs[0];
  // The drafts of the branch, as the editor reads them (the same query): « Vérifier » checks them
  // with the commit (the owner, 2026-12-13), and a result says when they changed since.
  const drafts = useListDrafts(projectId, { branch }, { query: { staleTime: 10_000 } });
  const now = drafts.data?.drafts;
  const takes =
    now === undefined
      ? undefined
      : now.length === 0
        ? t("takes.commit")
        : t("takes.drafts", { drafts: draftCount(now.length) });
  const savedAt = Math.max(0, ...(now ?? []).map((draft) => Date.parse(draft.updatedAt)));
  const changed =
    latest?.drafts === undefined
      ? now !== undefined && now.length > 0
      : now !== undefined &&
        (now.length !== latest.drafts.count || savedAt > Date.parse(latest.drafts.savedAt));
  const hint =
    takes === undefined || running(latest)
      ? undefined
      : latest === undefined
        ? now?.length
          ? t("hint.first", { takes })
          : undefined
        : !changed
          ? undefined
          : latest.drafts === undefined
            ? t("hint.commitOnly", { takes })
            : t("hint.changed", { takes });

  const run = async () => {
    setFailure(undefined);
    setStarting(true);
    try {
      await startChecks(projectId, { branch, drafts: true });
      await queryClient.invalidateQueries({
        queryKey: getListJobsQueryKey(projectId, { branch }),
      });
    } catch (error) {
      setFailure(repositoryRefusal(error));
    } finally {
      setStarting(false);
    }
  };

  // The jobs first: a later read that fails keeps them. Without them, reading or failed is not
  // « none ».
  const badge: { tone: Tone; icon: ReactNode; word?: string; message: string } =
    jobs.data === undefined
      ? jobs.isPending
        ? {
            tone: "neutral",
            icon: <LoaderCircle aria-hidden className="animate-spin" />,
            message: t("loading"),
          }
        : {
            tone: "warning",
            icon: <TriangleAlert aria-hidden />,
            word: t("unreadable"),
            message: t("common:labelled", {
              label: t("unreadable"),
              text: repositoryRefusal(jobs.error),
            }),
          }
      : latest === undefined
        ? {
            tone: "neutral",
            icon: <ListChecks aria-hidden />,
            word: t("unchecked.word"),
            message: t("unchecked.message"),
          }
        : running(latest)
          ? {
              tone: "neutral",
              icon: <LoaderCircle aria-hidden className="animate-spin" />,
              word: t("running.word"),
              message: runningText(latest),
            }
          : latest.status === "passed"
            ? {
                tone: "ok",
                icon: <ListChecks aria-hidden />,
                message: passedText(latest),
              }
            : {
                tone: "danger",
                icon: <CircleX aria-hidden />,
                word: t("failed.alone"),
                message: failedText(latest),
              };
  return (
    <>
      <JobBadge
        {...badge}
        label={t("ofBranch", { branch })}
        open={shown}
        onOpenChange={setShown}
        trigger={trigger}
        className="w-80"
      >
        {jobs.data === undefined ? (
          jobs.isPending ? (
            <Loading>{t("loading")}</Loading>
          ) : (
            <>
              <p className="text-destructive">
                {t("loadFailed")} {repositoryRefusal(jobs.error)}
              </p>
              <div className="flex gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-1.5 text-xs"
                  onClick={() => void jobs.refetch()}
                >
                  <RefreshCw aria-hidden /> {t("common:actions.retry")}
                </Button>
              </div>
            </>
          )
        ) : (
          <>
            <div className="flex items-center gap-1.5">
              {latest === undefined ? (
                <span className="text-muted-foreground">{t("none")}</span>
              ) : running(latest) ? (
                <>
                  <LoaderCircle
                    aria-hidden
                    className="size-3.5 animate-spin text-muted-foreground"
                  />
                  <span>{runningText(latest)}</span>
                </>
              ) : latest.status === "passed" ? (
                <>
                  <CircleCheck aria-hidden className="size-3.5 text-status-completed" />
                  <span>
                    {passedText(latest)} <Time value={latest.endedAt} />
                  </span>
                </>
              ) : (
                <>
                  <CircleX aria-hidden className="size-3.5 text-destructive" />
                  <span>{failedText(latest)}</span>
                </>
              )}
            </div>
            {hint !== undefined && <p className="text-muted-foreground">{hint}</p>}
            <div className="flex gap-1">
              {latest !== undefined && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-1.5 text-xs"
                  onClick={() => {
                    setShown(false);
                    setOpen(true);
                  }}
                >
                  {t("details")}
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-1.5 text-xs"
                disabled={starting || running(latest)}
                onClick={() => void run()}
              >
                <Play aria-hidden /> {latest === undefined ? t("check") : t("runAgain")}
              </Button>
            </div>
            {failure !== undefined && <p className="text-destructive">{failure}</p>}
          </>
        )}
      </JobBadge>
      {/* Said as it runs, the popover closed too, as the line in the explorer said it. */}
      {latest !== undefined && running(latest) && (
        <span role="status" className="sr-only">
          {runningText(latest)}
        </span>
      )}
      {latest !== undefined && (
        <JobDialog
          job={latest}
          open={open}
          onOpenChange={setOpen}
          finalFocus={trigger}
          title={
            <Trans
              t={t}
              i18nKey="ofCode"
              values={{ branch }}
              components={{ code: <code className="font-mono" /> }}
            />
          }
        />
      )}
    </>
  );
}

/**
 * The deploy of Dev (ADR 0020) that a commit of its branch starts, in the header of the editor
 * when it fails, and while it runs: with a file open, the checks and the migration of a commit
 * were green when its application did not start. Nothing when it passed: Dev runs the code.
 */
export function DevStatus({
  project,
  environment,
}: {
  project: Pick<Project, "id" | "slug">;
  environment: Pick<Project["environments"][number], "id" | "slug" | "name">;
}) {
  const { t } = useTranslation(["checks", "common"]);
  const dev = useReadDev(project.id, environment.id, {
    query: {
      refetchInterval: (query) => (running(query.state.data?.job) ? 2000 : 15_000),
    },
  });
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(false);
  const [removing, setRemoving] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const job = dev.data?.job ?? undefined;
  // A read that fails says nothing here: the home of the editor and the page of Dev say it.
  if (job === undefined || job.status === "passed") return null;
  const held = job.held !== undefined;
  const word = running(job)
    ? t("deploy.running", { environment: environment.name })
    : held
      ? t("deploy.held", { environment: environment.name })
      : t("deploy.failed", { environment: environment.name });
  const blocking = running(job) ? undefined : blockingMigration(job);
  const at = running(job) ? stepAt(job) : held ? t("deploy.heldWhy") : failedStepOf(job);
  const message = at === undefined ? word : t("common:labelled", { label: word, text: at });
  return (
    <>
      <JobBadge
        tone={running(job) ? "neutral" : held ? "warning" : "danger"}
        icon={
          running(job) ? (
            <LoaderCircle aria-hidden className="animate-spin" />
          ) : held ? (
            <CirclePause aria-hidden />
          ) : (
            <CircleX aria-hidden />
          )
        }
        word={word}
        message={message}
        label={t("deploy.of", { environment: environment.name })}
        open={shown}
        onOpenChange={setShown}
        trigger={trigger}
        className="w-80"
      >
        <p>
          {message}.
          {!running(job) &&
            dev.data?.commit != null &&
            ` ${t("deploy.codeBefore", { environment: environment.name })}`}
          {held && ` ${t("deploy.heldUntil")}`}
        </p>
        {blocking !== undefined && (
          <>
            <p className="text-muted-foreground">
              <Trans
                t={t}
                i18nKey="blocking.why"
                values={{ name: blocking, environment: environment.name }}
                components={{ code: <code className="font-mono break-all" /> }}
              />
            </p>
            <div>
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={() => {
                  setShown(false);
                  setRemoving(true);
                }}
              >
                {t("blocking.open")}
              </Button>
            </div>
          </>
        )}
        <div className="flex items-center gap-1">
          {/* Held, it ran no step: what there is to do is in the badge of the migration. */}
          {!held && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-xs"
              onClick={() => {
                setShown(false);
                setOpen(true);
              }}
            >
              {t("details")}
            </Button>
          )}
          <Link
            {...overviewLink({ project: project.slug, environment: environment.slug })}
            className={cn("px-1.5", textLink)}
          >
            {t("open", { name: environment.name })}
          </Link>
        </div>
      </JobBadge>
      <JobDialog
        job={job}
        open={open}
        onOpenChange={setOpen}
        finalFocus={trigger}
        title={
          <Trans
            t={t}
            i18nKey="deploy.ofCode"
            values={{ branch: job.branch }}
            components={{ code: <code className="font-mono" /> }}
          />
        }
      />
      <RemoveMigrationsDialog
        projectId={project.id}
        branch={job.branch}
        environment={environment}
        open={removing}
        onOpenChange={setRemoving}
        finalFocus={trigger}
      />
    </>
  );
}

/** The things of a schema drizzle-kit names, as a sentence names them. */
const SCHEMA_THINGS = [
  "table",
  "column",
  "default",
  "enum",
  "view",
  "index",
  "sequence",
  "schema",
  "role",
  "policy",
  "check",
  "unique",
  "primary_key",
  "foreign key",
] as const;

/** « la colonne orders.total », or the kind as drizzle-kit writes it when it is not one of these. */
function thingNamed(kind: string, name: string) {
  const known = SCHEMA_THINGS.find((thing) => thing === kind);
  return known === undefined ? `${kind} ${name}` : i18n.t(`checks:things.${known}`, { name });
}

/** A thing of the schema as a sentence names it: its table and its name, the schema if not public. */
const schemaName = (entity: string[]) => entity.join(".").replace(/^public\./, "");

const thingOf = (kind: string, entity: string[]) => thingNamed(kind, schemaName(entity));

type MigrationQuestion = NonNullable<Job["questions"]>[number];
type MigrationHint = NonNullable<Job["hints"]>[number];

/** The answer « new »; the others are the thing gone it renames, as JSON. */
const NEW = "new";

/**
 * The questions drizzle-kit left, answered here as its prompt would be on a developer's machine:
 * for each new table or column, the one gone it renames, or none. The migration is then written
 * again with these answers, those of the migration before them included: drizzle-kit may ask
 * again of what a renamed table holds.
 */
function MigrationAnswers({
  projectId,
  branch,
  job,
}: {
  projectId: string;
  branch: string;
  job: Job;
}) {
  const { t } = useTranslation("checks");
  const questions = job.questions ?? [];
  const queryClient = useQueryClient();
  const id = useId();
  const [answers, setAnswers] = useState<string[]>(() => questions.map(() => ""));
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();

  // A thing gone is renamed once at most: the answer that took it, the others do not offer it.
  const taken = new Set(answers.filter((answer) => answer !== "" && answer !== NEW));
  // The things gone that no answer takes: the migration drops them, and what they hold.
  const gone = new Map(
    questions.flatMap((question) =>
      question.from.map((entity) => [JSON.stringify(entity), thingOf(question.kind, entity)]),
    ),
  );
  const dropped = [...gone].filter(([key]) => !taken.has(key)).map(([, thing]) => thing);
  const answered = answers.every((answer) => answer !== "");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFailure(undefined);
    if (!answered) {
      setFailure(t("answers.missing"));
      return;
    }
    const hints: MigrationHint[] = [
      ...(job.hints ?? []),
      ...questions.map((question, index): MigrationHint =>
        answers[index] === NEW
          ? { type: "create", kind: question.kind, entity: question.entity }
          : {
              type: "rename",
              kind: question.kind,
              from: JSON.parse(answers[index]!) as string[],
              to: question.entity,
            },
      ),
    ];
    setSending(true);
    try {
      await startMigrations(projectId, { branch, hints });
      // Its job, and the checks that follow it.
      await queryClient.invalidateQueries({ queryKey: getListJobsQueryKey(projectId) });
    } catch (error) {
      setFailure(t("answers.notStarted", { why: repositoryRefusal(error) }));
    } finally {
      setSending(false);
    }
  };

  return (
    <form
      noValidate
      aria-label={t("answers.label")}
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-2"
    >
      <p className="text-muted-foreground">{t("answers.hint")}</p>
      {questions.map((question: MigrationQuestion, index) => (
        <div key={JSON.stringify(question.entity)} className="flex flex-col gap-1">
          <label htmlFor={`${id}-${index}`}>{thingOf(question.kind, question.entity)}</label>
          <Select
            id={`${id}-${index}`}
            value={answers[index]}
            className="h-7 text-xs md:text-xs"
            onChange={(changed) => {
              const value = changed.target.value;
              setAnswers((current) => current.map((answer, at) => (at === index ? value : answer)));
            }}
          >
            <option value="" disabled>
              {t("answers.choose")}
            </option>
            {question.from.map((entity) => {
              const value = JSON.stringify(entity);
              return (
                <option
                  key={value}
                  value={value}
                  disabled={taken.has(value) && answers[index] !== value}
                >
                  {t("answers.rename", {
                    name: question.kind === "column" ? entity.at(-1) : schemaName(entity),
                  })}
                </option>
              );
            })}
            <option value={NEW}>{t("answers.add")}</option>
          </Select>
        </div>
      ))}
      {answered && dropped.length > 0 && (
        <p role="note" className="text-muted-foreground">
          {t("answers.dropped", { things: dropped.join(", ") })}
        </p>
      )}
      {failure !== undefined && (
        <p role="alert" className="text-destructive">
          {failure}
        </p>
      )}
      <div>
        <Button type="submit" size="sm" className="h-7 text-xs" disabled={sending}>
          {sending ? t("answers.starting") : t("answers.write")}
        </Button>
      </div>
    </form>
  );
}

/**
 * What drizzle-kit could not tell a rename from, when it stopped for want of an answer: each
 * `Rename or create  —  column  public.shipments.shipper` of its report, said in words. Told by
 * the report, not by its code: drizzle-kit ends with 2, but pnpm, which runs it in its package
 * (`--filter`), ends with 1 whatever the code. Undefined when the job did not stop for that.
 */
export function migrationRefusal(job: Job) {
  const generate = job.steps.find((step) => step.name === "generate");
  if (generate?.status !== "failed" || !/^missing_hints: \d+ unresolved/m.test(generate.output)) {
    return undefined;
  }
  return [...generate.output.matchAll(/Rename or create\s+\S+\s+(.+?)\s{2,}(\S+)/g)].map(
    ([, kind, entity]) => thingNamed(kind!, schemaName([entity!])),
  );
}

/**
 * Whether drizzle-kit stopped on two migrations that follow the same one and touch the same thing,
 * as merging two branches leaves them: it then writes no migration at all, until their history is
 * put in a row (test of 2026-12-15, L1).
 */
export function migrationConflict(job: Job) {
  const generate = job.steps.find((step) => step.name === "generate");
  return generate?.status === "failed" && /Conflicting migrations detected/.test(generate.output);
}

/**
 * The lockfile of the branch, which the tool writes and commits after a commit that changed a
 * package.json, in the header of the editor while it is written and when it could not be: until it
 * is, every install refuses the branch, its checks and Dev with it, and what they say of it sends
 * to a terminal. Nothing once it is written.
 */
export function LockfileStatus({ projectId, branch }: { projectId: string; branch: string }) {
  const { t } = useTranslation("checks");
  const jobs = useListJobs(
    projectId,
    { branch, kind: "lockfile" },
    {
      query: {
        refetchInterval: (query) => (running(query.state.data?.jobs[0]) ? 2000 : false),
      },
    },
  );
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState<string>();
  const latest = jobs.data?.jobs[0];
  // A lockfile written commits it: the explorer and the files open read the branch again, as
  // they keep a read 30 s and showed pnpm-lock.yaml only once the page was reloaded (#459). The
  // first one seen changes nothing: it was there when they were read.
  const read = jobs.data !== undefined;
  const written = latest?.status === "passed" ? latest.id : undefined;
  // Null until the jobs are first read.
  const seen = useRef<string | undefined | null>(null);
  useEffect(() => {
    if (!read || written === seen.current) return;
    const first = seen.current === null;
    seen.current = written;
    if (first || written === undefined) return;
    for (const key of [
      getReadRepositoryTreeQueryKey(projectId),
      getReadRepositoryFilesQueryKey(projectId),
      getReadRepositoryFileQueryKey(projectId),
    ]) {
      void queryClient.invalidateQueries({ queryKey: key });
    }
  }, [read, written, queryClient, projectId]);
  // A read that fails says nothing: the checks beside read the same route, and say it.
  if (latest === undefined || latest.status === "passed") return null;

  const runAgain = async () => {
    setFailure(undefined);
    setStarting(true);
    try {
      await startLockfile(projectId, { branch });
      await queryClient.invalidateQueries({ queryKey: getListJobsQueryKey(projectId) });
    } catch (error) {
      setFailure(repositoryRefusal(error));
    } finally {
      setStarting(false);
    }
  };
  const busy = running(latest);
  const message = busy ? t("packages.runningAt", { step: stepAt(latest) }) : t("packages.outdated");
  return (
    <>
      <JobBadge
        tone={busy ? "neutral" : "danger"}
        icon={
          busy ? <LoaderCircle aria-hidden className="animate-spin" /> : <CircleX aria-hidden />
        }
        word={busy ? t("packages.running") : t("packages.failed")}
        message={message}
        label={t("packages.ofBranch", { branch })}
        open={shown}
        onOpenChange={setShown}
        trigger={trigger}
        className="w-80"
      >
        <p>{message}</p>
        {!busy && <p className="text-muted-foreground">{t("packages.why")}</p>}
        <div className="flex gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-xs"
            aria-label={t("packages.details")}
            onClick={() => {
              setShown(false);
              setOpen(true);
            }}
          >
            {t("details")}
          </Button>
          {!busy && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-xs"
              aria-label={t("packages.runAgain")}
              disabled={starting}
              onClick={() => void runAgain()}
            >
              <Play aria-hidden /> {t("runAgain")}
            </Button>
          )}
        </div>
        {failure !== undefined && <p className="text-destructive">{failure}</p>}
      </JobBadge>
      {busy && (
        <span role="status" className="sr-only">
          {message}
        </span>
      )}
      <JobDialog
        job={latest}
        open={open}
        onOpenChange={setOpen}
        finalFocus={trigger}
        title={
          <Trans
            t={t}
            i18nKey="packages.ofCode"
            values={{ branch }}
            components={{ code: <code className="font-mono" /> }}
          />
        }
      />
    </>
  );
}

/**
 * The latest job of migrations of a list, the latest first. One that failed, whose migration a merge
 * or a push brought since, reads as one that had nothing to write.
 */
function latestMigration(jobs: { jobs: Job[] } | undefined): Job | undefined {
  const latest = jobs?.jobs.find((job) => job.kind === "migrations");
  return latest?.settled ? { ...latest, status: "passed", steps: [], questions: [] } : latest;
}

type MigrationWarning = NonNullable<Job["warnings"]>[number];

/** What a statement of the migration may do to the rows already there, as the list says it. */
export const WARNING_TEXT: Record<
  MigrationWarning["kind"],
  (table: string, constraint?: string) => string
> = {
  not_null_without_default: (table) => i18n.t("checks:warnings.notNullWithoutDefault", { table }),
  set_not_null: (table) => i18n.t("checks:warnings.setNotNull", { table }),
  type_change: () => i18n.t("checks:warnings.typeChange"),
  drop_column: () => i18n.t("checks:warnings.dropColumn"),
  drop_table: () => i18n.t("checks:warnings.dropTable"),
  // A constraint of a column, written from its popover (J23).
  add_check: (table, constraint) => i18n.t("checks:warnings.addCheck", { table, constraint }),
  add_unique: (table) => i18n.t("checks:warnings.addUnique", { table }),
};

/**
 * A value for the rows already there of a column the migration adds NOT NULL without a default,
 * as the owner asked (test of 2026-12-14, J33): written in the migration as a draft, over the
 * draft of it if there is one, then opened, to commit. Postgres casts it to the column's type.
 */
function RowsValue({
  projectId,
  branch,
  warning,
  onOpen,
}: {
  projectId: string;
  branch: string;
  warning: MigrationWarning & { column: string };
  onOpen?: (path: string) => void;
}) {
  const { t } = useTranslation("checks");
  const queryClient = useQueryClient();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [writing, setWriting] = useState(false);
  const [failure, setFailure] = useState<string>();
  const name = `${warning.table}.${warning.column}`;

  const write = async (event: FormEvent) => {
    event.preventDefault();
    setFailure(undefined);
    setWriting(true);
    try {
      const params = { branch, path: warning.path };
      // The draft of the migration first, never written over: the file of the branch without one.
      const draft = await readDraft(projectId, params).catch(
        (error: Error & { status?: number }) => {
          if (error.status === 404) return undefined;
          throw error;
        },
      );
      const file = draft ? undefined : await readRepositoryFile(projectId, params);
      const content = draft ? draft.content : (file?.content ?? null);
      const written =
        content === null
          ? undefined
          : withValueForRows(content, warning.table, warning.column, value);
      if (written === undefined) {
        setFailure(t("rows.statementGone"));
        return;
      }
      const saved = await saveDraft(projectId, {
        branch,
        path: warning.path,
        content: written,
        base: draft ? draft.base : file!.commit,
        baseSha: draft ? draft.baseSha : file!.sha,
        previous: draft ? draft.updatedAt : null,
      });
      queryClient.setQueryData(getReadDraftQueryKey(projectId, params), saved);
      await queryClient.invalidateQueries({
        queryKey: getListDraftsQueryKey(projectId, { branch }),
      });
      onOpen?.(warning.path);
    } catch (error) {
      setFailure(repositoryRefusal(error));
    } finally {
      setWriting(false);
    }
  };

  if (!open) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className="h-6 self-start px-1.5 text-xs"
        aria-label={t("rows.giveTo", { name })}
        onClick={() => setOpen(true)}
      >
        {t("rows.give")}
      </Button>
    );
  }
  return (
    <form className="flex flex-col gap-1" onSubmit={(event) => void write(event)}>
      <label htmlFor={id}>
        <Trans
          t={t}
          i18nKey="rows.value"
          values={{ name }}
          components={{ code: <code className="font-mono" /> }}
        />
      </label>
      <div className="flex gap-1">
        <Input
          id={id}
          value={value}
          autoFocus
          className="h-7 flex-1 text-xs"
          onChange={(event) => setValue(event.target.value)}
        />
        <Button type="submit" size="sm" className="h-7 text-xs" disabled={value === "" || writing}>
          {t("rows.write")}
        </Button>
      </div>
      <p className="text-muted-foreground">{t("rows.hint")}</p>
      {failure !== undefined && <p className="text-destructive">{failure}</p>}
    </form>
  );
}

/**
 * What the migration the tool committed may do to the rows already there, which drizzle-kit does
 * not say when it writes it (test of 2026-12-14, J33): a list, and the file to open, once per file.
 */
function MigrationWarnings({
  projectId,
  branch,
  warnings,
  onOpen,
}: {
  projectId: string;
  branch: string;
  warnings: MigrationWarning[];
  onOpen?: (path: string) => void;
}) {
  const { t } = useTranslation(["checks", "common"]);
  const paths = [...new Set(warnings.map((warning) => warning.path))];
  return (
    <div className="flex flex-col gap-1">
      <p>{t("warnings.title")}</p>
      <ul className="flex list-disc flex-col gap-0.5 pl-4 text-muted-foreground">
        {warnings.map((warning) => (
          <li
            key={`${warning.path}:${warning.kind}:${warning.table}:${warning.column ?? ""}:${warning.constraint ?? ""}`}
          >
            <code className="font-mono text-foreground">
              {warning.column === undefined ? warning.table : `${warning.table}.${warning.column}`}
            </code>
            {t("common:afterLabel", {
              text: WARNING_TEXT[warning.kind](warning.table, warning.constraint),
            })}
            {warning.kind === "not_null_without_default" && warning.column !== undefined && (
              <RowsValue
                projectId={projectId}
                branch={branch}
                warning={{ ...warning, column: warning.column }}
                {...(onOpen && { onOpen })}
              />
            )}
          </li>
        ))}
      </ul>
      {onOpen &&
        paths.map((path) => (
          <div key={path} className="flex gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-xs"
              title={path}
              onClick={() => onOpen(path)}
            >
              {/* The folder names it when the commit wrote more than one. */}
              {paths.length === 1
                ? t("migration.open")
                : t("open", { name: path.split("/").at(-2) ?? path })}
            </Button>
          </div>
        ))}
    </div>
  );
}

/**
 * The latest migration of the tables of the branch, which the tool writes and commits after a
 * commit that changed them, in the header of the editor once there is one. drizzle-kit asks
 * nothing there, so a change it cannot tell a rename from is refused: its questions are answered
 * under its badge, or, when the executor could not read them, it says to write it on a
 * developer's machine.
 */
export function MigrationsStatus({
  projectId,
  branch,
  asked = false,
  onAsked,
  onOpen,
}: {
  projectId: string;
  branch: string;
  /** A link of the console leads to it: it opens as soon as it is read. */
  asked?: boolean;
  /** Told once it took that in: the address need not ask again. */
  onAsked?: () => void;
  /** Opens a file of the branch in the editor: the migration a warning is about. */
  onOpen?: (path: string) => void;
}) {
  const { t } = useTranslation("checks");
  const jobs = useListJobs(
    projectId,
    { branch, kind: "migrations" },
    {
      query: {
        refetchInterval: (query) => (running(latestMigration(query.state.data)) ? 2000 : false),
      },
    },
  );
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(asked);
  const taken = useEffectEvent(() => onAsked?.());
  useEffect(() => {
    if (asked) taken();
  }, [asked]);
  const trigger = useRef<HTMLButtonElement>(null);
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState<string>();
  const latest = latestMigration(jobs.data);
  // Nothing before the first one. A read that fails says nothing either: the checks beside read
  // the same route of the executor, and say it.
  if (latest === undefined) return null;
  const refused = migrationRefusal(latest);
  const conflict = migrationConflict(latest);
  const questions = latest.questions ?? [];

  // Once more as it was, after a failure that was not a question: an install, the remote. After a
  // conflict, once the migrations follow one another.
  const runAgain = async () => {
    setFailure(undefined);
    setStarting(true);
    try {
      await startMigrations(projectId, { branch, ...(conflict && { repair: true }) });
      await queryClient.invalidateQueries({ queryKey: getListJobsQueryKey(projectId) });
    } catch (error) {
      setFailure(repositoryRefusal(error));
    } finally {
      setStarting(false);
    }
  };
  const failedAt = failedStepOf(latest);
  const failedMessage =
    failedAt === undefined ? t("migration.failed") : t("migration.failedAt", { step: failedAt });
  const commit = /^Commit ([0-9a-f]{7,40})/m.exec(
    latest.steps.find((step) => step.name === "commit")?.output ?? "",
  )?.[1];
  const warnings = latest.status === "passed" ? (latest.warnings ?? []) : [];
  const badge: { tone: Tone; icon: ReactNode; word?: string; message: string } = running(latest)
    ? {
        tone: "neutral",
        icon: <LoaderCircle aria-hidden className="animate-spin" />,
        word: t("migration.running"),
        message: t("migration.runningAt", { step: stepAt(latest) }),
      }
    : latest.status === "passed" && warnings.length > 0
      ? {
          tone: "warning",
          icon: <TriangleAlert aria-hidden />,
          word: t("migration.toCheck"),
          message:
            commit === undefined
              ? t("migration.committedToCheck")
              : t("migration.committedAsToCheck", { commit: commit.slice(0, 7) }),
        }
      : latest.status === "passed"
        ? {
            tone: "ok",
            icon: <Database aria-hidden />,
            message:
              commit === undefined
                ? t("migration.upToDate")
                : t("migration.committedAs", { commit: commit.slice(0, 7) }),
          }
        : refused
          ? {
              tone: "warning",
              icon: <TriangleAlert aria-hidden />,
              word: t("migration.refused"),
              message: t("migration.refusedHint"),
            }
          : conflict
            ? {
                tone: "warning",
                icon: <TriangleAlert aria-hidden />,
                word: t("migration.conflict"),
                message: t("migration.conflictHint"),
              }
            : {
                tone: "danger",
                icon: <CircleX aria-hidden />,
                word: t("migration.failed"),
                message: failedMessage,
              };
  return (
    <>
      <JobBadge
        {...badge}
        label={t("migration.ofBranch", { branch })}
        open={shown}
        onOpenChange={setShown}
        trigger={trigger}
        className="w-96"
      >
        <div className="flex items-center gap-1.5">
          {running(latest) ? (
            <>
              <LoaderCircle aria-hidden className="size-3.5 animate-spin text-muted-foreground" />
              <span>{t("migration.databaseRunningAt", { step: stepAt(latest) })}</span>
            </>
          ) : latest.status === "passed" ? (
            <>
              {warnings.length > 0 ? (
                <TriangleAlert aria-hidden className="size-3.5 text-status-waiting" />
              ) : (
                <CircleCheck aria-hidden className="size-3.5 text-status-completed" />
              )}
              <span>
                {commit === undefined ? (
                  t("migration.upToDate")
                ) : (
                  <Trans
                    t={t}
                    i18nKey="migration.committedCode"
                    values={{ commit: commit.slice(0, 7) }}
                    components={{ code: <code className="font-mono" /> }}
                  />
                )}{" "}
                {/* Settled since: when that job ended says nothing of it. */}
                {!latest.settled && <Time value={latest.endedAt} />}
              </span>
            </>
          ) : (
            <>
              {/* Refused waits for an answer, as its badge says: not a failure. */}
              {refused || conflict ? (
                <TriangleAlert aria-hidden className="size-3.5 text-status-waiting" />
              ) : (
                <CircleX aria-hidden className="size-3.5 text-destructive" />
              )}
              <span>
                {refused
                  ? t("migration.refused")
                  : conflict
                    ? t("migration.conflict")
                    : failedMessage}
              </span>
            </>
          )}
        </div>
        {warnings.length > 0 && (
          <MigrationWarnings
            projectId={projectId}
            branch={branch}
            warnings={warnings}
            {...(onOpen && {
              onOpen: (path: string) => {
                setShown(false);
                onOpen(path);
              },
            })}
          />
        )}
        {refused &&
          (questions.length > 0 ? (
            <MigrationAnswers key={latest.id} projectId={projectId} branch={branch} job={latest} />
          ) : (
            <p className="text-muted-foreground">
              <Trans
                t={t}
                i18nKey={refused.length > 0 ? "migration.writeThese" : "migration.write"}
                values={{ things: refused.join(", ") }}
                components={{ code: <code className="font-mono" /> }}
              />
            </p>
          ))}
        {conflict && (
          <>
            <p className="text-muted-foreground">{t("migration.conflictWhy")}</p>
            <div>
              <Button
                size="sm"
                className="h-7 text-xs"
                disabled={starting}
                onClick={() => void runAgain()}
              >
                {t("migration.repair")}
              </Button>
            </div>
          </>
        )}
        <div className="flex gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-xs"
            aria-label={t("migration.details")}
            onClick={() => {
              setShown(false);
              setOpen(true);
            }}
          >
            {t("details")}
          </Button>
          {latest.status === "failed" && questions.length === 0 && !conflict && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-xs"
              aria-label={t("migration.runAgain")}
              disabled={starting}
              onClick={() => void runAgain()}
            >
              <Play aria-hidden /> {t("runAgain")}
            </Button>
          )}
        </div>
        {failure !== undefined && <p className="text-destructive">{failure}</p>}
      </JobBadge>
      {/* Said as it runs, the popover closed too, as the line in the explorer said it. */}
      {running(latest) && (
        <span role="status" className="sr-only">
          {t("migration.databaseRunningAt", { step: stepAt(latest) })}
        </span>
      )}
      <JobDialog
        job={latest}
        open={open}
        onOpenChange={setOpen}
        finalFocus={trigger}
        title={
          <Trans
            t={t}
            i18nKey="migration.onBranch"
            values={{ branch }}
            components={{ code: <code className="font-mono" /> }}
          />
        }
      />
    </>
  );
}
