import {
  type CommitConvention,
  commitConventionSchema,
  createRepositorySchema,
  newBranchSchema,
  REPOSITORY_HOSTS,
  remoteSchema,
  type RepositoryHost,
  repositoryTokenSchema,
} from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Download, GitBranch, RefreshCw, TriangleAlert } from "lucide-react";
import { useId, useState } from "react";
import { Trans, useTranslation } from "react-i18next";

import {
  createRepository,
  createRepositoryBranch,
  fetchRepository,
  getGetRepositoryQueryKey,
  getListProjectsQueryKey,
  getReadRepositoryArchiveUrl,
  linkRemote,
  replaceRepositoryToken,
  setCommitConvention,
  setRepositoryHost,
  useGetRepository,
} from "#src/api/generated/api";
import type {
  Project,
  Repository,
  SetRepositoryHostBodyHost,
} from "#src/api/generated/api.schemas";
import { errorMessage, FormError } from "#src/components/form";
import { QueryState } from "#src/components/load-state";
import { Time } from "#src/components/time";
import { Button, buttonVariants } from "#src/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { Segmented } from "#src/components/ui/segmented";
import { Select } from "#src/components/ui/select";
import { textLink } from "#src/components/ui/text-link";
import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";
import { fieldErrors } from "#src/lib/field-errors";
import { environmentSettingsLink } from "#src/lib/links";
import { cn } from "#src/lib/utils";

/** Why the server refused an action on the repository, in the words of the page. */
export function repositoryRefusal(error: unknown) {
  const failed = error as Error & {
    status?: number;
    info?: { problem?: string; said?: string };
  };
  const said = failed.info?.said;
  switch (failed.info?.problem) {
    case "executor_unavailable":
      return i18n.t("repository:refusal.executorUnavailable");
    case "remote_auth":
      return i18n.t("repository:refusal.remoteAuth");
    case "remote_unreachable":
      return i18n.t("repository:refusal.remoteUnavailable");
    case "remote_failed":
      return i18n.t("repository:refusal.remoteRejected");
    case "remote_moved":
      return i18n.t("repository:refusal.remoteMoved");
    case "remote_not_empty":
      return i18n.t("repository:refusal.notEmpty");
    case "has_remote":
      return i18n.t("repository:refusal.remoteLinked");
    case "no_remote":
      return i18n.t("repository:refusal.noRemote");
    case "workspace_exists":
      return i18n.t("repository:refusal.repositoryExists");
    case "branch_exists":
      return i18n.t("repository:refusal.branchExists");
    case "branch_moved":
      return i18n.t("repository:refusal.branchMoved");
    case "not_found":
      return i18n.t("repository:refusal.notFound");
    case "branch_protected":
      return i18n.t("repository:refusal.protected");
    case "file_exists":
      return i18n.t("repository:refusal.fileExists");
    case "draft_changed":
      return i18n.t("repository:refusal.draftMoved");
    case "dev_unavailable":
      return i18n.t("repository:refusal.devUnavailable");
    case "host_forbidden":
      // A token without the right, or the limit of calls reached: the host's words tell which.
      return said
        ? i18n.t("repository:refusal.forbiddenSaying", { said })
        : i18n.t("repository:refusal.forbidden");
    case "host_refused":
      return said
        ? i18n.t("repository:refusal.refusedSaying", { said })
        : i18n.t("repository:refusal.refused");
    case "target_absent":
      return i18n.t("repository:refusal.targetAbsent");
    case "fork_request":
      return i18n.t("repository:refusal.forkRequest");
    default:
      return errorMessage(failed);
  }
}

/** The name of each host, as the page says it. */
export const HOST_NAMES: Record<RepositoryHost, string> = wordsOf(
  ["github", "gitlab", "gitea", "forgejo", "git"],
  (host) => i18n.t(`repository:hosts.${host}`),
);

/**
 * Who holds the merge requests of a repository (ADR 0029): the tool, with no remote or a git
 * server with none of its own; or its host, which the tool mirrors. Null while its host is not
 * recognized: it is at the first request.
 */
export function mergeRequestsOf(repository: Repository): "tool" | "mirror" | null {
  const remote = repository.remote;
  if (remote === null) return "tool";
  if (remote.host === null) return null;
  return remote.host.kind === "git" ? "tool" : "mirror";
}

/**
 * The host an address names, as the API recognizes it before asking (ADR 0029); null for any other,
 * recognized once linked.
 */
export function hostOfAddress(url: string): RepositoryHost | null {
  try {
    const name = new URL(url.trim()).hostname.toLowerCase();
    if (name === "github.com" || name === "www.github.com") return "github";
    if (name === "gitlab.com" || name === "www.gitlab.com") return "gitlab";
    return null;
  } catch {
    return null;
  }
}

/** How a project gets its repository, as its fields hold it. */
export interface RepositoryStart {
  start: "empty" | "remote";
  defaultBranch: string;
  url: string;
  token: string;
}

export const NEW_START: RepositoryStart = {
  start: "empty",
  defaultBranch: "main",
  url: "",
  token: "",
};

/**
 * The body of `PUT /repository`: no remote for an empty address, no token for an empty one, and
 * the branch only for a new monorepo. A repository that exists keeps its own: its field is hidden,
 * and what it still holds must not stop the form.
 */
export function startBody({ start, defaultBranch, url, token }: RepositoryStart) {
  return {
    start,
    ...(start === "empty" ? { defaultBranch } : {}),
    ...(url.trim() === "" && start === "empty"
      ? {}
      : { remote: { url, ...(token.trim() === "" ? {} : { token }) } }),
  };
}

type StartErrors = Partial<Record<"defaultBranch" | "url" | "token", string>>;

/** What is wrong with the fields, by field. */
export function startErrors(value: RepositoryStart): StartErrors {
  const parsed = createRepositorySchema.safeParse(startBody(value));
  if (parsed.success) return {};
  return fieldErrors(parsed.error.issues, ([first, second]) =>
    first === "defaultBranch" ? "defaultBranch" : second === "token" ? "token" : "url",
  );
}

/**
 * The choice of where a project's code starts, and its fields: a new monorepo on a branch, with
 * an empty remote or none; or a remote that exists.
 */
export function RepositoryStartFields({
  value,
  errors,
  onChange,
}: {
  value: RepositoryStart;
  errors: StartErrors;
  onChange: (value: RepositoryStart) => void;
}) {
  const { t } = useTranslation(["repository", "projects"]);
  const id = useId();
  const empty = value.start === "empty";
  const set = (change: Partial<RepositoryStart>) => onChange({ ...value, ...change });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <span id={`${id}-start`} className="text-sm font-medium">
          {t("start.title")}
        </span>
        <Segmented
          label={t("start.title")}
          value={value.start}
          options={[
            { value: "empty", label: t("projects:new.scratch") },
            { value: "remote", label: t("projects:new.link") },
          ]}
          onChange={(start) => set({ start })}
          aria-describedby={`${id}-start-hint`}
        />
        <p id={`${id}-start-hint`} className="text-sm text-muted-foreground">
          {empty ? t("start.scratchHint") : t("start.linkHint")}
        </p>
      </div>
      {empty && (
        <Field data-invalid={errors.defaultBranch !== undefined}>
          <FieldLabel htmlFor={`${id}-branch`}>{t("projects:new.mainBranch")}</FieldLabel>
          <Input
            id={`${id}-branch`}
            value={value.defaultBranch}
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            aria-invalid={errors.defaultBranch !== undefined}
            onChange={(event) => set({ defaultBranch: event.target.value })}
          />
          {errors.defaultBranch !== undefined && (
            <FieldError errors={[{ message: errors.defaultBranch }]} />
          )}
        </Field>
      )}
      <RemoteFields
        url={value.url}
        token={value.token}
        errors={errors}
        optional={empty}
        onChange={(remote) => set(remote)}
      />
      {empty && value.url.trim() === "" && (
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-status-waiting" />
          {t("start.noRemoteHint")}
        </p>
      )}
    </div>
  );
}

/** The address of a remote and its token. */
function RemoteFields({
  url,
  token,
  errors,
  optional,
  onChange,
}: {
  url: string;
  token: string;
  errors: StartErrors;
  /** The address may stay empty: then the project has no remote. */
  optional: boolean;
  onChange: (value: { url: string; token: string }) => void;
}) {
  const { t } = useTranslation(["repository", "projects"]);
  const id = useId();
  return (
    <div className="grid gap-4 @lg/page:grid-cols-2">
      <Field data-invalid={errors.url !== undefined}>
        <FieldLabel htmlFor={`${id}-url`}>
          {optional ? (
            <Trans
              t={t}
              i18nKey="remote.urlOptional"
              components={{ optional: <span className="font-normal text-muted-foreground" /> }}
            />
          ) : (
            t("projects:new.url")
          )}
        </FieldLabel>
        <Input
          id={`${id}-url`}
          type="url"
          value={url}
          placeholder="https://github.com/equipe/projet.git"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={errors.url !== undefined}
          aria-describedby={`${id}-url-hint`}
          onChange={(event) => onChange({ url: event.target.value, token })}
        />
        <FieldDescription id={`${id}-url-hint`}>
          {optional ? t("remote.urlOptionalHint") : t("remote.urlHint")}
        </FieldDescription>
        {errors.url !== undefined && <FieldError errors={[{ message: errors.url }]} />}
      </Field>
      <TokenField
        value={token}
        error={errors.token}
        host={hostOfAddress(url)}
        onChange={(value) => onChange({ url, token: value })}
      />
    </div>
  );
}

/** The rights a token needs, at the host it is for (ADR 0029). */
function tokenRights(host: RepositoryHost | null) {
  switch (host) {
    case "github":
      return i18n.t("repository:token.rights.github");
    case "gitlab":
      // Its merge requests need the scope `api`, which reaches every project of its account: a
      // project's token keeps it to this one.
      return i18n.t("repository:token.rights.gitlab");
    case "gitea":
    case "forgejo":
      // Their pull requests are under the scope of repositories, with the files.
      return i18n.t("repository:token.rights.gitea", { host: HOST_NAMES[host] });
    default:
      return i18n.t("repository:token.rights.other");
  }
}

export function TokenField({
  value,
  error,
  label,
  host,
  onChange,
}: {
  value: string;
  error: string | undefined;
  label?: string;
  /** The host of the repository, known or read from its address: it says the rights to give. */
  host: RepositoryHost | null;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation("repository");
  const id = useId();
  return (
    <Field data-invalid={error !== undefined}>
      <FieldLabel htmlFor={`${id}-token`}>{label ?? t("token.label")}</FieldLabel>
      <Input
        id={`${id}-token`}
        type="password"
        value={value}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={error !== undefined}
        aria-describedby={`${id}-token-hint`}
        onChange={(event) => onChange(event.target.value)}
      />
      <FieldDescription id={`${id}-token-hint`}>
        {tokenRights(host)} {t("token.hidden")}
      </FieldDescription>
      {error !== undefined && <FieldError errors={[{ message: error }]} />}
    </Field>
  );
}

/** The repository in the page's cache, as the last answer gave it. */
function useKeepRepository(projectId: string) {
  const queryClient = useQueryClient();
  return (repository: Repository) =>
    queryClient.setQueryData(getGetRepositoryQueryKey(projectId), repository);
}

/**
 * The repository of a project: how it starts when it has none; its remote, its token and its
 * branches once it has one.
 */
export function RepositorySection({ project }: { project: Project }) {
  const { t } = useTranslation(["repository", "projects"]);
  const id = useId();
  const query = useGetRepository(project.id);
  return (
    <section
      id="depot"
      aria-labelledby={`${id}-title`}
      className="flex scroll-mt-[calc(var(--header-h)+1rem)] flex-col gap-4 rounded-xl border bg-card p-4"
    >
      <h2 id={`${id}-title`} className="text-base font-semibold">
        {t("projects:settings.tabs.repository")}
      </h2>
      <QueryState query={query} loading={t("loading")} error={t("failed")}>
        {(repository) =>
          repository.createdAt === null ? (
            <StartRepository project={project} />
          ) : (
            <RepositoryDetails
              project={project}
              repository={repository}
              onRetry={() => void query.refetch()}
            />
          )
        }
      </QueryState>
      <EnvironmentBranches project={project} repository={query.data} />
    </section>
  );
}

/** The environments a promotion moves the branch of (ADR 0029): `dev` to Staging, then to Production. */
const PROMOTED = new Set(["staging", "production"]);

/**
 * The branch of each environment, and whether it is protected: read here, set in the form of the
 * environment (ADR 0020). A branch the repository does not have is said, once its branches are
 * read: with the executor down, nothing is known of them.
 */
function EnvironmentBranches({
  project,
  repository,
}: {
  project: Project;
  repository: Repository | undefined;
}) {
  const { t } = useTranslation(["repository", "common"]);
  const id = useId();
  if (project.environments.length === 0) return null;
  const branches = repository?.workspace?.branches;
  const names = branches === undefined ? null : new Set(branches.map((branch) => branch.name));
  const held = repository === undefined ? null : mergeRequestsOf(repository);
  return (
    <div className="flex flex-col gap-2">
      <h3 id={`${id}-title`} className="text-sm font-semibold">
        {t("branches.ofEnvironments")}
      </h3>
      {/* At 320 px, its four columns hold beside each other with these gaps. */}
      <table aria-labelledby={`${id}-title`} className="w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr>
            <th className="py-1 pr-2 font-medium">{t("common:words.environment")}</th>
            <th className="py-1 pr-2 font-medium">{t("common:fields.branch")}</th>
            <th className="py-1 pr-2 font-medium">{t("branches.protected")}</th>
            <th className="py-1 font-medium">
              <span className="sr-only">{t("branches.setting")}</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {project.environments.map((environment) => (
            <tr key={environment.id}>
              <td className="py-1.5 pr-2">{environment.name}</td>
              <td className="py-1.5 pr-2 font-mono">
                {environment.branch === null ? (
                  <span className="text-muted-foreground">—</span>
                ) : (
                  <span>{environment.branch}</span>
                )}
                {environment.branch !== null &&
                  names !== null &&
                  !names.has(environment.branch) && (
                    <>
                      {" "}
                      <span className="font-sans text-xs text-muted-foreground">
                        {held !== null && PROMOTED.has(environment.slug)
                          ? t("branches.absentUntilPromotion")
                          : t("branches.absent")}
                      </span>
                    </>
                  )}
              </td>
              <td className="py-1.5 pr-2">
                {environment.protected ? t("common:yes") : t("common:no")}
              </td>
              <td className="py-1.5 text-right">
                <Link
                  {...environmentSettingsLink({
                    project: project.slug,
                    environment: environment.slug,
                  })}
                  className={cn("hit-area", textLink)}
                >
                  <Trans
                    t={t}
                    i18nKey="branches.edit"
                    values={{ name: environment.name }}
                    components={{ hidden: <span className="sr-only" /> }}
                  />
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">{t("branches.hint")}</p>
    </div>
  );
}

function StartRepository({ project }: { project: Project }) {
  const { t } = useTranslation(["repository", "projects"]);
  const keep = useKeepRepository(project.id);
  const queryClient = useQueryClient();
  const [value, setValue] = useState(NEW_START);
  const [errors, setErrors] = useState<StartErrors>({});
  const [failure, setFailure] = useState<string>();
  const [sending, setSending] = useState(false);
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={async (event) => {
        event.preventDefault();
        setFailure(undefined);
        const found = startErrors(value);
        setErrors(found);
        if (Object.keys(found).length > 0) return;
        setSending(true);
        try {
          keep(await createRepository(project.id, createRepositorySchema.parse(startBody(value))));
          // Production now follows the main branch of the repository (J7): its row says so.
          void queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
        } catch (error) {
          setFailure(repositoryRefusal(error));
        } finally {
          setSending(false);
        }
      }}
    >
      <p className="text-sm">{t("none")}</p>
      <RepositoryStartFields value={value} errors={errors} onChange={setValue} />
      <FormError message={failure} />
      <div className="flex justify-end">
        <Button type="submit" disabled={sending}>
          {sending ? t("creating") : t("projects:new.createRepository")}
        </Button>
      </div>
    </form>
  );
}

function RepositoryDetails({
  project,
  repository,
  onRetry,
}: {
  project: Project;
  repository: Repository;
  onRetry: () => void;
}) {
  const { t } = useTranslation(["repository", "common"]);
  return (
    <div className="flex flex-col gap-5">
      {repository.remote === null ? (
        <LinkRemote project={project} />
      ) : (
        <RemoteDetails project={project} repository={repository} />
      )}
      {repository.workspace === null ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
          <p className="text-sm">{t("branches.unreadable")}</p>
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw aria-hidden /> {t("common:actions.retry")}
          </Button>
        </div>
      ) : (
        <Branches
          project={project}
          workspace={repository.workspace}
          downloadable={repository.remote === null}
        />
      )}
      <CommitConventionSetting
        project={project}
        convention={repository.commitConvention as CommitConvention}
      />
    </div>
  );
}

const CONVENTION_KINDS = [
  "none",
  "conventional",
  "pattern",
] as const satisfies CommitConvention["kind"][];

/**
 * The convention the titles of the commits of the project follow (ADR 0020): checked in the
 * window of the commit, and refused by the server. The commits of the tool are not held to it.
 */
function CommitConventionSetting({
  project,
  convention,
}: {
  project: Project;
  convention: CommitConvention;
}) {
  const { t } = useTranslation(["repository", "common"]);
  const id = useId();
  const keep = useKeepRepository(project.id);
  const [kind, setKind] = useState(convention.kind);
  const [pattern, setPattern] = useState(convention.kind === "pattern" ? convention.pattern : "");
  const [error, setError] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [sending, setSending] = useState(false);
  const [saved, setSaved] = useState(false);
  const unchanged =
    kind === convention.kind &&
    (kind !== "pattern" || pattern === (convention as { pattern?: string }).pattern);
  return (
    <form
      noValidate
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-3"
      onSubmit={async (event) => {
        event.preventDefault();
        setFailure(undefined);
        setSaved(false);
        const parsed = commitConventionSchema.safeParse(
          kind === "pattern" ? { kind, pattern } : { kind },
        );
        if (!parsed.success) {
          setError(parsed.error.issues[0]?.message);
          return;
        }
        setError(undefined);
        setSending(true);
        try {
          keep(await setCommitConvention(project.id, parsed.data));
          setSaved(true);
        } catch (failed) {
          setFailure(repositoryRefusal(failed));
        } finally {
          setSending(false);
        }
      }}
    >
      <h3 id={`${id}-title`} className="text-sm font-semibold">
        {t("convention.title")}
      </h3>
      <Segmented
        label={t("convention.label")}
        value={kind}
        options={CONVENTION_KINDS.map((each) => ({
          value: each,
          label: t(`convention.kinds.${each}`),
        }))}
        onChange={(next) => {
          setKind(next);
          setSaved(false);
        }}
        aria-describedby={`${id}-hint`}
      />
      {kind === "pattern" && (
        <Field data-invalid={error !== undefined}>
          <FieldLabel htmlFor={`${id}-pattern`}>{t("convention.kinds.pattern")}</FieldLabel>
          <Input
            id={`${id}-pattern`}
            value={pattern}
            className="font-mono"
            placeholder="^\\[[A-Z]+-\\d+\\] "
            aria-invalid={error !== undefined}
            onChange={(event) => {
              setPattern(event.target.value);
              setSaved(false);
            }}
          />
          <FieldDescription>{t("convention.patternHint")}</FieldDescription>
          {error !== undefined && <FieldError errors={[{ message: error }]} />}
        </Field>
      )}
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {t(`convention.hints.${kind}`)} {t("convention.toolExempt")}
      </p>
      <FormError message={failure} />
      <div className="flex items-center justify-end gap-3">
        {saved && (
          <p role="status" className="text-sm text-muted-foreground">
            {t("common:saved")}
          </p>
        )}
        <Button type="submit" size="sm" disabled={sending || unchanged}>
          {sending ? t("common:saving") : t("common:actions.save")}
        </Button>
      </div>
    </form>
  );
}

function LinkRemote({ project }: { project: Project }) {
  const { t } = useTranslation("repository");
  const keep = useKeepRepository(project.id);
  const [remote, setRemote] = useState({ url: "", token: "" });
  const [errors, setErrors] = useState<StartErrors>({});
  const [failure, setFailure] = useState<string>();
  const [sending, setSending] = useState(false);
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={async (event) => {
        event.preventDefault();
        setFailure(undefined);
        const body = {
          url: remote.url,
          ...(remote.token.trim() === "" ? {} : { token: remote.token }),
        };
        const parsed = remoteSchema.safeParse(body);
        if (!parsed.success) {
          setErrors(
            fieldErrors(parsed.error.issues, ([first]) => (first === "token" ? "token" : "url")),
          );
          return;
        }
        setErrors({});
        setSending(true);
        try {
          keep(await linkRemote(project.id, parsed.data));
        } catch (error) {
          setFailure(repositoryRefusal(error));
        } finally {
          setSending(false);
        }
      }}
    >
      {/* That the code has no remote, the state of the project says it in the header. */}
      <p className="text-sm text-muted-foreground">{t("remote.linkHint")}</p>
      <RemoteFields
        url={remote.url}
        token={remote.token}
        errors={errors}
        optional={false}
        onChange={setRemote}
      />
      <FormError message={failure} />
      <div className="flex justify-end">
        <Button type="submit" disabled={sending}>
          {sending ? t("remote.pushing") : t("remote.link")}
        </Button>
      </div>
    </form>
  );
}

function RemoteDetails({ project, repository }: { project: Project; repository: Repository }) {
  const { t } = useTranslation("repository");
  const keep = useKeepRepository(project.id);
  const remote = repository.remote!;
  const [fetching, setFetching] = useState(false);
  const [fetchFailure, setFetchFailure] = useState<string>();
  const [replacing, setReplacing] = useState(false);
  const [choosing, setChoosing] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      <dl className="grid gap-x-4 gap-y-2 text-sm @lg/page:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">{t("remote.address")}</dt>
        <dd className="min-w-0 font-mono break-all">{remote.url}</dd>
        <dt className="text-muted-foreground">{t("remote.host")}</dt>
        <dd>
          {remote.host === null ? (
            t("remote.hostUnknown")
          ) : (
            <>
              {remote.host.chosen
                ? t("remote.hostChosen", { host: HOST_NAMES[remote.host.kind] })
                : t("remote.hostRecognised", { host: HOST_NAMES[remote.host.kind] })}{" "}
              <span className="mt-0.5 block text-xs text-muted-foreground">
                {remote.host.kind === "git"
                  ? t("remote.heldByTool")
                  : t("remote.heldByHost", { host: HOST_NAMES[remote.host.kind] })}
              </span>
            </>
          )}
        </dd>
        <dt className="text-muted-foreground">{t("token.short")}</dt>
        <dd>
          {remote.tokenHint === null ? (
            t("token.none")
          ) : (
            <Trans
              t={t}
              i18nKey="token.masked"
              values={{ end: remote.tokenHint }}
              components={{
                code: <code className="font-mono" />,
                date: <Time value={remote.tokenSetAt} />,
              }}
            />
          )}
        </dd>
        <dt className="text-muted-foreground">{t("remote.lastFetch")}</dt>
        <dd>
          <Time value={repository.fetchedAt} />
        </dd>
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={fetching}
          onClick={async () => {
            setFetchFailure(undefined);
            setFetching(true);
            try {
              keep(await fetchRepository(project.id));
            } catch (error) {
              setFetchFailure(repositoryRefusal(error));
            } finally {
              setFetching(false);
            }
          }}
        >
          <RefreshCw aria-hidden /> {fetching ? t("remote.fetching") : t("remote.fetch")}
        </Button>
        {!replacing && (
          <Button type="button" variant="outline" size="sm" onClick={() => setReplacing(true)}>
            {remote.tokenHint === null ? t("token.give") : t("token.replace")}
          </Button>
        )}
        {!choosing && (
          <Button type="button" variant="outline" size="sm" onClick={() => setChoosing(true)}>
            {t("remote.correctHost")}
          </Button>
        )}
      </div>
      <FormError message={fetchFailure} />
      {choosing && (
        <ChooseHost
          project={project}
          current={remote.host?.kind ?? null}
          onDone={(repository) => {
            if (repository) keep(repository);
            setChoosing(false);
          }}
        />
      )}
      {replacing && (
        <ReplaceToken
          project={project}
          host={remote.host?.kind ?? hostOfAddress(remote.url)}
          onDone={(repository) => {
            if (repository) keep(repository);
            setReplacing(false);
          }}
        />
      )}
    </div>
  );
}

/**
 * The host of the remote, chosen by hand when the tool got it wrong, or recognized again from its
 * address and its token (ADR 0029). A refusal keeps the host as it was.
 */
function ChooseHost({
  project,
  current,
  onDone,
}: {
  project: Project;
  current: RepositoryHost | null;
  onDone: (repository?: Repository) => void;
}) {
  const { t } = useTranslation(["repository", "common"]);
  const id = useId();
  const [choice, setChoice] = useState<SetRepositoryHostBodyHost>(current ?? "auto");
  const [failure, setFailure] = useState<string>();
  const [sending, setSending] = useState(false);
  return (
    <form
      noValidate
      className="flex flex-col gap-3 rounded-lg border p-3"
      onSubmit={async (event) => {
        event.preventDefault();
        setFailure(undefined);
        setSending(true);
        try {
          onDone(await setRepositoryHost(project.id, { host: choice }));
        } catch (failed) {
          setFailure(repositoryRefusal(failed));
        } finally {
          setSending(false);
        }
      }}
    >
      <Field>
        <FieldLabel htmlFor={`${id}-host`}>{t("remote.host")}</FieldLabel>
        <Select
          id={`${id}-host`}
          value={choice}
          aria-describedby={`${id}-host-hint`}
          onChange={(event) => setChoice(event.target.value as SetRepositoryHostBodyHost)}
        >
          {REPOSITORY_HOSTS.map((kind) => (
            <option key={kind} value={kind}>
              {HOST_NAMES[kind]}
            </option>
          ))}
          <option value="auto">{t("remote.recogniseHost")}</option>
        </Select>
        <FieldDescription id={`${id}-host-hint`}>{t("remote.recogniseHint")}</FieldDescription>
      </Field>
      <FormError message={failure} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={() => onDone()}>
          {t("common:actions.cancel")}
        </Button>
        <Button type="submit" disabled={sending}>
          {sending ? (
            t("common:saving")
          ) : (
            <Trans
              t={t}
              i18nKey="remote.saveHost"
              components={{ hidden: <span className="sr-only" /> }}
            />
          )}
        </Button>
      </div>
    </form>
  );
}

function ReplaceToken({
  project,
  host,
  onDone,
}: {
  project: Project;
  host: RepositoryHost | null;
  onDone: (repository?: Repository) => void;
}) {
  const { t } = useTranslation(["repository", "common"]);
  const [token, setToken] = useState("");
  const [error, setError] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [sending, setSending] = useState(false);
  return (
    <form
      noValidate
      className="flex flex-col gap-3 rounded-lg border p-3"
      onSubmit={async (event) => {
        event.preventDefault();
        setFailure(undefined);
        const parsed = repositoryTokenSchema.safeParse(token);
        if (!parsed.success) {
          setError(parsed.error.issues[0]?.message);
          return;
        }
        setError(undefined);
        setSending(true);
        try {
          onDone(await replaceRepositoryToken(project.id, { token: parsed.data }));
        } catch (failed) {
          setFailure(repositoryRefusal(failed));
        } finally {
          setSending(false);
        }
      }}
    >
      <TokenField
        label={t("token.new")}
        value={token}
        error={error}
        host={host}
        onChange={setToken}
      />
      <p className="text-sm text-muted-foreground">{t("token.checkHint")}</p>
      <FormError message={failure} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={() => onDone()}>
          {t("common:actions.cancel")}
        </Button>
        <Button type="submit" disabled={sending}>
          {sending ? t("common:checking") : t("common:actions.replace")}
        </Button>
      </div>
    </form>
  );
}

function Branches({
  project,
  workspace,
  downloadable,
}: {
  project: Project;
  workspace: NonNullable<Repository["workspace"]>;
  /** No remote: no clone gets the code of a branch, which is downloaded here instead. */
  downloadable: boolean;
}) {
  const { t } = useTranslation(["repository", "common"]);
  const id = useId();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [from, setFrom] = useState(workspace.defaultBranch);
  const [error, setError] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [sending, setSending] = useState(false);
  const source = workspace.branches.some((branch) => branch.name === from)
    ? from
    : workspace.branches[0]?.name;
  return (
    <div className="flex flex-col gap-3">
      <h3 id={`${id}-branches`} className="text-sm font-semibold">
        {t("branches.title")}
      </h3>
      {workspace.branches.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("branches.empty")}</p>
      ) : (
        <ul aria-labelledby={`${id}-branches`} className="flex flex-col divide-y rounded-lg border">
          {workspace.branches.map((branch) => (
            <li key={branch.name} className="flex items-center justify-between gap-3 px-3 py-2">
              <span className="flex min-w-0 items-center gap-2">
                <GitBranch aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate font-mono text-sm">{branch.name}</span>
                {branch.name === workspace.defaultBranch && (
                  <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs">
                    {t("common:defaultBranch")}
                  </span>
                )}
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <code className="font-mono text-xs text-muted-foreground" title={branch.head}>
                  {branch.head.slice(0, 7)}
                </code>
                {downloadable && (
                  <a
                    href={getReadRepositoryArchiveUrl(project.id, { branch: branch.name })}
                    download
                    aria-label={t("branches.download", { name: branch.name })}
                    title={t("branches.downloadHint", { name: branch.name })}
                    className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
                  >
                    <Download aria-hidden />
                  </a>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {source !== undefined && (
        <form
          noValidate
          className="flex flex-col gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            setFailure(undefined);
            const parsed = newBranchSchema.safeParse({ name, from: source });
            if (!parsed.success) {
              setError(parsed.error.issues[0]?.message);
              return;
            }
            setError(undefined);
            setSending(true);
            try {
              await createRepositoryBranch(project.id, parsed.data);
              setName("");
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
          <div className="grid items-start gap-3 @lg/page:grid-cols-[1fr_auto_auto]">
            <Field data-invalid={error !== undefined}>
              <FieldLabel htmlFor={`${id}-name`}>{t("branches.new")}</FieldLabel>
              <Input
                id={`${id}-name`}
                value={name}
                placeholder="feature/commandes"
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                aria-invalid={error !== undefined}
                onChange={(event) => setName(event.target.value)}
              />
              {error !== undefined && <FieldError errors={[{ message: error }]} />}
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-from`}>{t("branches.from")}</FieldLabel>
              <Select
                id={`${id}-from`}
                value={source}
                className="font-mono"
                onChange={(event) => setFrom(event.target.value)}
              >
                {workspace.branches.map((branch) => (
                  <option key={branch.name} value={branch.name}>
                    {branch.name}
                  </option>
                ))}
              </Select>
            </Field>
            {/* Down by the height of a label and the gap under it: level with the fields, even
                while the name says its error under it. */}
            <Button
              type="submit"
              variant="outline"
              disabled={sending}
              className="@lg/page:mt-[calc(var(--text-sm)*var(--leading-snug)+--spacing(2))]"
            >
              {sending ? t("common:creating") : t("branches.create")}
            </Button>
          </div>
          <FormError message={failure} />
        </form>
      )}
    </div>
  );
}
