import { Dialog } from "@base-ui/react/dialog";
import { newMergeRequestSchema, type RepositoryHost } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ExternalLink,
  FolderGit2,
  GitBranch,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  type LucideIcon,
  Plus,
} from "lucide-react";
import { type ReactNode, type RefObject, useId, useRef, useState } from "react";

import {
  closeMergeRequest,
  createMergeRequest,
  createRepositoryBranch,
  getCheckMergeRequestMigrationsQueryKey,
  getCompareMergeRequestQueryKey,
  getGetMergeRequestQueryKey,
  getGetRepositoryQueryKey,
  getListMergeRequestsQueryKey,
  getListJobsQueryKey,
  mergeMergeRequest,
  startChecks,
  useCheckMergeRequestMigrations,
  useCompareMergeRequest,
  useGetMergeRequest,
  useGetRepository,
  useListJobs,
  useListMergeRequests,
  useReadRepositoryFile,
} from "#src/api/generated/api";
import type {
  BranchComparison,
  Job,
  MergeRequest,
  MigrationCheck,
  Project,
  Repository,
} from "#src/api/generated/api.schemas";
import { DeleteBranch } from "#src/components/branch-deletion";
import { JobDialog, running, STEP_NAMES, WARNING_TEXT } from "#src/components/checks-status";
import { DiffTable } from "#src/components/diff-table";
import { LoadError, QueryState, StateBlock } from "#src/components/load-state";
import { ResolveConflicts } from "#src/components/merge-conflicts";
import { PageHeading } from "#src/components/page-heading";
import {
  HOST_NAMES,
  mergeRequestsOf,
  repositoryRefusal,
} from "#src/components/repository-settings";
import { statusClass } from "#src/components/status";
import { Time } from "#src/components/time";
import { Button, buttonVariants } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { type PageTab, PageTabs } from "#src/components/ui/page-tabs";
import { Select } from "#src/components/ui/select";
import { textLink } from "#src/components/ui/text-link";
import { diffLines } from "#src/lib/diff";
import { fieldErrors } from "#src/lib/field-errors";
import { sizeOf } from "#src/lib/format";
import { mergeRequestLink, projectEditorLink, projectSettingsLink } from "#src/lib/links";
import { setPreferences, usePreference } from "#src/lib/preferences";
import { cn } from "#src/lib/utils";

type Host = Exclude<RepositoryHost, "git">;

/** Where each host lists the merge requests of a repository, from its address. */
const HOST_REQUESTS_PATH: Record<Host, string> = {
  github: "/pulls",
  gitlab: "/-/merge_requests",
  gitea: "/pulls",
  forgejo: "/pulls",
};

/** The page of the merge requests of a repository at its host; null for an address it cannot read. */
export function hostRequestsUrl(url: string, host: Host) {
  try {
    const address = new URL(url);
    address.username = "";
    address.password = "";
    address.search = "";
    address.hash = "";
    address.pathname = `${address.pathname.replace(/\/$/, "").replace(/\.git$/, "")}${HOST_REQUESTS_PATH[host]}`;
    return address.toString();
  } catch {
    return null;
  }
}

/** The host whose requests the tool mirrors for a repository (ADR 0029): its kind and its name. */
function mirrorOf(repository: Repository | undefined) {
  const kind = repository?.remote?.host?.kind;
  return repository === undefined ||
    mergeRequestsOf(repository) !== "mirror" ||
    kind === undefined ||
    kind === "git"
    ? undefined
    : { kind, name: HOST_NAMES[kind] };
}

/** The problems of a host or a remote, which a read says as they are rather than as the tool's. */
const REMOTE_PROBLEMS = new Set([
  "host_forbidden",
  "host_refused",
  "remote_auth",
  "remote_unreachable",
  "remote_failed",
]);

/** What a failed read says: the problem of the host or of the remote, or `fallback`. */
function readFailure(error: unknown, fallback: string) {
  const problem = (error as { info?: { problem?: string } } | null)?.info?.problem;
  return problem !== undefined && REMOTE_PROBLEMS.has(problem)
    ? repositoryRefusal(error)
    : fallback;
}

/** A promotion: the branch of an environment into the branch of the next (ADR 0029). */
const PROMOTIONS = [
  ["dev", "staging"],
  ["staging", "production"],
] as const;

/** The environment `source` is promoted to, if it is the branch of one that is: its branch and name. */
export function promotionOf(project: Project, source: string) {
  for (const [from, to] of PROMOTIONS) {
    const origin = project.environments.find((environment) => environment.slug === from);
    const next = project.environments.find((environment) => environment.slug === to);
    if (origin?.branch === source && next?.branch) {
      return { target: next.branch, environment: next.name };
    }
  }
  return null;
}

/**
 * The promotion into `environment`: the branch of the environment before it (`dev` into Staging,
 * `staging` into Production) and that environment's name; null for an environment none goes into.
 */
export function promotionInto(
  project: Project,
  environment: { slug: string; branch: string | null },
) {
  const entry = PROMOTIONS.find(([, to]) => to === environment.slug);
  if (!entry || environment.branch === null) return null;
  const origin = project.environments.find((candidate) => candidate.slug === entry[0]);
  if (!origin?.branch || origin.branch === environment.branch) return null;
  return { source: origin.branch, origin };
}

const STATES: Record<MergeRequest["state"], { label: string; status: string; icon: LucideIcon }> = {
  open: { label: "Ouverte", status: "running", icon: GitPullRequest },
  merged: { label: "Fusionnée", status: "completed", icon: GitMerge },
  closed: { label: "Fermée", status: "cancelled", icon: GitPullRequestClosed },
};

function StatePill({ state }: { state: MergeRequest["state"] }) {
  const { label, status, icon: Icon } = STATES[state];
  const { text, tint } = statusClass(status);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full py-0.5 pr-2.5 pl-1.5 text-xs font-medium whitespace-nowrap",
        text,
        tint,
      )}
    >
      <Icon aria-hidden className="size-3.5" />
      {label}
    </span>
  );
}

/** Two branches, the source into the target. */
function BranchPair({ source, target }: { source: string; target: string }) {
  return (
    <span className="font-mono">
      {source} → {target}
    </span>
  );
}

const short = (sha: string) => sha.slice(0, 7);

/**
 * The merge requests of a project (ADR 0029): those the tool keeps, with no remote or a git server
 * with none of its own; or, for a host that has its own, the way there, since the tool does not
 * mirror them yet and never merges in their place.
 */
export function MergeRequests({ project }: { project: Project }) {
  const repository = useGetRepository(project.id);
  return (
    <QueryState
      query={repository}
      loading="Chargement du dépôt…"
      error="Le dépôt n'a pas pu se lire : le serveur de l'outil n'a pas répondu."
    >
      {(read) => <MergeRequestsOf project={project} repository={read} />}
    </QueryState>
  );
}

function MergeRequestsOf({ project, repository }: { project: Project; repository: Repository }) {
  if (repository.createdAt === null) {
    return (
      <StateBlock
        icon={FolderGit2}
        className="py-8"
        actions={
          <Link
            {...projectSettingsLink(project.slug, "repository")}
            className={buttonVariants({ variant: "outline" })}
          >
            Créer le dépôt
          </Link>
        }
      >
        <p>Ce projet n'a pas encore de dépôt : ses demandes de fusion viendront avec lui.</p>
      </StateBlock>
    );
  }
  return <MergeRequestList project={project} repository={repository} />;
}

function MergeRequestList({ project, repository }: { project: Project; repository: Repository }) {
  const query = useListMergeRequests(project.id);
  const [creating, setCreating] = useState(false);
  const workspace = repository.workspace;
  const mirror = mirrorOf(repository);
  const hostUrl = mirror && hostRequestsUrl(repository.remote!.url, mirror.kind);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Une demande fait entrer une branche dans une autre, après avoir montré ce qu'elle apporte.
          {mirror &&
            ` Ce sont celles de ${mirror.name}, relues à chaque ouverture : les relectures et les commentaires se font là-bas.`}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {mirror && hostUrl && (
            <a
              href={hostUrl}
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({ variant: "outline" })}
            >
              Ouvrir sur {mirror.name} <ExternalLink aria-hidden />
            </a>
          )}
          {workspace !== null && (
            <Button onClick={() => setCreating(true)}>
              <Plus aria-hidden /> Nouvelle demande
            </Button>
          )}
        </div>
      </div>
      {workspace === null && (
        <p className="text-sm">
          Le serveur d'exécution ne répond pas : les branches ne se lisent pas, et aucune demande ne
          s'ouvre pour l'instant.
        </p>
      )}
      <QueryState
        query={query}
        loading="Chargement des demandes…"
        error={readFailure(
          query.error,
          "Les demandes n'ont pas pu se lire : le serveur de l'outil n'a pas répondu.",
        )}
      >
        {({ requests }) =>
          requests.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Aucune demande de fusion pour l'instant.
            </p>
          ) : (
            <ul aria-label="Demandes de fusion" className="divide-y rounded-xl border bg-card">
              {requests.map((request) => (
                <li key={request.number} className="flex flex-col gap-1 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatePill state={request.state} />
                    <Link
                      {...mergeRequestLink(project.slug, request.number)}
                      className={cn("min-w-0 font-medium break-words", textLink)}
                    >
                      <span className="text-muted-foreground">#{request.number}</span>{" "}
                      {request.title}
                    </Link>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    <BranchPair source={request.source} target={request.target} /> · ouverte par{" "}
                    {request.author.name} <Time value={request.createdAt} />
                  </p>
                </li>
              ))}
            </ul>
          )
        }
      </QueryState>
      {workspace !== null && (
        <NewMergeRequest
          open={creating}
          onOpenChange={setCreating}
          project={project}
          workspace={workspace}
          requests={query.data?.requests ?? []}
          createsTargets={mirror === undefined}
        />
      )}
    </div>
  );
}

interface NewRequest {
  title: string;
  source: string;
  target: string;
  author: { name: string; email: string };
}

/** A pair of branches a new request starts from: a promotion's. */
type Pair = { source: string; target: string };

/** The title offered for a pair of branches: a promotion's, or none. */
function titleOf(project: Project, { source, target }: Pair) {
  const promotion = promotionOf(project, source);
  return promotion?.target === target ? `Promouvoir ${source} vers ${promotion.environment}` : "";
}

/**
 * What a new request starts with: `initial`, or the promotion of `dev` when the project has it;
 * the title of a promotion when it is one.
 */
function newRequest(
  project: Project,
  workspace: NonNullable<Repository["workspace"]>,
  author: NewRequest["author"],
  createsTargets: boolean,
  initial?: Pair,
): NewRequest {
  const names = workspace.branches.map((branch) => branch.name);
  const source = initial?.source ?? (names.includes("dev") ? "dev" : workspace.defaultBranch);
  const promotion = promotionOf(project, source);
  const offered = promotion && (createsTargets || names.includes(promotion.target));
  const target =
    initial?.target ??
    (offered ? promotion.target : undefined) ??
    (source === workspace.defaultBranch ? "" : workspace.defaultBranch);
  return { title: titleOf(project, { source, target }), source, target, author };
}

/** A failure of a dialog, with a link in it at times: said as it comes. */
function Failure({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {children}
    </p>
  );
}

/**
 * A new request, by the author kept in this browser (ADR 0020): its source among the branches,
 * its target among them or among the branches of the environments that the repository lacks,
 * which the merge makes. Not at a host: a request there needs its target.
 */
function NewMergeRequest({
  open,
  onOpenChange,
  project,
  workspace,
  requests,
  createsTargets,
  initial,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: Project;
  workspace: NonNullable<Repository["workspace"]>;
  requests: MergeRequest[];
  /** Whether a merge makes an absent target: in the tool, not at a host it mirrors. */
  createsTargets: boolean;
  /** The pair it starts from: a promotion's, from the dashboard of its environment. */
  initial?: Pair;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const savedAuthor = usePreference((preferences) => preferences.author);
  const [value, setValue] = useState(() =>
    newRequest(project, workspace, savedAuthor, createsTargets, initial),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<ReactNode>();
  const [sending, setSending] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setValue(newRequest(project, workspace, savedAuthor, createsTargets, initial));
      setErrors({});
      setFailure(undefined);
    }
  }
  const names = workspace.branches.map((branch) => branch.name);
  // The branches of the environments the repository lacks: a first promotion makes them.
  const absent = createsTargets
    ? [
        ...new Set(
          project.environments.flatMap((environment) =>
            environment.branch !== null && !names.includes(environment.branch)
              ? [environment.branch]
              : [],
          ),
        ),
      ]
    : [];
  const change = (part: Partial<NewRequest>) => setValue((previous) => ({ ...previous, ...part }));
  // The title offered follows the branches; one typed stays.
  const choose = (part: Partial<Pair>) =>
    setValue((previous) => {
      const next = { ...previous, ...part };
      return previous.title === titleOf(project, previous)
        ? { ...next, title: titleOf(project, next) }
        : next;
    });
  const error = (key: string) => errors[key];

  return (
    <DialogShell open={open} onOpenChange={onOpenChange} className="max-w-[32rem] p-5">
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={async (event) => {
          event.preventDefault();
          event.stopPropagation();
          setFailure(undefined);
          const parsed = newMergeRequestSchema.safeParse(value);
          if (!parsed.success) {
            setErrors(fieldErrors(parsed.error.issues));
            return;
          }
          setErrors({});
          setSending(true);
          // Kept for the next request or commit, whatever the server answers.
          setPreferences({ author: parsed.data.author });
          try {
            const created = await createMergeRequest(project.id, parsed.data);
            void queryClient.invalidateQueries({
              queryKey: getListMergeRequestsQueryKey(project.id),
            });
            onOpenChange(false);
            void navigate(mergeRequestLink(project.slug, created.number));
          } catch (failed) {
            const problem = (failed as { info?: { problem?: string } }).info?.problem;
            const existing = requests.find(
              (request) =>
                request.state === "open" &&
                request.source === parsed.data.source &&
                request.target === parsed.data.target,
            );
            if (problem === "merge_request_exists" && existing) {
              setFailure(
                <>
                  Une demande ouverte fait déjà entrer {existing.source} dans {existing.target} :{" "}
                  <Link {...mergeRequestLink(project.slug, existing.number)} className={textLink}>
                    #{existing.number}
                  </Link>
                  .
                </>,
              );
            } else {
              setFailure(repositoryRefusal(failed));
            }
          } finally {
            setSending(false);
            // Its host may have been recognized on the way: the pages then say whose request it is.
            void queryClient.invalidateQueries({ queryKey: getGetRepositoryQueryKey(project.id) });
          }
        }}
      >
        <Dialog.Title className="text-base font-semibold">Nouvelle demande de fusion</Dialog.Title>
        <Field data-invalid={error("title") !== undefined}>
          <FieldLabel htmlFor={`${id}-title`}>Titre</FieldLabel>
          <Input
            id={`${id}-title`}
            value={value.title}
            aria-invalid={error("title") !== undefined}
            onChange={(event) => change({ title: event.target.value })}
          />
          {error("title") !== undefined && <FieldError errors={[{ message: error("title") }]} />}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field data-invalid={error("source") !== undefined}>
            <FieldLabel htmlFor={`${id}-source`}>Source</FieldLabel>
            <Select
              id={`${id}-source`}
              value={value.source}
              className="font-mono"
              onChange={(event) => choose({ source: event.target.value })}
            >
              {names.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </Select>
            {error("source") !== undefined && (
              <FieldError errors={[{ message: error("source") }]} />
            )}
          </Field>
          <Field data-invalid={error("target") !== undefined}>
            <FieldLabel htmlFor={`${id}-target`}>Cible</FieldLabel>
            <Select
              id={`${id}-target`}
              value={value.target}
              className="font-mono"
              aria-invalid={error("target") !== undefined}
              aria-describedby={absent.includes(value.target) ? `${id}-target-hint` : undefined}
              onChange={(event) => choose({ target: event.target.value })}
            >
              {value.target === "" && <option value="">—</option>}
              {names.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
              {absent.map((name) => (
                <option key={name} value={name}>
                  {name} (à créer)
                </option>
              ))}
            </Select>
            {absent.includes(value.target) && (
              <FieldDescription id={`${id}-target-hint`}>
                La fusion crée cette branche.
              </FieldDescription>
            )}
            {error("target") !== undefined && (
              <FieldError errors={[{ message: error("target") }]} />
            )}
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field data-invalid={error("author.name") !== undefined}>
            <FieldLabel htmlFor={`${id}-name`}>Auteur</FieldLabel>
            <Input
              id={`${id}-name`}
              value={value.author.name}
              autoComplete="name"
              aria-invalid={error("author.name") !== undefined}
              onChange={(event) =>
                change({ author: { ...value.author, name: event.target.value } })
              }
            />
            {error("author.name") !== undefined && (
              <FieldError errors={[{ message: error("author.name") }]} />
            )}
          </Field>
          <Field data-invalid={error("author.email") !== undefined}>
            <FieldLabel htmlFor={`${id}-email`}>E-mail de l'auteur</FieldLabel>
            <Input
              id={`${id}-email`}
              type="email"
              value={value.author.email}
              autoComplete="email"
              aria-invalid={error("author.email") !== undefined}
              onChange={(event) =>
                change({ author: { ...value.author, email: event.target.value } })
              }
            />
            {error("author.email") !== undefined && (
              <FieldError errors={[{ message: error("author.email") }]} />
            )}
          </Field>
        </div>
        <p className="text-xs text-muted-foreground">
          La demande montre les commits, les fichiers et les migrations que la fusion apporterait,
          relus à chaque ouverture. Rien n'est fusionné avant « Fusionner ».
        </p>
        {failure !== undefined && <Failure>{failure}</Failure>}
        <div className="flex flex-wrap justify-end gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
          <Dialog.Close render={<Button variant="ghost" />} disabled={sending}>
            Annuler
          </Dialog.Close>
          <Button type="submit" disabled={sending}>
            {sending ? "Ouverture…" : "Ouvrir la demande"}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}

export const MERGE_REQUEST_TABS = ["commits", "files", "migrations", "checks"] as const;
export type MergeRequestTab = (typeof MERGE_REQUEST_TABS)[number];

/** One request: what it is, what merging it would do, and what it brings, in tabs. */
export function MergeRequestPage({
  project,
  number,
  tab,
  onTab,
}: {
  project: Project;
  /** Null for an address that names no request. */
  number: number | null;
  tab: MergeRequestTab;
  onTab: (tab: MergeRequestTab) => void;
}) {
  const query = useGetMergeRequest(project.id, number ?? 0, {
    query: { enabled: number !== null },
  });
  const missing = "Cette demande de fusion n'existe pas dans ce projet.";
  if (number === null) {
    return (
      <>
        <PageHeading>Demande de fusion</PageHeading>
        <p>{missing}</p>
      </>
    );
  }
  return query.data === undefined ? (
    <>
      <PageHeading>Demande de fusion #{number}</PageHeading>
      <QueryState
        query={query}
        loading="Chargement de la demande…"
        error={readFailure(
          query.error,
          "La demande n'a pas pu se lire : le serveur de l'outil n'a pas répondu.",
        )}
        missing={(error) =>
          (error as { info?: { problem?: string } } | null)?.info?.problem === "not_found"
            ? missing
            : undefined
        }
      >
        {() => null}
      </QueryState>
    </>
  ) : (
    <MergeRequestDetails project={project} request={query.data} tab={tab} onTab={onTab} />
  );
}

const METHODS: Record<
  NonNullable<MergeRequest["merge"]>["method"],
  (target: string, host: string) => string
> = {
  fast_forward: (target) => `${target} a avancé jusqu'à la source`,
  merge_commit: () => "un commit de fusion",
  created: (target) => `la branche ${target} a été créée à son commit`,
  // How the host merged it (a squash, a rebase…) is the host's to say.
  host: (_target, host) => `sur ${host}`,
};

function MergeRequestDetails({
  project,
  request,
  tab,
  onTab,
}: {
  project: Project;
  request: MergeRequest;
  tab: MergeRequestTab;
  onTab: (tab: MergeRequestTab) => void;
}) {
  const repository = useGetRepository(project.id);
  const hostName = mirrorOf(repository.data)?.name;
  const top = useRef<HTMLDivElement>(null);
  return (
    <>
      <div ref={top} tabIndex={-1} className="flex flex-col gap-2 outline-none">
        <PageHeading>
          {request.title}{" "}
          <span className="font-normal text-muted-foreground">#{request.number}</span>
        </PageHeading>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <StatePill state={request.state} />
          <BranchPair source={request.source} target={request.target} />
          <span className="text-muted-foreground">
            · ouverte par {request.author.name} <Time value={request.createdAt} />
          </span>
          {request.url !== undefined && (
            // Its reviews, its comments and its approvals are made there (ADR 0029).
            <a
              href={request.url}
              target="_blank"
              rel="noreferrer"
              className={cn("inline-flex items-center gap-1", textLink)}
            >
              Ouvrir sur {hostName ?? "l'hébergeur"}{" "}
              <ExternalLink aria-hidden className="size-3.5" />
            </a>
          )}
        </div>
        {request.merge !== null && (
          <p className="text-sm">
            Fusionnée par {request.merge.by.name} <Time value={request.mergedAt} /> :{" "}
            {METHODS[request.merge.method](request.target, hostName ?? "son hébergeur")} ·{" "}
            <code className="font-mono" title={request.merge.commit}>
              {short(request.merge.commit)}
            </code>
          </p>
        )}
        {request.state === "closed" && (
          <p className="text-sm text-muted-foreground">
            Fermée <Time value={request.closedAt} />, sans être fusionnée.
          </p>
        )}
      </div>
      {request.state === "open" && (
        <OpenRequest
          project={project}
          request={request}
          tab={tab}
          onTab={onTab}
          hostName={hostName}
          focusAfter={top}
        />
      )}
      {request.state === "merged" && repository.data !== undefined && (
        <div className="flex empty:hidden">
          <DeleteBranch
            project={project}
            repository={repository.data}
            branch={request.source}
            focusAfter={top}
          />
        </div>
      )}
      {/* One of a host says it there: its own merge may have made other commits. */}
      {request.state === "merged" && request.url === undefined && (
        <MergedRequest project={project} request={request} tab={tab} onTab={onTab} />
      )}
    </>
  );
}

/**
 * What a merged request brought, at the commits its branches were at: what went to Staging is
 * looked for once it is there (test of 2026-12-15, K28). Its files open on the target, which has
 * them: its source may be gone.
 */
function MergedRequest({
  project,
  request,
  tab,
  onTab,
}: {
  project: Project;
  request: MergeRequest;
  tab: MergeRequestTab;
  onTab: (tab: MergeRequestTab) => void;
}) {
  const comparison = useCompareMergeRequest(project.id, request.number);
  return (
    <QueryState
      query={comparison}
      loading="Lecture de ce que la fusion a apporté…"
      error={readFailure(
        comparison.error,
        "Ce que la fusion a apporté n'a pas pu se lire : le serveur d'exécution n'a pas répondu.",
      )}
      missing={(error) => {
        switch ((error as { info?: { problem?: string } } | null)?.info?.problem) {
          case "merge_not_kept":
            return "Cette demande a été fusionnée avant que l'outil ne garde ce qu'une fusion apporte.";
          case "not_found":
            return "Les commits de cette fusion ne sont plus dans le dépôt : son historique a été réécrit.";
          default:
            return undefined;
        }
      }}
    >
      {(compared) => (
        <PageTabs
          label="Ce que la fusion a apporté"
          // The checks are those of a source still to merge.
          value={tab === "checks" ? "commits" : tab}
          onChange={onTab}
          tabs={comparisonTabs(project, compared, request.target)}
        />
      )}
    </QueryState>
  );
}

/** What merging would do, as the executor reads the two branches now. */
const MERGE_TEXT: Record<BranchComparison["state"], string> = {
  fast_forward:
    "La cible avance jusqu'au dernier commit de la source, sans nouveau commit : elle n'a rien que la source n'ait.",
  merge:
    "Un commit de fusion réunit les deux branches : la cible a des commits que la source n'a pas.",
  absent: "La cible n'existe pas encore : la fusion la crée au dernier commit de la source.",
  conflicts:
    "Des fichiers changent des deux côtés : réglez leurs conflits ici, ou corrigez-les sur la source. Rien ne se fusionne tant qu'ils sont en conflit.",
  up_to_date: "La cible a déjà tout ce que la source apporte : rien à fusionner.",
  unrelated: "Les deux branches n'ont aucun commit en commun : elles ne se fusionnent pas.",
};

const MERGEABLE = new Set<BranchComparison["state"]>(["fast_forward", "merge", "absent"]);

function OpenRequest({
  project,
  request,
  tab,
  onTab,
  hostName,
  focusAfter,
}: {
  project: Project;
  request: MergeRequest;
  tab: MergeRequestTab;
  onTab: (tab: MergeRequestTab) => void;
  /** The name of the host the request is mirrored from, if it is. */
  hostName: string | undefined;
  /** What takes the focus when the button that had it goes. */
  focusAfter: RefObject<HTMLElement | null>;
}) {
  const comparison = useCompareMergeRequest(project.id, request.number);
  const host = hostName ?? "l'hébergeur";
  const read = comparison.data;
  const checks = useSourceChecks(project.id, request.source, read?.source.head ?? null);
  const migrations = useMigrationCheck(project, request, read);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {read !== undefined && MERGEABLE.has(read.state) ? (
          <MergeButton
            project={project}
            request={request}
            comparison={read}
            checks={checks.job}
            migrations={migrations.data}
          />
        ) : (
          <Button disabled>
            <GitMerge aria-hidden /> Fusionner
          </Button>
        )}
        <CloseButton project={project} request={request} />
      </div>
      <QueryState
        query={comparison}
        loading="Lecture des deux branches…"
        error={readFailure(
          comparison.error,
          "Les deux branches n'ont pas pu se comparer : le serveur d'exécution n'a pas répondu.",
        )}
        missing={(error) => {
          switch ((error as { info?: { problem?: string } } | null)?.info?.problem) {
            case "not_found":
              return `La branche ${request.source} n'existe plus : la demande ne peut que se fermer.`;
            case "fork_request":
              return `Cette demande vient d'un fork : ${request.source} est la branche d'un autre dépôt, que l'outil n'a pas. Relisez-la et fusionnez-la sur ${host}.`;
            default:
              return undefined;
          }
        }}
      >
        {(compared) => (
          <>
            <div className="flex flex-col gap-2 rounded-xl border bg-card p-4 text-sm">
              <p>{MERGE_TEXT[compared.state]}</p>
              {compared.conflicts.length > 0 && (
                <ul aria-label="Fichiers en conflit" className="flex list-disc flex-col pl-5">
                  {compared.conflicts.map((path) => (
                    <li key={path} className="font-mono break-all">
                      {path}
                    </li>
                  ))}
                </ul>
              )}
              {compared.state === "conflicts" && (
                <ResolveConflicts project={project} request={request} focusAfter={focusAfter} />
              )}
              {migrations.data !== undefined && (
                <FailingMigration check={migrations.data} target={request.target} />
              )}
            </div>
            <PageTabs
              label="Ce que la fusion apporte"
              value={tab}
              onChange={onTab}
              tabs={[
                ...comparisonTabs(
                  project,
                  compared,
                  compared.source.name,
                  <MigrationCheckLine query={migrations} target={request.target} />,
                ),
                {
                  value: "checks",
                  label: "Vérifications",
                  content: (
                    <SourceChecks
                      projectId={project.id}
                      branch={compared.source.name}
                      head={compared.source.head}
                      checks={checks}
                    />
                  ),
                },
              ]}
            />
          </>
        )}
      </QueryState>
    </>
  );
}

/**
 * The checks of the head of the source (ADR 0019), its commit alone: those « Vérifier » runs in the
 * editor, read again while they run. A job not read yet has no commit: the latest of those that
 * run stands for it.
 */
function useSourceChecks(projectId: string, branch: string, head: string | null) {
  const of = (jobs: Job[] | undefined) => {
    const checks = (jobs ?? []).filter((job) => job.kind === "checks" && job.drafts === undefined);
    return (
      checks.find((job) => head !== null && job.commit === head) ??
      checks.find((job) => job.commit === null && running(job))
    );
  };
  const jobs = useListJobs(
    projectId,
    { branch },
    {
      query: {
        enabled: head !== null,
        refetchInterval: (query) => (running(of(query.state.data?.jobs)) ? 2000 : false),
      },
    },
  );
  return { jobs, job: of(jobs.data?.jobs) };
}

function SourceChecks({
  projectId,
  branch,
  head,
  checks,
}: {
  projectId: string;
  branch: string;
  head: string;
  checks: ReturnType<typeof useSourceChecks>;
}) {
  const queryClient = useQueryClient();
  const [shown, setShown] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [starting, setStarting] = useState(false);
  const { jobs, job } = checks;
  if (jobs.data === undefined) {
    return (
      <QueryState
        query={jobs}
        loading="Lecture des vérifications…"
        error="Les vérifications n'ont pas pu se lire : le serveur d'exécution n'a pas répondu."
      >
        {() => null}
      </QueryState>
    );
  }
  const sha = (
    <code className="font-mono" title={head}>
      {short(head)}
    </code>
  );
  const failed = job?.steps.find((step) => step.status === "failed");
  const at = job?.steps.find((step) => step.status === "running");
  const run = async () => {
    setFailure(undefined);
    setStarting(true);
    try {
      await startChecks(projectId, { branch, drafts: false });
      await queryClient.invalidateQueries({
        queryKey: getListJobsQueryKey(projectId, { branch }),
      });
    } catch (error) {
      setFailure(repositoryRefusal(error));
    } finally {
      setStarting(false);
    }
  };
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>
        {job === undefined ? (
          <>
            Le dernier commit de {branch} ({sha}) n'a pas encore été vérifié.
          </>
        ) : running(job) ? (
          <>
            Vérification de {sha} en cours : {STEP_NAMES[at?.name ?? "checkout"].toLowerCase()}.
          </>
        ) : job.status === "passed" ? (
          <>Les vérifications passent sur {sha}.</>
        ) : (
          <>
            Les vérifications échouent sur {sha} :{" "}
            {failed ? STEP_NAMES[failed.name].toLowerCase() : "le serveur d'exécution s'est arrêté"}
            .
          </>
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        {!running(job) && (
          <Button variant="outline" size="sm" disabled={starting} onClick={() => void run()}>
            {job === undefined ? "Vérifier" : "Relancer"}
          </Button>
        )}
        {job !== undefined && (
          <Button variant="ghost" size="sm" onClick={() => setShown(true)}>
            Voir le journal
          </Button>
        )}
      </div>
      {failure !== undefined && <Failure>{failure}</Failure>}
      <p className="text-xs text-muted-foreground">
        Celles de la barre de l'éditeur (types, lint, construction), sur le commit seul : les
        brouillons n'entrent pas dans une fusion. Leurs résultats se perdent quand le serveur
        d'exécution redémarre.
      </p>
      {job !== undefined && (
        <JobDialog
          job={job}
          open={shown}
          onOpenChange={setShown}
          title={`Vérifications de ${branch}`}
        />
      )}
    </div>
  );
}

type ComparedFile = BranchComparison["files"]["items"][number];

/** A file the merge brings: opened in the editor, its changes shown under it on demand. */
function FileRow({
  project,
  compared,
  branch,
  file,
}: {
  project: Project;
  compared: BranchComparison;
  branch: string;
  file: ComparedFile;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <li className="flex flex-col gap-2 px-4 py-2 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="w-20 shrink-0 text-muted-foreground">{FILE_STATUS[file.status]}</span>{" "}
        {file.status === "deleted" ? (
          <span className="min-w-0 font-mono break-all">{file.path}</span>
        ) : (
          // Opened in the editor, as the branch has it now.
          <Link
            {...projectEditorLink(project.slug, { branch, path: file.path })}
            className={cn("min-w-0 font-mono break-all", textLink)}
          >
            {file.path}
          </Link>
        )}
        {file.from !== undefined && (
          <span className="text-muted-foreground">
            depuis <span className="font-mono break-all">{file.from}</span>
          </span>
        )}{" "}
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          aria-expanded={open}
          aria-controls={`${id}-changes`}
          onClick={() => setOpen(!open)}
        >
          {open ? "Masquer" : "Changements"}
          <span className="sr-only"> de {file.path}</span>
        </Button>
      </div>
      <div id={`${id}-changes`} hidden={!open}>
        {open && (
          <FileChanges projectId={project.id} compared={compared} branch={branch} file={file} />
        )}
      </div>
    </li>
  );
}

/**
 * What a file becomes from the commit the merge starts from (the last in common, or the target's
 * head when there is none, or nothing for an absent target: as the executor lists the files) to
 * the head of the source. Read at those commits: their text never changes, so read once.
 */
function FileChanges({
  projectId,
  compared,
  branch,
  file,
}: {
  projectId: string;
  compared: BranchComparison;
  branch: string;
  file: ComparedFile;
}) {
  const from = compared.base ?? compared.target.head;
  const readBefore = file.status !== "added" && from !== null;
  const readAfter = file.status !== "deleted";
  const before = useReadRepositoryFile(
    projectId,
    { branch, path: file.from ?? file.path, commit: from ?? undefined },
    { query: { enabled: readBefore, staleTime: Infinity } },
  );
  const after = useReadRepositoryFile(
    projectId,
    { branch, path: file.path, commit: compared.source.head },
    { query: { enabled: readAfter, staleTime: Infinity } },
  );
  const reads = [...(readBefore ? [before] : []), ...(readAfter ? [after] : [])];
  const binary = reads.find((read) => read.data?.encoding === "binary")?.data;
  const ready = reads.every((read) => read.data !== undefined);
  const beforeText = readBefore ? (before.data?.content ?? "") : "";
  const afterText = readAfter ? (after.data?.content ?? "") : "";
  // Made once per pair of texts: the React Compiler keeps it while they stay the same.
  const lines = ready && binary === undefined ? diffLines(beforeText, afterText) : undefined;
  const failed = reads.find((read) => read.data === undefined && read.isError);
  if (failed) {
    return (
      <LoadError onRetry={() => void failed.refetch()}>
        Les changements de ce fichier n'ont pas pu se lire. {repositoryRefusal(failed.error)}
      </LoadError>
    );
  }
  if (!ready) return <p className="text-muted-foreground">Lecture des changements…</p>;
  if (binary) {
    return <p>Fichier binaire ({sizeOf(binary.size)}) : ses changements ne se montrent pas ici.</p>;
  }
  if (lines === null || lines === undefined) {
    return <p>Trop de changements pour les montrer ici.</p>;
  }
  return (
    <div className="max-h-[32rem] overflow-auto rounded-lg border font-mono text-xs leading-5">
      <DiffTable
        path={file.path}
        compared={{ before: beforeText, after: afterText }}
        lines={lines}
      />
    </div>
  );
}

/** « et 12 de plus » under a list cut by the executor. */
function More({ shown, total }: { shown: number; total: number }) {
  return total > shown ? (
    <p className="text-xs text-muted-foreground">
      Et {total - shown} de plus, que la liste ne montre pas.
    </p>
  ) : null;
}

const FILE_STATUS: Record<BranchComparison["files"]["items"][number]["status"], string> = {
  added: "Ajouté",
  modified: "Modifié",
  deleted: "Supprimé",
  renamed: "Renommé",
};

/**
 * What a merge brings, or brought. `branch`: the one that has its files, where they open.
 * `migrationCheck`: what is known of its migrations, above them.
 */
function comparisonTabs(
  project: Project,
  compared: BranchComparison,
  branch: string,
  migrationCheck?: ReactNode,
): PageTab<MergeRequestTab>[] {
  return [
    {
      value: "commits",
      label: "Commits",
      count: compared.commits.total,
      content:
        compared.commits.total === 0 ? (
          <p className="text-sm text-muted-foreground">Aucun commit à apporter.</p>
        ) : (
          <>
            <ul className="flex flex-col divide-y rounded-xl border bg-card">
              {compared.commits.items.map((commit) => (
                <li key={commit.sha} className="flex flex-col gap-0.5 px-4 py-2.5 text-sm">
                  <span className="break-words">{commit.subject}</span>
                  <span className="text-xs text-muted-foreground">
                    <code className="font-mono" title={commit.sha}>
                      {short(commit.sha)}
                    </code>{" "}
                    · {commit.author.name} · <Time value={commit.date} />
                  </span>
                </li>
              ))}
            </ul>
            <More shown={compared.commits.items.length} total={compared.commits.total} />
          </>
        ),
    },
    {
      value: "files",
      label: "Fichiers",
      count: compared.files.total,
      content:
        compared.files.total === 0 ? (
          <p className="text-sm text-muted-foreground">Aucun fichier changé.</p>
        ) : (
          <>
            <ul className="flex flex-col divide-y rounded-xl border bg-card">
              {compared.files.items.map((file) => (
                <FileRow
                  key={file.path}
                  project={project}
                  compared={compared}
                  branch={branch}
                  file={file}
                />
              ))}
            </ul>
            <More shown={compared.files.items.length} total={compared.files.total} />
          </>
        ),
    },
    {
      value: "migrations",
      label: "Migrations",
      count: compared.migrations.length,
      content:
        compared.migrations.length === 0 ? (
          <p className="text-sm text-muted-foreground">Aucune migration que la cible n'ait pas.</p>
        ) : (
          <>
            {migrationCheck}
            <ul className="flex flex-col divide-y rounded-xl border bg-card">
              {compared.migrations.map((migration) => (
                <li key={migration.path} className="flex flex-col gap-1 px-4 py-2.5 text-sm">
                  <Link
                    {...projectEditorLink(project.slug, { branch, path: migration.path })}
                    className={cn("font-mono break-all", textLink)}
                  >
                    {migration.path}
                  </Link>
                  {migration.unread === true && (
                    <p className="text-muted-foreground">
                      Trop grande pour être lue : ouvrez-la avant de fusionner.
                    </p>
                  )}
                  {migration.warnings.length > 0 && <Warnings warnings={migration.warnings} />}
                  {migration.unread !== true && (
                    <MigrationSql
                      project={project}
                      compared={compared}
                      branch={branch}
                      path={migration.path}
                    />
                  )}
                </li>
              ))}
            </ul>
          </>
        ),
    },
  ];
}

/**
 * The statements of a migration, in full: what is read before promoting it. At the commit of the
 * source compared, where its text never changes.
 */
function MigrationSql({
  project,
  compared,
  branch,
  path,
}: {
  project: Project;
  compared: BranchComparison;
  branch: string;
  path: string;
}) {
  const file = useReadRepositoryFile(
    project.id,
    { branch, path, commit: compared.source.head },
    { query: { staleTime: Infinity } },
  );
  if (file.data === undefined) {
    return file.isError ? (
      <LoadError onRetry={() => void file.refetch()}>
        Le SQL de cette migration n'a pas pu se lire. {repositoryRefusal(file.error)}
      </LoadError>
    ) : (
      <p className="text-muted-foreground">Lecture du SQL…</p>
    );
  }
  return (
    <pre
      role="group"
      aria-label={`SQL de ${path}`}
      // Reached by the keyboard: a long one scrolls in its frame.
      tabIndex={0}
      className="max-h-80 overflow-auto rounded-lg border bg-muted/30 p-3 font-mono text-xs leading-5 whitespace-pre-wrap"
    >
      {file.data.content?.trimEnd()}
    </pre>
  );
}

/**
 * Whether the migrations of a request apply once merged (K29): replayed by the server on an empty
 * database, for a merge that brings some and can be made. Never the reason a merge is refused.
 */
function useMigrationCheck(project: Project, request: MergeRequest, compared?: BranchComparison) {
  return useCheckMergeRequestMigrations(project.id, request.number, {
    query: {
      enabled:
        compared !== undefined && MERGEABLE.has(compared.state) && compared.migrations.length > 0,
      // Of the two commits compared: a branch that moved is checked again.
      queryKey: [
        ...getCheckMergeRequestMigrationsQueryKey(project.id, request.number),
        compared?.source.head,
        compared?.target.head,
      ],
      // Seconds of work, and an executor with no Postgres for Dev answers the same each time.
      retry: false,
      refetchOnWindowFocus: false,
    },
  });
}

/** The migration that will not apply, if the replay found one: before the merge, and as it is made. */
function FailingMigration({ check, target }: { check: MigrationCheck; target: string }) {
  if (check.state !== "failed") return null;
  const path = <code className="font-mono break-all">{check.path}</code>;
  return check.on === "new" ? (
    <p className="text-sm text-destructive">
      La migration {path} s'applique à la base de {target}, mais pas à une base neuve, où les dates
      les rangent autrement : « {check.message} ». Corrigez-la sur la source avant de fusionner.
    </p>
  ) : (
    <p className="text-sm text-destructive">
      La migration {path} ne s'appliquera pas à la base de {target} : « {check.message} ».
      Corrigez-la sur la source avant de fusionner : le déploiement échouerait.
    </p>
  );
}

/** What the replay of the migrations of a request said, above their list. */
function MigrationCheckLine({
  query,
  target,
}: {
  query: ReturnType<typeof useMigrationCheck>;
  target: string;
}) {
  const check = query.data;
  if (check === undefined) {
    if (query.isError) {
      return (
        <p className="text-sm text-muted-foreground">
          Elles n'ont pas pu être vérifiées. {repositoryRefusal(query.error)}
        </p>
      );
    }
    return query.fetchStatus === "idle" ? null : (
      <p role="status" className="text-sm text-muted-foreground">
        Rejeu sur une base vide…
      </p>
    );
  }
  switch (check.state) {
    case "passed":
      return (
        <p className="text-sm">
          Rejouées sur une base vide après celles de {target}, elles s'appliquent toutes.
        </p>
      );
    case "unknown":
      return (
        <p className="text-sm text-muted-foreground">
          Elles n'ont pas pu être vérifiées : le rejeu s'arrête à{" "}
          <code className="font-mono break-all">{check.path}</code>, « {check.message} ».
        </p>
      );
    default:
      // A failure is said above the tabs; none to check leaves their list empty.
      return null;
  }
}

type Warning = BranchComparison["migrations"][number]["warnings"][number];

/** What a migration may do to the rows already there (J33): the words of the editor's badge. */
function Warnings({ warnings }: { warnings: Warning[] }) {
  return (
    <ul className="flex list-disc flex-col gap-0.5 pl-5 text-muted-foreground">
      {warnings.map((warning) => (
        <li
          key={`${warning.kind}:${warning.table}:${warning.column ?? ""}:${warning.constraint ?? ""}`}
        >
          <code className="font-mono text-foreground">
            {warning.column === undefined ? warning.table : `${warning.table}.${warning.column}`}
          </code>{" "}
          : {WARNING_TEXT[warning.kind](warning.table, warning.constraint)}
        </li>
      ))}
    </ul>
  );
}

/** How to type a name exactly: with its capitals, said, since the test is case-sensitive. */
function typeHint(name: string) {
  const capitals = name.match(/\p{Lu}/gu)?.length ?? 0;
  return capitals === 0
    ? `Tapez ${name}.`
    : `Tapez ${name}, avec ${capitals > 1 ? "ses majuscules" : "sa majuscule"}.`;
}

/** Why a merge was refused, and what the page did about it. */
function mergeRefusal(error: unknown) {
  switch ((error as { info?: { problem?: string } }).info?.problem) {
    case "branch_moved":
      return "Une des branches a changé depuis la lecture : la page les a relues, vérifiez avant de fusionner de nouveau.";
    case "remote_moved":
      return "La branche a changé sur le dépôt distant : l'outil l'a récupérée, et la page l'a relue. Vérifiez avant de fusionner de nouveau.";
    case "remote_refused":
      return "Le dépôt distant a refusé la branche fusionnée : rien n'est fusionné. Ses règles (un hook, une protection) disent pourquoi.";
    case "merge_conflict":
      return "Des fichiers changent des deux côtés : la fusion n'a rien écrit.";
    case "merge_request_closed":
      return "Cette demande est déjà fusionnée ou fermée : la page l'a relue.";
    case "host_refused": {
      // Merge commits not allowed, a review required…: its words, and where to change its rules.
      const said = (error as { info?: { said?: string } }).info?.said;
      return `L'hébergeur a refusé la fusion${said ? ` : « ${said} »` : ""}. Rien n'est fusionné : ses règles (protection de la branche, façons de fusionner permises) se changent dans les réglages du dépôt chez lui, ou la demande s'y fusionne.`;
    }
    default:
      return repositoryRefusal(error);
  }
}

/**
 * « Fusionner »: the name of the environment typed when the target is the branch of a protected
 * one (as the actions on its runs, ADR 0028), a plain yes otherwise; the migrations that may touch
 * its rows said first. On the heads the page read: if either moved, it reads them again.
 */
function MergeButton({
  project,
  request,
  comparison,
  checks,
  migrations,
}: {
  project: Project;
  request: MergeRequest;
  comparison: BranchComparison;
  /** The checks of the head of the source, if they ran. */
  checks: Job | undefined;
  /** What the replay of its migrations said, once it did. */
  migrations: MigrationCheck | undefined;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const field = useRef<HTMLInputElement>(null);
  const savedAuthor = usePreference((preferences) => preferences.author);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [author, setAuthor] = useState(savedAuthor);
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  const environment = project.environments.find(
    (candidate) => candidate.protected && candidate.branch === request.target,
  );
  const exact = environment === undefined || typed === environment.name;
  const warnings = comparison.migrations.flatMap((migration) => migration.warnings);
  const unread = comparison.migrations.filter((migration) => migration.unread === true);
  const authorMissing = savedAuthor.name.trim() === "" || savedAuthor.email.trim() === "";

  const reread = () => {
    void queryClient.invalidateQueries({
      queryKey: getCompareMergeRequestQueryKey(project.id, request.number),
    });
    void queryClient.invalidateQueries({
      queryKey: getGetMergeRequestQueryKey(project.id, request.number),
    });
  };

  return (
    <>
      <Button
        onClick={() => {
          setTyped("");
          setFailure(undefined);
          setAuthor(savedAuthor);
          setOpen(true);
        }}
      >
        <GitMerge aria-hidden /> Fusionner
      </Button>
      <DialogShell
        alert={environment !== undefined}
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
        className="max-w-[30rem] p-5"
        initialFocus={environment !== undefined ? field : undefined}
      >
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!exact || busy) return;
            setFailure(undefined);
            setBusy(true);
            setPreferences({ author });
            try {
              const merged = await mergeMergeRequest(project.id, request.number, {
                expected: { source: comparison.source.head, target: comparison.target.head },
                author,
              });
              queryClient.setQueryData(
                getGetMergeRequestQueryKey(project.id, request.number),
                merged,
              );
              void queryClient.invalidateQueries({
                queryKey: getListMergeRequestsQueryKey(project.id),
              });
              // Its branches moved: the settings and the editor read them again.
              void queryClient.invalidateQueries({
                queryKey: getGetRepositoryQueryKey(project.id),
              });
              setOpen(false);
            } catch (error) {
              setFailure(mergeRefusal(error));
              reread();
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="flex flex-col gap-1">
            <Dialog.Title className="text-base font-semibold">
              Fusionner {request.source} dans {request.target} ?
            </Dialog.Title>
            <p className="text-xs text-muted-foreground">
              #{request.number} · {request.title}
            </p>
          </div>
          <Dialog.Description className="text-sm">
            {MERGE_TEXT[comparison.state]}{" "}
            {comparison.commits.total > 0 &&
              `${comparison.commits.total} commit${comparison.commits.total > 1 ? "s" : ""} entre${comparison.commits.total > 1 ? "nt" : ""} dans ${request.target}.`}
          </Dialog.Description>
          {checks?.status === "failed" && (
            <p className="text-sm text-destructive">
              Les vérifications de {request.source} échouent sur ce commit : voyez l'onglet
              Vérifications.
            </p>
          )}
          {migrations !== undefined && (
            <FailingMigration check={migrations} target={request.target} />
          )}
          {(warnings.length > 0 || unread.length > 0) && (
            <div className="flex flex-col gap-1 text-sm">
              <p className="font-medium">
                Les migrations qu'elle apporte peuvent toucher aux lignes :
              </p>
              {warnings.length > 0 && <Warnings warnings={warnings} />}
              {unread.map((migration) => (
                <p key={migration.path} className="text-muted-foreground">
                  <code className="font-mono break-all">{migration.path}</code> n'a pas pu être lue
                  : ouvrez-la avant de fusionner.
                </p>
              ))}
            </div>
          )}
          {authorMissing && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor={`${id}-name`}>Auteur</FieldLabel>
                <Input
                  id={`${id}-name`}
                  value={author.name}
                  autoComplete="name"
                  onChange={(event) => setAuthor({ ...author, name: event.target.value })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${id}-email`}>E-mail de l'auteur</FieldLabel>
                <Input
                  id={`${id}-email`}
                  type="email"
                  value={author.email}
                  autoComplete="email"
                  onChange={(event) => setAuthor({ ...author, email: event.target.value })}
                />
              </Field>
            </div>
          )}
          {environment !== undefined && (
            <Field>
              <FieldLabel htmlFor={`${id}-environment`}>
                <span>
                  {request.target} est la branche de {environment.name}. Pour confirmer, tapez le
                  nom de l'environnement :{" "}
                  <strong className="font-semibold">{environment.name}</strong>
                </span>
              </FieldLabel>
              <Input
                ref={field}
                id={`${id}-environment`}
                value={typed}
                autoComplete="off"
                spellCheck={false}
                aria-describedby={`${id}-hint`}
                onChange={(event) => setTyped(event.target.value)}
              />
              <FieldDescription id={`${id}-hint`}>{typeHint(environment.name)}</FieldDescription>
            </Field>
          )}
          {failure !== undefined && <Failure>{failure}</Failure>}
          <div className="flex flex-wrap justify-end gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
            <Dialog.Close render={<Button variant="ghost" />} disabled={busy}>
              Retour
            </Dialog.Close>
            <Button type="submit" disabled={!exact || busy}>
              {busy ? "Fusion…" : "Fusionner"}
            </Button>
          </div>
          {!exact && (
            <p className="text-xs text-muted-foreground">
              Le bouton s'active quand le nom est tapé en entier.
            </p>
          )}
        </form>
      </DialogShell>
    </>
  );
}

/** « Fermer »: the request stays in the list, closed; it does not open again. */
function CloseButton({ project, request }: { project: Project; request: MergeRequest }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          setFailure(undefined);
          setOpen(true);
        }}
      >
        Fermer
      </Button>
      <DialogShell
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
        className="max-w-[27.5rem] p-5"
      >
        <div className="flex flex-col gap-4">
          <Dialog.Title className="text-base font-semibold">
            Fermer la demande #{request.number} ?
          </Dialog.Title>
          <Dialog.Description className="text-sm">
            Elle reste dans la liste, fermée, et ne se rouvre pas : ouvrez-en une autre au besoin.
            Les branches ne changent pas.
          </Dialog.Description>
          {failure !== undefined && <Failure>{failure}</Failure>}
          <div className="flex flex-wrap justify-end gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
            <Dialog.Close render={<Button variant="ghost" />} disabled={busy}>
              Retour
            </Dialog.Close>
            <Button
              disabled={busy}
              onClick={async () => {
                setFailure(undefined);
                setBusy(true);
                try {
                  const closed = await closeMergeRequest(project.id, request.number);
                  queryClient.setQueryData(
                    getGetMergeRequestQueryKey(project.id, request.number),
                    closed,
                  );
                  void queryClient.invalidateQueries({
                    queryKey: getListMergeRequestsQueryKey(project.id),
                  });
                  setOpen(false);
                } catch (error) {
                  setFailure(mergeRefusal(error));
                  void queryClient.invalidateQueries({
                    queryKey: getGetMergeRequestQueryKey(project.id, request.number),
                  });
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "Fermeture…" : "Fermer la demande"}
            </Button>
          </div>
        </div>
      </DialogShell>
    </>
  );
}

/**
 * On the dashboard of Staging and of Production (ADR 0029): what brings the branch of the
 * environment before into theirs. A promotion is a merge request, opened filled; the one open is
 * shown instead. It deploys nothing: the environment stays deployed by its developer (ADR 0020).
 */
export function PromotionCard({
  project,
  environment,
}: {
  project: Project;
  environment: Project["environments"][number];
}) {
  const id = useId();
  const promotion = promotionInto(project, environment);
  const repository = useGetRepository(project.id, { query: { enabled: promotion !== null } });
  const read = repository.data;
  const held = read === undefined || read.createdAt === null ? undefined : mergeRequestsOf(read);
  const list = useListMergeRequests(project.id, {
    query: { enabled: promotion !== null && held !== undefined },
  });
  const [creating, setCreating] = useState(false);
  if (promotion === null || read === undefined || read.createdAt === null) return null;
  const target = environment.branch!;
  const { source, origin } = promotion;
  const names = read.workspace?.branches.map((branch) => branch.name);
  const absent = names !== undefined && !names.includes(target);
  const headOf = (name: string) =>
    read.workspace?.branches.find((branch) => branch.name === name)?.head;
  // Only both at one commit: a target ahead by its own merge commits is known by comparing the
  // two, which the page of a request does.
  const same = headOf(source) !== undefined && headOf(source) === headOf(target);
  const open = list.data?.requests.find(
    (request) => request.state === "open" && request.source === source && request.target === target,
  );
  let action: ReactNode = null;
  if (open !== undefined) {
    action = (
      <Link
        {...mergeRequestLink(project.slug, open.number)}
        className={buttonVariants({ variant: "outline" })}
      >
        Voir la promotion #{open.number}
      </Link>
    );
  } else if (names !== undefined && !names.includes(source)) {
    // `staging` before its first promotion: Production waits for it.
    const before = promotionInto(project, origin);
    action = (
      <p className="text-sm text-muted-foreground">
        La branche {source} n'existe pas encore
        {before === null ? "." : ` : promouvez d'abord ${before.source} vers ${origin.name}.`}
      </p>
    );
  } else if (held === "mirror" && absent) {
    action = <CreateTarget project={project} source={source} target={target} />;
  } else if (names !== undefined) {
    action = (
      <Button onClick={() => setCreating(true)}>
        <GitPullRequest aria-hidden /> Promouvoir {source} vers {environment.name}
      </Button>
    );
  }
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-3 rounded-xl border bg-card p-4 @2xl/page:flex-row @2xl/page:items-center @2xl/page:justify-between"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h2 id={`${id}-title`} className="text-base font-semibold">
          Promotion
        </h2>
        <p className="text-sm text-muted-foreground">
          {environment.name} suit la branche <code className="font-mono">{target}</code>
          {absent ? ", qui n'existe pas encore : la première promotion la crée" : ""}. Une promotion
          y fait entrer <code className="font-mono">{source}</code>, la branche de {origin.name},
          par une demande de fusion. Elle ne déploie rien.
        </p>
        {same && (
          <p className="text-sm">
            Rien à promouvoir pour l'instant : {target} est au même commit que {source}.
          </p>
        )}
      </div>
      {action !== null && <div className="shrink-0">{action}</div>}
      {read.workspace !== null && (
        <NewMergeRequest
          open={creating}
          onOpenChange={setCreating}
          project={project}
          workspace={read.workspace}
          requests={list.data?.requests ?? []}
          createsTargets={held !== "mirror"}
          initial={{ source, target }}
        />
      )}
    </section>
  );
}

/**
 * The first promotion at a host the tool mirrors (ADR 0029): a request there needs its target, so
 * the branch is made at the source's commit, as a first promotion makes it in the tool, and pushed.
 */
function CreateTarget({
  project,
  source,
  target,
}: {
  project: Project;
  source: string;
  target: string;
}) {
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState<string>();
  const [sending, setSending] = useState(false);
  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        disabled={sending}
        onClick={async () => {
          setFailure(undefined);
          setSending(true);
          try {
            await createRepositoryBranch(project.id, { name: target, from: source });
            await queryClient.invalidateQueries({
              queryKey: getGetRepositoryQueryKey(project.id),
            });
          } catch (failed) {
            setFailure(repositoryRefusal(failed));
          } finally {
            setSending(false);
          }
        }}
      >
        <GitBranch aria-hidden /> Créer {target} au commit de {source}
      </Button>
      {failure !== undefined && <Failure>{failure}</Failure>}
    </div>
  );
}
