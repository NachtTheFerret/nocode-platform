import { Dialog } from "@base-ui/react/dialog";
import { Popover } from "@base-ui/react/popover";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  CircleCheck,
  CircleX,
  Database,
  ListChecks,
  LoaderCircle,
  Play,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { type FormEvent, type ReactNode, type RefObject, useId, useRef, useState } from "react";

import {
  getListDraftsQueryKey,
  getListJobsQueryKey,
  getReadDraftQueryKey,
  readDraft,
  readRepositoryFile,
  saveDraft,
  startChecks,
  startMigrations,
  useListDrafts,
  useListJobs,
  useReadDev,
} from "#src/api/generated/api";
import type { Job, Project } from "#src/api/generated/api.schemas";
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
import { withoutAnsi } from "#src/lib/ansi";
import { overviewLink } from "#src/lib/links";
import { withValueForRows } from "#src/lib/migration-values";
import { cn } from "#src/lib/utils";

export const STEP_NAMES: Record<Job["steps"][number]["name"], string> = {
  checkout: "Récupération du code",
  install: "Installation (pnpm install)",
  checks: "Vérifications (types, lint)",
  build: "Construction",
  database: "Base et Valkey",
  migrate: "Migrations de la base",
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

/** A number of drafts, as a sentence counts them. */
const draftCount = (count: number) => (count === 1 ? "1 brouillon" : `${count} brouillons`);

/** What a job checked besides its commit: its drafts, said after its state. */
const withDrafts = (job: Job) => (job.drafts ? ` avec ${draftCount(job.drafts.count)}` : "");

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
          <>
            Commit <code className="font-mono">{job.commit.slice(0, 7)}</code>
            {withDrafts(job)}, lancé <Time value={job.createdAt} />.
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
                {withoutAnsi(step.output)}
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
  STEP_NAMES[job.steps.find((step) => step.status === "running")?.name ?? "checkout"].toLowerCase();

/**
 * The checks of the branch, the CI of the tool (ADR 0019), in the header of the editor: the
 * latest job, read again while it runs; under its badge, its state, a button to run them again,
 * and its steps with what they wrote in a dialog.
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
        ? "le commit seul"
        : `le commit et ${draftCount(now.length)}`;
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
          ? `« Vérifier » prend ${takes}.`
          : undefined
        : !changed
          ? undefined
          : latest.drafts === undefined
            ? `Ce résultat est celui du commit seul : « Relancer » prend ${takes}.`
            : `Les brouillons ont changé depuis : « Relancer » prend ${takes}.`;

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

  const failedStep = latest?.steps.find((step) => step.status === "failed");
  // The jobs first: a later read that fails keeps them. Without them, reading or failed is not
  // « none ».
  const badge: { tone: Tone; icon: ReactNode; word?: string; message: string } =
    jobs.data === undefined
      ? jobs.isPending
        ? {
            tone: "neutral",
            icon: <LoaderCircle aria-hidden className="animate-spin" />,
            message: "Lecture des vérifications…",
          }
        : {
            tone: "warning",
            icon: <TriangleAlert aria-hidden />,
            word: "Vérifications illisibles",
            message: `Vérifications illisibles : ${repositoryRefusal(jobs.error)}`,
          }
      : latest === undefined
        ? {
            tone: "neutral",
            icon: <ListChecks aria-hidden />,
            word: "Non vérifiée",
            message: "Non vérifiée : aucune vérification sur cette branche.",
          }
        : running(latest)
          ? {
              tone: "neutral",
              icon: <LoaderCircle aria-hidden className="animate-spin" />,
              word: "Vérifications en cours",
              message: `Vérifications en cours${withDrafts(latest)} : ${stepAt(latest)}`,
            }
          : latest.status === "passed"
            ? {
                tone: "ok",
                icon: <ListChecks aria-hidden />,
                message: `Vérifications réussies${withDrafts(latest)}`,
              }
            : {
                tone: "danger",
                icon: <CircleX aria-hidden />,
                word: "Vérifications en échec",
                message: `Vérifications en échec${withDrafts(latest)}${failedStep ? ` : ${STEP_NAMES[failedStep.name].toLowerCase()}` : ""}`,
              };
  return (
    <>
      <JobBadge
        {...badge}
        label={`Vérifications de la branche ${branch}`}
        open={shown}
        onOpenChange={setShown}
        trigger={trigger}
        className="w-80"
      >
        {jobs.data === undefined ? (
          jobs.isPending ? (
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
          )
        ) : (
          <>
            <div className="flex items-center gap-1.5">
              {latest === undefined ? (
                <span className="text-muted-foreground">
                  Aucune vérification sur cette branche.
                </span>
              ) : running(latest) ? (
                <>
                  <LoaderCircle
                    aria-hidden
                    className="size-3.5 animate-spin text-muted-foreground"
                  />
                  <span>
                    Vérifications en cours{withDrafts(latest)} : {stepAt(latest)}
                  </span>
                </>
              ) : latest.status === "passed" ? (
                <>
                  <CircleCheck aria-hidden className="size-3.5 text-status-completed" />
                  <span>
                    Vérifications réussies{withDrafts(latest)} <Time value={latest.endedAt} />
                  </span>
                </>
              ) : (
                <>
                  <CircleX aria-hidden className="size-3.5 text-destructive" />
                  <span>
                    Vérifications en échec{withDrafts(latest)}
                    {failedStep ? ` : ${STEP_NAMES[failedStep.name].toLowerCase()}` : ""}
                  </span>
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
          </>
        )}
      </JobBadge>
      {/* Said as it runs, the popover closed too, as the line in the explorer said it. */}
      {latest !== undefined && running(latest) && (
        <span role="status" className="sr-only">
          Vérifications en cours{withDrafts(latest)} : {stepAt(latest)}
        </span>
      )}
      {latest !== undefined && (
        <JobDialog
          job={latest}
          open={open}
          onOpenChange={setOpen}
          finalFocus={trigger}
          title={
            <>
              Vérifications de <code className="font-mono">{branch}</code>
            </>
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
  const dev = useReadDev(project.id, environment.id, {
    query: {
      refetchInterval: (query) => (running(query.state.data?.job) ? 2000 : 15_000),
    },
  });
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const job = dev.data?.job ?? undefined;
  // A read that fails says nothing here: the home of the editor and the page of Dev say it.
  if (job === undefined || job.status === "passed") return null;
  const failedStep = job.steps.find((step) => step.status === "failed");
  const message = running(job)
    ? `Déploiement de ${environment.name} en cours : ${stepAt(job)}`
    : `Déploiement de ${environment.name} en échec${failedStep ? ` : ${STEP_NAMES[failedStep.name].toLowerCase()}` : ""}`;
  return (
    <>
      <JobBadge
        tone={running(job) ? "neutral" : "danger"}
        icon={
          running(job) ? (
            <LoaderCircle aria-hidden className="animate-spin" />
          ) : (
            <CircleX aria-hidden />
          )
        }
        word={
          running(job)
            ? `Déploiement de ${environment.name} en cours`
            : `Déploiement de ${environment.name} en échec`
        }
        message={message}
        label={`Déploiement de ${environment.name}`}
        open={shown}
        onOpenChange={setShown}
        trigger={trigger}
        className="w-80"
      >
        <p>
          {message}.
          {!running(job) &&
            dev.data?.commit != null &&
            ` ${environment.name} fait tourner le code d'avant.`}
        </p>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-xs"
            onClick={() => {
              setShown(false);
              setOpen(true);
            }}
          >
            Voir le détail
          </Button>
          <Link
            {...overviewLink({ project: project.slug, environment: environment.slug })}
            className={cn("px-1.5", textLink)}
          >
            Ouvrir {environment.name}
          </Link>
        </div>
      </JobBadge>
      <JobDialog
        job={job}
        open={open}
        onOpenChange={setOpen}
        finalFocus={trigger}
        title={
          <>
            Déploiement de <code className="font-mono">{job.branch}</code>
          </>
        }
      />
    </>
  );
}

/** The things of a schema drizzle-kit names, as a sentence names them. */
const SCHEMA_THINGS: Record<string, string> = {
  table: "la table",
  column: "la colonne",
  default: "la valeur par défaut de",
  enum: "l'enum",
  view: "la vue",
  index: "l'index",
  sequence: "la séquence",
  schema: "le schéma",
  role: "le rôle",
  policy: "la politique",
  check: "la contrainte",
  unique: "la contrainte d'unicité",
  primary_key: "la clé primaire",
  "foreign key": "la clé étrangère",
};

/** A thing of the schema as a sentence names it: its table and its name, the schema if not public. */
const schemaName = (entity: string[]) => entity.join(".").replace(/^public\./, "");

const thingOf = (kind: string, entity: string[]) =>
  `${SCHEMA_THINGS[kind] ?? kind} ${schemaName(entity)}`;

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
      setFailure("Choisissez pour chacun : renommage ou ajout.");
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
      setFailure(`Rien n'est lancé : ${repositoryRefusal(error)}`);
    } finally {
      setSending(false);
    }
  };

  return (
    <form
      noValidate
      aria-label="Renommages de la migration"
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-2"
    >
      <p className="text-muted-foreground">
        drizzle-kit ne peut pas savoir si ces changements sont des renommages ou des ajouts :
        dites-le pour chacun.
      </p>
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
              Choisir…
            </option>
            {question.from.map((entity) => {
              const value = JSON.stringify(entity);
              return (
                <option
                  key={value}
                  value={value}
                  disabled={taken.has(value) && answers[index] !== value}
                >
                  Renommage de {question.kind === "column" ? entity.at(-1) : schemaName(entity)}
                </option>
              );
            })}
            <option value={NEW}>Ajout</option>
          </Select>
        </div>
      ))}
      {answered && dropped.length > 0 && (
        <p role="note" className="text-muted-foreground">
          À supprimer, données comprises : {dropped.join(", ")}.
        </p>
      )}
      {failure !== undefined && (
        <p role="alert" className="text-destructive">
          {failure}
        </p>
      )}
      <div>
        <Button type="submit" size="sm" className="h-7 text-xs" disabled={sending}>
          {sending ? "Lancement…" : "Écrire la migration"}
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
    ([, kind, entity]) => `${SCHEMA_THINGS[kind!] ?? kind} ${entity!.replace(/^public\./, "")}`,
  );
}

/** The latest job of migrations of a list, the latest first. */
const latestMigration = (jobs: { jobs: Job[] } | undefined) =>
  jobs?.jobs.find((job) => job.kind === "migrations");

type MigrationWarning = NonNullable<Job["warnings"]>[number];

/** What a statement of the migration may do to the rows already there, as the list says it. */
export const WARNING_TEXT: Record<
  MigrationWarning["kind"],
  (table: string, constraint?: string) => string
> = {
  not_null_without_default: (table) =>
    `ajoutée obligatoire, sans valeur par défaut : la migration échoue si « ${table} » a des lignes`,
  set_not_null: (table) =>
    `rendue obligatoire : la migration échoue si une ligne de « ${table} » n'en a pas`,
  type_change: () => "type changé : la migration échoue si une valeur ne se convertit pas",
  drop_column: () => "supprimée, avec ses valeurs",
  drop_table: () => "supprimée, avec ses lignes",
  // A constraint of a column, written from its popover (J23).
  add_check: (table, constraint) =>
    `règle « ${constraint} » ajoutée : la migration échoue si une ligne de « ${table} » ne la respecte pas`,
  add_unique: (table) =>
    `rendue sans doublon : la migration échoue si deux lignes de « ${table} » ont la même valeur`,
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
        setFailure(
          "La migration n'a plus cette instruction telle que drizzle-kit l'écrit : corrigez-la dans l'éditeur.",
        );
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
        aria-label={`Donner une valeur aux lignes existantes de ${name}`}
        onClick={() => setOpen(true)}
      >
        Donner une valeur aux lignes existantes
      </Button>
    );
  }
  return (
    <form className="flex flex-col gap-1" onSubmit={(event) => void write(event)}>
      <label htmlFor={id}>
        Valeur des lignes existantes de <code className="font-mono">{name}</code>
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
          Écrire dans la migration
        </Button>
      </div>
      <p className="text-muted-foreground">
        Postgres la convertit au type de la colonne : un nombre, un jour (2026-12-14), true, une
        valeur de l'enum. La migration devient un brouillon, à commiter.
      </p>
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
  const paths = [...new Set(warnings.map((warning) => warning.path))];
  return (
    <div className="flex flex-col gap-1">
      <p>Ce qu'elle peut faire aux lignes déjà là :</p>
      <ul className="flex list-disc flex-col gap-0.5 pl-4 text-muted-foreground">
        {warnings.map((warning) => (
          <li
            key={`${warning.path}:${warning.kind}:${warning.table}:${warning.column ?? ""}:${warning.constraint ?? ""}`}
          >
            <code className="font-mono text-foreground">
              {warning.column === undefined ? warning.table : `${warning.table}.${warning.column}`}
            </code>{" "}
            : {WARNING_TEXT[warning.kind](warning.table, warning.constraint)}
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
                ? "Ouvrir la migration"
                : `Ouvrir ${path.split("/").at(-2) ?? path}`}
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
  onOpen,
}: {
  projectId: string;
  branch: string;
  /** Opens a file of the branch in the editor: the migration a warning is about. */
  onOpen?: (path: string) => void;
}) {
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
  const [shown, setShown] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState<string>();
  const latest = latestMigration(jobs.data);
  // Nothing before the first one. A read that fails says nothing either: the checks beside read
  // the same route of the executor, and say it.
  if (latest === undefined) return null;
  const refused = migrationRefusal(latest);
  const questions = latest.questions ?? [];

  // Once more as it was, after a failure that was not a question: an install, the remote.
  const runAgain = async () => {
    setFailure(undefined);
    setStarting(true);
    try {
      await startMigrations(projectId, { branch });
      await queryClient.invalidateQueries({ queryKey: getListJobsQueryKey(projectId) });
    } catch (error) {
      setFailure(repositoryRefusal(error));
    } finally {
      setStarting(false);
    }
  };
  const failedStep = latest.steps.find((step) => step.status === "failed");
  const commit = /^Commit ([0-9a-f]{7,40})/m.exec(
    latest.steps.find((step) => step.name === "commit")?.output ?? "",
  )?.[1];
  const warnings = latest.status === "passed" ? (latest.warnings ?? []) : [];
  const badge: { tone: Tone; icon: ReactNode; word?: string; message: string } = running(latest)
    ? {
        tone: "neutral",
        icon: <LoaderCircle aria-hidden className="animate-spin" />,
        word: "Migration en cours",
        message: `Migration en cours : ${stepAt(latest)}`,
      }
    : latest.status === "passed" && warnings.length > 0
      ? {
          tone: "warning",
          icon: <TriangleAlert aria-hidden />,
          word: "Migration à vérifier",
          message: `Migration de la base commitée${commit === undefined ? "" : ` : ${commit.slice(0, 7)}`}, à vérifier`,
        }
      : latest.status === "passed"
        ? {
            tone: "ok",
            icon: <Database aria-hidden />,
            message:
              commit === undefined
                ? "Base à jour : aucune migration à écrire"
                : `Migration de la base commitée : ${commit.slice(0, 7)}`,
          }
        : refused
          ? {
              tone: "warning",
              icon: <TriangleAlert aria-hidden />,
              word: "Migration refusée",
              message: "Migration refusée : renommages ou ajouts à préciser",
            }
          : {
              tone: "danger",
              icon: <CircleX aria-hidden />,
              word: "Migration en échec",
              message: `Migration en échec${failedStep ? ` : ${STEP_NAMES[failedStep.name].toLowerCase()}` : ""}`,
            };
  return (
    <>
      <JobBadge
        {...badge}
        label={`Migration de la branche ${branch}`}
        open={shown}
        onOpenChange={setShown}
        trigger={trigger}
        className="w-96"
      >
        <div className="flex items-center gap-1.5">
          {running(latest) ? (
            <>
              <LoaderCircle aria-hidden className="size-3.5 animate-spin text-muted-foreground" />
              <span>Migration de la base en cours : {stepAt(latest)}</span>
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
                  "Base à jour : aucune migration à écrire"
                ) : (
                  <>
                    Migration de la base commitée :{" "}
                    <code className="font-mono">{commit.slice(0, 7)}</code>
                  </>
                )}{" "}
                <Time value={latest.endedAt} />
              </span>
            </>
          ) : (
            <>
              {/* Refused waits for an answer, as its badge says: not a failure. */}
              {refused ? (
                <TriangleAlert aria-hidden className="size-3.5 text-status-waiting" />
              ) : (
                <CircleX aria-hidden className="size-3.5 text-destructive" />
              )}
              <span>
                {refused
                  ? "Migration refusée"
                  : `Migration en échec${failedStep ? ` : ${STEP_NAMES[failedStep.name].toLowerCase()}` : ""}`}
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
              drizzle-kit ne peut pas savoir si ces changements sont des renommages ou des ajouts
              {refused.length > 0 ? ` : ${refused.join(", ")}` : ""}. Écrivez cette migration sur
              votre poste (<code className="font-mono">pnpm --filter @repo/db db:generate</code>),
              puis commitez-la.
            </p>
          ))}
        <div className="flex gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-xs"
            aria-label="Voir le détail de la migration"
            onClick={() => {
              setShown(false);
              setOpen(true);
            }}
          >
            Voir le détail
          </Button>
          {latest.status === "failed" && questions.length === 0 && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-xs"
              aria-label="Relancer la migration"
              disabled={starting}
              onClick={() => void runAgain()}
            >
              <Play aria-hidden /> Relancer
            </Button>
          )}
        </div>
        {failure !== undefined && <p className="text-destructive">{failure}</p>}
      </JobBadge>
      {/* Said as it runs, the popover closed too, as the line in the explorer said it. */}
      {running(latest) && (
        <span role="status" className="sr-only">
          Migration de la base en cours : {stepAt(latest)}
        </span>
      )}
      <JobDialog
        job={latest}
        open={open}
        onOpenChange={setOpen}
        finalFocus={trigger}
        title={
          <>
            Migration de la base sur <code className="font-mono">{branch}</code>
          </>
        }
      />
    </>
  );
}
