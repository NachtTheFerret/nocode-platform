import { Dialog } from "@base-ui/react/dialog";
import { newMergeRequestSchema, type RepositoryHost } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ExternalLink, FolderGit2, GitBranch, GitMerge, GitPullRequest, Plus } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import { useTranslation, Trans } from "react-i18next";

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
import {
  LoadError,
  QueryState,
  StaleNotice,
  StateBlock,
  toolFailed,
} from "#src/components/load-state";
import { ResolveConflicts } from "#src/components/merge-conflicts";
import { BranchPair, MergeRequestRows, StatePill } from "#src/components/merge-request-rows";
import { PageHeading } from "#src/components/page-heading";
import { type BarLanguage, QueryBar } from "#src/components/query-bar";
import {
  HOST_NAMES,
  mergeRequestsOf,
  repositoryRefusal,
} from "#src/components/repository-settings";
import { Time } from "#src/components/time";
import { TypeAllHint } from "#src/components/type-all-hint";
import { Button, buttonVariants } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { type PageTab, PageTabs } from "#src/components/ui/page-tabs";
import { Segmented } from "#src/components/ui/segmented";
import { Select } from "#src/components/ui/select";
import { textLink } from "#src/components/ui/text-link";
import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";
import { readApplicationsAgain } from "#src/lib/applications-read";
import { diffLines } from "#src/lib/diff";
import { fieldErrors } from "#src/lib/field-errors";
import { sizeOf } from "#src/lib/format";
import { mergeRequestLink, projectEditorLink, projectSettingsLink } from "#src/lib/links";
import { POLL_MS } from "#src/lib/polling";
import { setPreferences, usePreference } from "#src/lib/preferences";
import { barWords, plain } from "#src/lib/query-words";
import {
  keepsRequest,
  parseRequestQuery,
  requestKeyOf,
  requestQueryParts,
  type RequestsSearch,
} from "#src/lib/request-query";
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

const short = (sha: string) => sha.slice(0, 7);

const FILTERS = ["all", "open", "merged", "closed"] as const;

/** The words of the bar of the page: a state, the branch merged into, and the words of a request. */
function requestBar(targets: string[]): BarLanguage<RequestsSearch> {
  return {
    keys: [
      {
        word: barWords("requestKeys").state,
        icon: GitPullRequest,
        hint: i18n.t("requests:keyHints.state"),
      },
      {
        word: barWords("requestKeys").target,
        icon: GitBranch,
        hint: i18n.t("requests:keyHints.target"),
      },
    ],
    values: (key) =>
      requestKeyOf().get(plain(key)) === "target"
        ? targets.map((target) => ({ word: target }))
        : FILTERS.filter((filter) => filter !== "all").map((filter) => ({
            word: barWords("requestStates")[filter],
            hint: i18n.t(`requests:states.${filter}`),
          })),
    parse: parseRequestQuery,
    parts: requestQueryParts,
  };
}

/**
 * The merge requests of a project (ADR 0029), those the tool keeps or those of a host it mirrors:
 * its heading with the bar on its line, the filters, then the table, as the workflows and the runs.
 */
export function MergeRequests({
  project,
  search,
  onSearch,
}: {
  project: Project;
  search: RequestsSearch;
  onSearch: (change: RequestsSearch) => void;
}) {
  const { t } = useTranslation(["requests", "repository", "common"]);
  const repository = useGetRepository(project.id);
  const made = repository.data !== undefined && repository.data.createdAt !== null;
  const query = useListMergeRequests(project.id, { query: { enabled: made } });
  const [creating, setCreating] = useState(false);
  const all = query.data?.requests ?? [];
  const targets = [...new Set(all.map((request) => request.target))].toSorted();
  const workspace = repository.data?.workspace ?? null;
  const mirror = mirrorOf(repository.data);
  const hostUrl = mirror && hostRequestsUrl(repository.data!.remote!.url, mirror.kind);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start gap-2">
        <div className="flex items-center self-start max-md:basis-full">
          <PageHeading className="mr-2">{t("common:nav.mergeRequests")}</PageHeading>
        </div>
        {made && (
          <QueryBar
            label={t("search")}
            placeholder={t("searchHint")}
            language={requestBar(targets)}
            query={search}
            live
            onApply={(next) => onSearch({ state: next.state, target: next.target, q: next.q })}
          />
        )}
        {mirror && hostUrl && (
          <a
            href={hostUrl}
            target="_blank"
            rel="noreferrer"
            className={buttonVariants({ variant: "outline" })}
          >
            {t("openOn", { host: mirror.name })} <ExternalLink aria-hidden />
          </a>
        )}
        {workspace !== null && (
          <Button onClick={() => setCreating(true)}>
            <Plus aria-hidden /> {t("new.open")}
          </Button>
        )}
      </div>
      <QueryState
        query={repository}
        loading={t("repository:loading")}
        error={t("repository:failed")}
      >
        {() =>
          made ? (
            <>
              {mirror && (
                <p className="text-sm text-muted-foreground">
                  {t("mirrored", { host: mirror.name })}
                </p>
              )}
              {workspace === null && <p className="text-sm">{t("executorDown")}</p>}
              <QueryState
                query={query}
                loading={t("loading")}
                error={readFailure(query.error, t("failed"))}
              >
                {() => (
                  <>
                    <StaleNotice query={query} why={readFailure(query.error, toolFailed())}>
                      {t("stale")}
                    </StaleNotice>
                    {list()}
                  </>
                )}
              </QueryState>
            </>
          ) : (
            <NoRepository project={project} />
          )
        }
      </QueryState>
      {workspace !== null && (
        <NewMergeRequest
          open={creating}
          onOpenChange={setCreating}
          project={project}
          workspace={workspace}
          requests={all}
          createsTargets={mirror === undefined}
        />
      )}
    </div>
  );

  /** The filters and the rows they keep, or why there is none. */
  function list() {
    if (all.length === 0) {
      return (
        <div className={EMPTY}>
          {t("none")} {t("hint")}
        </div>
      );
    }
    const shown = all.filter((request) => keepsRequest(search, request));
    // A branch of the address that no request goes into: an option of its own, to let it go.
    const options =
      search.target === undefined || targets.includes(search.target)
        ? targets
        : [...targets, search.target];
    return (
      <>
        {/* The menus of the conditions: they and the chips of the bar say the same query. */}
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label={t("new.target")}
            value={search.target ?? ""}
            onChange={(event) => onSearch({ target: event.target.value || undefined })}
          >
            <option value="">{t("allTargets")}</option>
            {options.map((target) => (
              <option key={target} value={target}>
                {target}
              </option>
            ))}
          </Select>
          <Segmented
            label={t("which")}
            value={search.state ?? "all"}
            options={FILTERS.map((value) => ({
              value,
              label: `${t(`filters.${value}`)} ${
                all.filter((request) => value === "all" || request.state === value).length
              }`,
            }))}
            onChange={(value) => onSearch({ state: value === "all" ? undefined : value })}
          />
        </div>
        <p role="status" className="sr-only">
          {t("shown", { count: shown.length })}
        </p>
        {shown.length === 0 ? (
          <div className={EMPTY}>
            {t("noMatch")}{" "}
            <Button
              variant="link"
              onClick={() => onSearch({ state: undefined, target: undefined, q: undefined })}
              className="hit-area h-auto p-0 align-baseline underline hover:decoration-2 pointer-coarse:h-auto"
            >
              {t("clearFilters")}
            </Button>
          </div>
        ) : (
          <MergeRequestRows project={project.slug} requests={shown} />
        )}
      </>
    );
  }
}

/** The frame of an empty list, as that of the runs. */
const EMPTY = "rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground";

function NoRepository({ project }: { project: Project }) {
  const { t } = useTranslation("requests");
  return (
    <StateBlock
      icon={FolderGit2}
      className="py-8"
      actions={
        <Link
          {...projectSettingsLink(project.slug, "repository")}
          className={buttonVariants({ variant: "outline" })}
        >
          {t("createRepository")}
        </Link>
      }
    >
      <p>{t("noRepository")}</p>
    </StateBlock>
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

/** The title offered for a pair of branches: a promotion's, or what the merge does. */
function titleOf(project: Project, { source, target }: Pair) {
  if (target === "") return "";
  const promotion = promotionOf(project, source);
  return promotion?.target === target
    ? i18n.t("requests:promotion.open", { source, environment: promotion.environment })
    : i18n.t("requests:new.titled", { source, target });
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
  const { t } = useTranslation(["requests", "common"]);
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
                <Trans
                  t={t}
                  i18nKey="new.exists"
                  values={{
                    source: existing.source,
                    target: existing.target,
                    number: existing.number,
                  }}
                  components={{
                    to: (
                      <Link
                        {...mergeRequestLink(project.slug, existing.number)}
                        className={textLink}
                      />
                    ),
                  }}
                />,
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
        <Dialog.Title className="text-base font-semibold">{t("new.title")}</Dialog.Title>
        <Field data-invalid={error("title") !== undefined}>
          <FieldLabel htmlFor={`${id}-title`}>{t("new.name")}</FieldLabel>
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
            <FieldLabel htmlFor={`${id}-source`}>{t("new.source")}</FieldLabel>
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
            <FieldLabel htmlFor={`${id}-target`}>{t("new.target")}</FieldLabel>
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
                  {t("new.toCreate", { name })}
                </option>
              ))}
            </Select>
            {absent.includes(value.target) && (
              <FieldDescription id={`${id}-target-hint`}>{t("new.createsTarget")}</FieldDescription>
            )}
            {error("target") !== undefined && (
              <FieldError errors={[{ message: error("target") }]} />
            )}
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field data-invalid={error("author.name") !== undefined}>
            <FieldLabel htmlFor={`${id}-name`}>{t("author")}</FieldLabel>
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
            <FieldLabel htmlFor={`${id}-email`}>{t("email")}</FieldLabel>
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
        <p className="text-xs text-muted-foreground">{t("new.hint")}</p>
        {failure !== undefined && <Failure>{failure}</Failure>}
        <div className="flex flex-wrap justify-end gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
          <Dialog.Close render={<Button variant="ghost" />} disabled={sending}>
            {t("common:actions.cancel")}
          </Dialog.Close>
          <Button type="submit" disabled={sending}>
            {sending ? t("new.opening") : t("new.submit")}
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
  const { t } = useTranslation("requests");
  const query = useGetMergeRequest(project.id, number ?? 0, {
    query: { enabled: number !== null },
  });
  const missing = t("one.missing");
  if (number === null) {
    return (
      <>
        <PageHeading>{t("one.title")}</PageHeading>
        <p>{missing}</p>
      </>
    );
  }
  return query.data === undefined ? (
    <>
      <PageHeading>{t("one.titled", { number })}</PageHeading>
      <QueryState
        query={query}
        loading={t("one.loading")}
        error={readFailure(query.error, t("one.failed"))}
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
  const { t } = useTranslation("requests");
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
            ·{" "}
            <Trans
              t={t}
              i18nKey="openedBy"
              values={{ name: request.author.name }}
              components={{ when: <Time value={request.createdAt} /> }}
            />
          </span>
          {request.url !== undefined && (
            // Its reviews, its comments and its approvals are made there (ADR 0029).
            <a
              href={request.url}
              target="_blank"
              rel="noreferrer"
              className={cn("inline-flex items-center gap-1", textLink)}
            >
              {t("openOn", { host: hostName ?? t("host") })}{" "}
              <ExternalLink aria-hidden className="size-3.5" />
            </a>
          )}
        </div>
        {request.merge !== null && (
          <p className="text-sm">
            <Trans
              t={t}
              i18nKey={`mergedBy.${request.merge.method}`}
              values={{
                name: request.merge.by.name,
                target: request.target,
                host: hostName ?? t("itsHost"),
                commit: short(request.merge.commit),
              }}
              components={{
                when: <Time value={request.mergedAt} />,
                code: <code className="font-mono" title={request.merge.commit} />,
              }}
            />
          </p>
        )}
        {request.state === "closed" && (
          <p className="text-sm text-muted-foreground">
            <Trans
              t={t}
              i18nKey="closedAt"
              components={{ when: <Time value={request.closedAt} /> }}
            />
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
  const { t } = useTranslation("requests");
  const comparison = useCompareMergeRequest(project.id, request.number);
  return (
    <QueryState
      query={comparison}
      loading={t("brought.loading")}
      error={readFailure(comparison.error, t("brought.failed"))}
      missing={(error) => {
        switch ((error as { info?: { problem?: string } } | null)?.info?.problem) {
          case "merge_not_kept":
            return t("brought.notKept");
          case "not_found":
            return t("brought.rewritten");
          default:
            return undefined;
        }
      }}
    >
      {(compared) => (
        <PageTabs
          label={t("brought.label")}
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
const MERGE_TEXT = wordsOf<BranchComparison["state"]>(
  ["fast_forward", "merge", "absent", "conflicts", "up_to_date", "unrelated"],
  (state) => i18n.t(`requests:effect.${state}`),
);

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
  const { t } = useTranslation("requests");
  const comparison = useCompareMergeRequest(project.id, request.number, {
    query: {
      // The merge waits for what it says: not for good, when the job ended as it was read.
      refetchInterval: (query) => (query.state.data?.unwritten === "writing" ? 2000 : false),
    },
  });
  const host = hostName ?? t("host");
  const read = comparison.data;
  const checks = useSourceChecks(project.id, request.source, read?.source.head ?? null);
  const migrations = useMigrationCheck(project, request, read);
  useMovedBranches(project.id, request.number, read, comparison.dataUpdatedAt, checks);
  // The comparison says it too: the jobs may be read later, or the one that writes it be over.
  const writing = read?.unwritten === "writing" ? "migrations" : checks.writing;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {read !== undefined ? (
          <MergeButton
            project={project}
            request={request}
            comparison={read}
            checks={checks.job}
            migrations={migrations.data}
            focusAfter={focusAfter}
          />
        ) : (
          <Button disabled>
            <GitMerge aria-hidden /> {t("merge.action")}
          </Button>
        )}
        <CloseButton project={project} request={request} />
      </div>
      <QueryState
        query={comparison}
        loading={t("compare.loading")}
        error={readFailure(comparison.error, t("compare.failed"))}
        missing={(error) => {
          switch (problemOf(error)) {
            case "not_found":
              return t("compare.sourceGone", { branch: request.source });
            case "fork_request":
              return t("compare.fork", { branch: request.source, host });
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
                <ul aria-label={t("compare.conflicts")} className="flex list-disc flex-col pl-5">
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
              <UnwrittenMigration project={project} compared={compared} />
              {writing !== undefined && (
                <p role="status" className="text-muted-foreground">
                  {t(`compare.writing.${writing}`, { branch: request.source })}
                </p>
              )}
            </div>
            <PageTabs
              label={t("compare.label")}
              value={tab}
              onChange={onTab}
              tabs={[
                ...comparisonTabs(
                  project,
                  compared,
                  compared.source.name,
                  <MigrationCheckLine query={migrations} compared={compared} />,
                ),
                {
                  value: "checks",
                  label: t("checks.title"),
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

/** The protected environment whose branch is merged into, if it is one's. */
const protectedTarget = (project: Project, target: string) =>
  project.environments.find((candidate) => candidate.protected && candidate.branch === target);

/**
 * Whether the merge waits for the migration of the tables of the source, as the API refuses it:
 * while the tool writes it, and, once it could not, for the branch of a protected environment.
 */
const holdsMerge = (project: Project, { unwritten, target }: BranchComparison) =>
  unwritten === "writing" ||
  (unwritten === "failed" && protectedTarget(project, target.name) !== undefined);

/**
 * The migration the tool could not write: the replay of those the merge brings, which all apply,
 * said nothing of it, and the code went to Staging without it (test of 2026-12-16, N1).
 */
function UnwrittenMigration({
  project,
  compared: { unwritten, source, target },
}: {
  project: Project;
  compared: BranchComparison;
}) {
  const { t } = useTranslation("requests");
  if (unwritten !== "failed") return null;
  const environment = protectedTarget(project, target.name);
  return (
    <div className="flex flex-col items-start gap-1 text-sm text-destructive">
      <p>
        {t("unwritten.said", { source: source.name, target: target.name })}
        {environment !== undefined && ` ${t("unwritten.held", { environment: environment.name })}`}
      </p>
      <Link
        {...projectEditorLink(project.slug, { branch: source.name, migration: true })}
        className={textLink}
      >
        {t("unwritten.open", { source: source.name })}
      </Link>
    </div>
  );
}

/**
 * Reads what merging would do again once a branch moves. The tool writes the migration and the
 * lockfile of a commit seconds after it, so after a request opened on that commit: its page kept
 * « Migrations 0 » and a commit to check that was not the last (test of 2026-12-15, M1). The heads
 * cost less than the comparison: they are what is read again, sooner while the tool works there.
 */
function useMovedBranches(
  projectId: string,
  number: number,
  compared: BranchComparison | undefined,
  comparedAt: number,
  { busy, writing }: Pick<ReturnType<typeof useSourceChecks>, "busy" | "writing">,
) {
  const queryClient = useQueryClient();
  const repository = useGetRepository(projectId, {
    query: { refetchInterval: busy ? 2000 : POLL_MS.environment },
  });
  const branches = repository.data?.workspace?.branches;
  const moved =
    compared !== undefined &&
    branches !== undefined &&
    // Heads read before the comparison are older than its own.
    repository.dataUpdatedAt > comparedAt &&
    [compared.source, compared.target].some(
      ({ name, head }) => head !== (branches.find((branch) => branch.name === name)?.head ?? null),
    );
  // A migration that could not be written moves no branch: the job that ends says it.
  const ended =
    compared !== undefined && (compared.unwritten === "writing") !== (writing === "migrations");
  useEffect(() => {
    if (!moved && !ended) return;
    void queryClient.invalidateQueries({
      queryKey: getCompareMergeRequestQueryKey(projectId, number),
    });
    // Those of the new head: its checks, and what the tool still writes after it.
    void queryClient.invalidateQueries({ queryKey: getListJobsQueryKey(projectId) });
  }, [moved, ended, projectId, number, queryClient]);
}

/**
 * The checks of the head of the source (ADR 0019), its commit alone: those « Vérifier » runs in the
 * editor, read again while they run. A job not read yet has no commit: the latest of those that
 * run stands for it. Before them, the tool may still be `writing` its migration or its lockfile on
 * the source, which moves it.
 */
function useSourceChecks(projectId: string, branch: string, head: string | null) {
  const of = (jobs: Job[] | undefined) => {
    const checks = (jobs ?? []).filter((job) => job.kind === "checks" && job.drafts === undefined);
    return (
      checks.find((job) => head !== null && job.commit === head) ??
      checks.find((job) => job.commit === null && running(job))
    );
  };
  // What may move the head, and the checks that follow it: a deploy of Dev changes no branch.
  const working = (all: Job[] | undefined) =>
    (all ?? []).filter((job) => job.kind !== "dev" && running(job));
  const jobs = useListJobs(
    projectId,
    { branch },
    {
      query: {
        enabled: head !== null,
        refetchInterval: (query) => (working(query.state.data?.jobs).length > 0 ? 2000 : false),
      },
    },
  );
  const now = working(jobs.data?.jobs);
  const writing = (["migrations", "lockfile"] as const).find((kind) =>
    now.some((job) => job.kind === kind),
  );
  return { jobs, job: of(jobs.data?.jobs), busy: now.length > 0, writing };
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
  const { t } = useTranslation(["requests", "checks"]);
  const queryClient = useQueryClient();
  const [shown, setShown] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [starting, setStarting] = useState(false);
  const { jobs, job } = checks;
  if (jobs.data === undefined) {
    return (
      <QueryState query={jobs} loading={t("checks:loading")} error={t("checks.failed")}>
        {() => null}
      </QueryState>
    );
  }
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
          <Trans
            t={t}
            i18nKey="checks.unchecked"
            values={{ branch, commit: short(head) }}
            components={{ code: <code className="font-mono" title={head} /> }}
          />
        ) : running(job) ? (
          <Trans
            t={t}
            i18nKey="checks.running"
            values={{
              commit: short(head),
              step: STEP_NAMES[at?.name ?? "checkout"].toLowerCase(),
            }}
            components={{ code: <code className="font-mono" title={head} /> }}
          />
        ) : job.status === "passed" ? (
          <Trans
            t={t}
            i18nKey="checks.passed"
            values={{ commit: short(head) }}
            components={{ code: <code className="font-mono" title={head} /> }}
          />
        ) : (
          <Trans
            t={t}
            i18nKey={failed ? "checks.failedAt" : "checks.stopped"}
            values={{
              commit: short(head),
              step: failed && STEP_NAMES[failed.name].toLowerCase(),
            }}
            components={{ code: <code className="font-mono" title={head} /> }}
          />
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        {!running(job) && (
          <Button variant="outline" size="sm" disabled={starting} onClick={() => void run()}>
            {job === undefined ? t("checks:check") : t("checks:runAgain")}
          </Button>
        )}
        {job !== undefined && (
          <Button variant="ghost" size="sm" onClick={() => setShown(true)}>
            {t("checks.log")}
          </Button>
        )}
      </div>
      {failure !== undefined && <Failure>{failure}</Failure>}
      <p className="text-xs text-muted-foreground">{t("checks.hint")}</p>
      {job !== undefined && (
        <JobDialog
          job={job}
          open={shown}
          onOpenChange={setShown}
          title={t("checks.of", { branch })}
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
  const { t } = useTranslation("requests");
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
            <Trans
              t={t}
              i18nKey="files.from"
              values={{ path: file.from }}
              components={{ code: <span className="font-mono break-all" /> }}
            />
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
          {open ? t("files.hide") : t("files.changes")}
          <span className="sr-only"> {t("files.of", { path: file.path })}</span>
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
  const { t } = useTranslation("requests");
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
        {t("files.unread", { reason: repositoryRefusal(failed.error) })}
      </LoadError>
    );
  }
  if (!ready) return <p className="text-muted-foreground">{t("files.reading")}</p>;
  if (binary) {
    return <p>{t("files.binary", { size: sizeOf(binary.size) })}</p>;
  }
  if (lines === null || lines === undefined) {
    return <p>{t("files.tooMany")}</p>;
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
  const { t } = useTranslation("requests");
  return total > shown ? (
    <p className="text-xs text-muted-foreground">{t("more", { count: total - shown })}</p>
  ) : null;
}

const FILE_STATUS = wordsOf<BranchComparison["files"]["items"][number]["status"]>(
  ["added", "modified", "deleted", "renamed"],
  (status) => i18n.t(`requests:files.status.${status}`),
);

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
      label: i18n.t("requests:commits.title"),
      count: compared.commits.total,
      content:
        compared.commits.total === 0 ? (
          <p className="text-sm text-muted-foreground">{i18n.t("requests:commits.none")}</p>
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
      label: i18n.t("requests:files.title"),
      count: compared.files.total,
      content:
        compared.files.total === 0 ? (
          <p className="text-sm text-muted-foreground">{i18n.t("requests:files.none")}</p>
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
      label: i18n.t("requests:migrations.title"),
      count: compared.migrations.length,
      content:
        compared.migrations.length === 0 ? (
          <p className="text-sm text-muted-foreground">{i18n.t("requests:migrations.none")}</p>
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
                      {i18n.t("requests:migrations.tooLarge")}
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
  const { t } = useTranslation("requests");
  const file = useReadRepositoryFile(
    project.id,
    { branch, path, commit: compared.source.head },
    { query: { staleTime: Infinity } },
  );
  if (file.data === undefined) {
    return file.isError ? (
      <LoadError onRetry={() => void file.refetch()}>
        {t("migrations.unread", { reason: repositoryRefusal(file.error) })}
      </LoadError>
    ) : (
      <p className="text-muted-foreground">{t("migrations.readingSql")}</p>
    );
  }
  return (
    <pre
      role="group"
      aria-label={t("migrations.sqlOf", { path })}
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
  const { t } = useTranslation("requests");
  if (check.state !== "failed") return null;
  const values = { path: check.path, target, message: check.message };
  return (
    <p className="text-sm text-destructive">
      <Trans
        t={t}
        i18nKey={check.on === "new" ? "migrations.failsOnNew" : "migrations.fails"}
        values={values}
        components={{ code: <code className="font-mono break-all" /> }}
      />
    </p>
  );
}

/** What the replay of the migrations of a request said, above their list. */
function MigrationCheckLine({
  query,
  compared: { source, target, unwritten },
}: {
  query: ReturnType<typeof useMigrationCheck>;
  compared: BranchComparison;
}) {
  const { t } = useTranslation("requests");
  const check = query.data;
  if (check === undefined) {
    if (query.isError) {
      return (
        <p className="text-sm text-muted-foreground">
          {t("migrations.unchecked", { reason: repositoryRefusal(query.error) })}
        </p>
      );
    }
    return query.fetchStatus === "idle" ? null : (
      <p role="status" className="text-sm text-muted-foreground">
        {t("migrations.replaying")}
      </p>
    );
  }
  switch (check.state) {
    case "passed":
      return (
        <p className="text-sm">
          {t(unwritten === "failed" ? "migrations.applyButOne" : "migrations.apply", {
            source: source.name,
            target: target.name,
          })}
        </p>
      );
    case "unknown":
      return (
        <p className="text-sm text-muted-foreground">
          <Trans
            t={t}
            i18nKey="migrations.stopped"
            values={{ path: check.path, message: check.message }}
            components={{ code: <code className="font-mono break-all" /> }}
          />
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
  const { t } = useTranslation(["requests", "common"]);
  return (
    <ul className="flex list-disc flex-col gap-0.5 pl-5 text-muted-foreground">
      {warnings.map((warning) => (
        <li
          key={`${warning.kind}:${warning.table}:${warning.column ?? ""}:${warning.constraint ?? ""}`}
        >
          <code className="font-mono text-foreground">
            {warning.column === undefined ? warning.table : `${warning.table}.${warning.column}`}
          </code>
          {t("common:afterLabel", {
            text: WARNING_TEXT[warning.kind](warning.table, warning.constraint),
          })}
        </li>
      ))}
    </ul>
  );
}

/** How to type a name exactly: with its capitals, said, since the test is case-sensitive. */
function typeHint(name: string) {
  const capitals = name.match(/\p{Lu}/gu)?.length ?? 0;
  return capitals === 0
    ? i18n.t("requests:merge.type", { name })
    : i18n.t("requests:merge.typeCapitals", { name, count: capitals });
}

const problemOf = (error: unknown) =>
  (error as { info?: { problem?: string } } | null)?.info?.problem;

/** Why a merge was refused, and what the page did about it. */
function mergeRefusal(error: unknown) {
  switch (problemOf(error)) {
    case "branch_moved":
      return i18n.t("requests:refused.branchMoved");
    case "remote_moved":
      return i18n.t("requests:refused.remoteMoved");
    case "remote_refused":
      return i18n.t("requests:refused.remoteRefused");
    case "merge_conflict":
      return i18n.t("requests:refused.conflict");
    case "merge_request_closed":
      return i18n.t("requests:refused.closed");
    case "host_refused": {
      // Merge commits not allowed, a review required…: its words, and where to change its rules.
      const said = (error as { info?: { said?: string } }).info?.said;
      return said
        ? i18n.t("requests:refused.hostSaying", { said })
        : i18n.t("requests:refused.host");
    }
    default:
      return repositoryRefusal(error);
  }
}

/**
 * « Fusionner »: the name of the environment typed when the target is the branch of a protected
 * one (as the actions on its runs, ADR 0028), a plain yes otherwise; the migrations that may touch
 * its rows said first. On the heads the page read: if either moved, it reads them again. Opened,
 * it stays when the merge can no longer be made, and says why: gone without a word, it looked as
 * after a merge (test of 2026-12-16, O2).
 */
function MergeButton({
  project,
  request,
  comparison,
  checks,
  migrations,
  focusAfter,
}: {
  project: Project;
  request: MergeRequest;
  comparison: BranchComparison;
  /** The checks of the head of the source, if they ran. */
  checks: Job | undefined;
  /** What the replay of its migrations said, once it did. */
  migrations: MigrationCheck | undefined;
  /** What takes the focus from the dialog when its button can no longer be used. */
  focusAfter: RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation("requests");
  const id = useId();
  const queryClient = useQueryClient();
  const field = useRef<HTMLInputElement>(null);
  const savedAuthor = usePreference((preferences) => preferences.author);
  const [open, setOpen] = useState(false);
  // The heads it opened on: the page reads the branches again behind it, which is said there.
  const [openedOn, setOpenedOn] = useState<string>();
  const [typed, setTyped] = useState("");
  const [author, setAuthor] = useState(savedAuthor);
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  const heads = `${comparison.source.head} ${comparison.target.head}`;
  const waits = comparison.unwritten === "writing";
  const said = waits
    ? undefined
    : (failure ?? (busy || openedOn === heads ? undefined : t("merge.moved")));
  const mergeable = MERGEABLE.has(comparison.state);
  const able = mergeable && !holdsMerge(project, comparison);
  const environment = protectedTarget(project, request.target);
  const exact = environment === undefined || typed === environment.name;
  const warnings = comparison.migrations.flatMap((migration) => migration.warnings);
  const unread = comparison.migrations.filter((migration) => migration.unread === true);
  // Known by the package.json of their folder, deleted or moved elsewhere by the source.
  const gone = new Set(
    comparison.files.items.flatMap(({ path, status, from }) =>
      status === "deleted" ? [path] : from === undefined ? [] : [from],
    ),
  );
  const left = project.applications.filter(({ slug }) => gone.has(`apps/${slug}/package.json`));
  const authorMissing = savedAuthor.name.trim() === "" || savedAuthor.email.trim() === "";

  const reread = () => {
    void queryClient.invalidateQueries({
      queryKey: getCompareMergeRequestQueryKey(project.id, request.number),
    });
    void queryClient.invalidateQueries({
      queryKey: getGetMergeRequestQueryKey(project.id, request.number),
    });
    void queryClient.invalidateQueries({ queryKey: getListJobsQueryKey(project.id) });
  };

  return (
    <>
      <Button
        disabled={!able}
        onClick={() => {
          setTyped("");
          setFailure(undefined);
          setAuthor(savedAuthor);
          setOpenedOn(heads);
          setOpen(true);
        }}
      >
        <GitMerge aria-hidden /> {t("merge.action")}
      </Button>
      <DialogShell
        alert={environment !== undefined}
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
        className="max-w-[30rem] p-5"
        initialFocus={environment !== undefined ? field : undefined}
        finalFocus={able ? undefined : focusAfter}
      >
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!exact || !able || busy) return;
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
              void readApplicationsAgain(queryClient, project.id);
              setOpen(false);
            } catch (error) {
              // The comparison says it while it is so; then, that a branch moved.
              if (problemOf(error) === "migration_writing") setOpenedOn(undefined);
              else setFailure(mergeRefusal(error));
              reread();
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="flex flex-col gap-1">
            <Dialog.Title className="text-base font-semibold">
              {t("merge.title", { source: request.source, target: request.target })}
            </Dialog.Title>
            <p className="text-xs text-muted-foreground">
              #{request.number} · {request.title}
            </p>
          </div>
          <Dialog.Description className="text-sm">
            {MERGE_TEXT[comparison.state]}{" "}
            {mergeable &&
              comparison.commits.total > 0 &&
              t("merge.commits", {
                count: comparison.commits.total,
                target: request.target,
              })}
          </Dialog.Description>
          {checks?.status === "failed" && (
            <p className="text-sm text-destructive">
              {t("merge.checksFail", { source: request.source })}
            </p>
          )}
          {left.map((application) => (
            <p key={application.id} className="text-sm">
              <Trans
                t={t}
                i18nKey="merge.application"
                values={{
                  name: application.name,
                  path: `apps/${application.slug}/package.json`,
                  target: request.target,
                }}
                components={{ code: <code className="font-mono break-all" /> }}
              />
            </p>
          ))}
          {migrations !== undefined && (
            <FailingMigration check={migrations} target={request.target} />
          )}
          <UnwrittenMigration project={project} compared={comparison} />
          {(warnings.length > 0 || unread.length > 0) && (
            <div className="flex flex-col gap-1 text-sm">
              <p className="font-medium">{t("merge.warnings")}</p>
              {warnings.length > 0 && <Warnings warnings={warnings} />}
              {unread.map((migration) => (
                <p key={migration.path} className="text-muted-foreground">
                  <Trans
                    t={t}
                    i18nKey="merge.unread"
                    values={{ path: migration.path }}
                    components={{ code: <code className="font-mono break-all" /> }}
                  />
                </p>
              ))}
            </div>
          )}
          {authorMissing && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor={`${id}-name`}>{t("author")}</FieldLabel>
                <Input
                  id={`${id}-name`}
                  value={author.name}
                  autoComplete="name"
                  onChange={(event) => setAuthor({ ...author, name: event.target.value })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${id}-email`}>{t("email")}</FieldLabel>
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
                  <Trans
                    t={t}
                    i18nKey="merge.confirm"
                    values={{ target: request.target, environment: environment.name }}
                    components={{ b: <strong className="font-semibold" /> }}
                  />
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
          {waits && (
            <p role="status" className="text-sm text-muted-foreground">
              {t("compare.writing.migrations", { branch: request.source })}
            </p>
          )}
          {said !== undefined && <Failure>{said}</Failure>}
          <div className="flex flex-wrap justify-end gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
            <Dialog.Close render={<Button variant="ghost" />} disabled={busy}>
              {t("back")}
            </Dialog.Close>
            <Button type="submit" disabled={!exact || !able || busy}>
              {busy ? t("merge.merging") : t("merge.action")}
            </Button>
          </div>
          {environment !== undefined && (
            <TypeAllHint done={exact}>{t("merge.typeAll")}</TypeAllHint>
          )}
        </form>
      </DialogShell>
    </>
  );
}

/** « Fermer »: the request stays in the list, closed; it does not open again. */
function CloseButton({ project, request }: { project: Project; request: MergeRequest }) {
  const { t } = useTranslation("requests");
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
        {t("close.action")}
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
            {t("close.title", { number: request.number })}
          </Dialog.Title>
          <Dialog.Description className="text-sm">{t("close.hint")}</Dialog.Description>
          {failure !== undefined && <Failure>{failure}</Failure>}
          <div className="flex flex-wrap justify-end gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
            <Dialog.Close render={<Button variant="ghost" />} disabled={busy}>
              {t("back")}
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
              {busy ? t("close.closing") : t("close.submit")}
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
  const { t } = useTranslation("requests");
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
        {t("promotion.see", { number: open.number })}
      </Link>
    );
  } else if (names !== undefined && !names.includes(source)) {
    // `staging` before its first promotion: Production waits for it.
    const before = promotionInto(project, origin);
    action = (
      <p className="text-sm text-muted-foreground">
        {before === null
          ? t("promotion.noSource", { source })
          : t("promotion.promoteFirst", {
              source,
              before: before.source,
              environment: origin.name,
            })}
      </p>
    );
  } else if (held === "mirror" && absent) {
    action = <CreateTarget project={project} source={source} target={target} />;
  } else if (names !== undefined) {
    action = (
      <Button onClick={() => setCreating(true)}>
        <GitPullRequest aria-hidden />{" "}
        {t("promotion.open", { source, environment: environment.name })}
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
          {t("promotion.title")}
        </h2>
        <p className="text-sm text-muted-foreground">
          <Trans
            t={t}
            i18nKey={absent ? "promotion.hintAbsent" : "promotion.hint"}
            values={{ environment: environment.name, target, source, origin: origin.name }}
            components={{ code: <code className="font-mono" /> }}
          />
        </p>
        {same && <p className="text-sm">{t("promotion.nothing", { target, source })}</p>}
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
  const { t } = useTranslation("requests");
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
        <GitBranch aria-hidden /> {t("promotion.create", { target, source })}
      </Button>
      {failure !== undefined && <Failure>{failure}</Failure>}
    </div>
  );
}
