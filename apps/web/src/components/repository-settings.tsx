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
      return "Le serveur d'exécution ne répond pas : réessayez dans un instant.";
    case "remote_auth":
      return "Le dépôt distant refuse le jeton : il doit pouvoir lire et pousser sur ce dépôt.";
    case "remote_unreachable":
      return "Le dépôt distant ne répond pas : vérifiez son adresse.";
    case "remote_failed":
      return "Le dépôt distant a refusé l'opération.";
    case "remote_moved":
      return "Le dépôt distant a changé : récupérez-le, puis recommencez.";
    case "remote_not_empty":
      return "Ce dépôt n'est pas vide : donnez un dépôt vide, ou partez d'un dépôt existant.";
    case "has_remote":
      return "Ce projet a déjà un dépôt distant.";
    case "no_remote":
      return "Ce projet n'a pas de dépôt distant.";
    case "workspace_exists":
      return "Ce projet a déjà un dépôt.";
    case "branch_exists":
      return "Cette branche existe déjà.";
    case "branch_moved":
      return "La branche a changé entre-temps : rechargez la page.";
    case "not_found":
      return "Introuvable : la branche n'existe pas, ou plus.";
    case "branch_protected":
      return "Lecture seule : branche protégée.";
    case "file_exists":
      return "Ce fichier existe déjà sur la branche, ou en brouillon.";
    case "draft_changed":
      return "Le brouillon a été enregistré ailleurs entre-temps (un autre onglet, ou une autre personne) : recommencez.";
    case "dev_unavailable":
      return "Le serveur d'exécution n'a pas de base pour Dev : réglez DEV_DATABASE_URL et DEV_VALKEY_URL.";
    case "host_forbidden":
      // A token without the right, or the limit of calls reached: the host's words tell which.
      return `L'hébergeur refuse${said ? ` : « ${said} »` : ""}. Le jeton doit pouvoir lire, ouvrir et fusionner ses demandes de fusion : remplacez-le s'il ne le peut pas.`;
    case "host_refused":
      return `L'hébergeur a refusé${said ? ` : « ${said} »` : ", sans dire pourquoi"}. Rien n'a changé.`;
    case "target_absent":
      return "La cible n'existe pas chez l'hébergeur : une demande a besoin d'une branche cible. Créez-la d'abord.";
    case "fork_request":
      return "Cette demande vient d'un fork, la branche d'un autre dépôt : elle se relit et se fusionne chez l'hébergeur.";
    default:
      return errorMessage(failed);
  }
}

/** The name of each host, as the page says it. */
export const HOST_NAMES: Record<RepositoryHost, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  gitea: "Gitea",
  forgejo: "Forgejo",
  git: "Serveur git sans interface",
};

/** The hosts whose merge requests the tool mirrors (ADR 0029): Gitea and Forgejo come next. */
const MIRRORED = new Set<RepositoryHost>(["github", "gitlab"]);

/**
 * Who holds the merge requests of a repository (ADR 0029): the tool, with no remote or a git
 * server with none of its own; its host, which the tool mirrors; or its host alone, while the tool
 * does not mirror it yet. Null while its host is not recognized: it is at the first request.
 */
export function mergeRequestsOf(repository: Repository): "tool" | "mirror" | "host" | null {
  const remote = repository.remote;
  if (remote === null) return "tool";
  if (remote.host === null) return null;
  if (remote.host.kind === "git") return "tool";
  return MIRRORED.has(remote.host.kind) ? "mirror" : "host";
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
  const id = useId();
  const empty = value.start === "empty";
  const set = (change: Partial<RepositoryStart>) => onChange({ ...value, ...change });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <span id={`${id}-start`} className="text-sm font-medium">
          Point de départ
        </span>
        <Segmented
          label="Point de départ"
          value={value.start}
          options={[
            { value: "empty", label: "Partir de zéro" },
            { value: "remote", label: "Relier un dépôt existant" },
          ]}
          onChange={(start) => set({ start })}
          aria-describedby={`${id}-start-hint`}
        />
        <p id={`${id}-start-hint`} className="text-sm text-muted-foreground">
          {empty
            ? "L'outil écrit un monorepo de départ, avec la première API du projet, et le commite."
            : "Un monorepo créé par l'outil, ou écrit à la main avec ses conventions : l'outil en reprend toutes les branches."}
        </p>
      </div>
      {empty && (
        <Field data-invalid={errors.defaultBranch !== undefined}>
          <FieldLabel htmlFor={`${id}-branch`}>Branche principale</FieldLabel>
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
          Sans dépôt distant, le code ne vit que dans le serveur d'exécution : l'outil vous le
          rappellera tant qu'il n'est pas relié.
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
  const id = useId();
  return (
    <div className="grid gap-4 @lg/page:grid-cols-2">
      <Field data-invalid={errors.url !== undefined}>
        <FieldLabel htmlFor={`${id}-url`}>
          Adresse du dépôt
          {optional && <span className="font-normal text-muted-foreground"> (facultatif)</span>}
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
          {optional
            ? "Un dépôt vide, chez n'importe quel hébergeur ; vide : le projet démarre sans dépôt distant."
            : "En https, chez n'importe quel hébergeur."}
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
      return "Droits nécessaires : lire et pousser sur ce dépôt, et ses pull requests. Sur GitHub, un jeton à grain fin avec « Contents » et « Pull requests » en lecture et écriture, rien d'autre.";
    case "gitlab":
      // Its merge requests need the scope `api`, which reaches every project of its account: a
      // project's token keeps it to this one.
      return "Droits nécessaires : lire et pousser sur ce dépôt, et ses merge requests. Sur GitLab, un jeton avec la portée « api » ; un jeton de projet la limite à ce dépôt, avec un rôle qui peut fusionner dans ses branches protégées.";
    default:
      return "Droits nécessaires : lire et pousser sur ce dépôt, rien d'autre.";
  }
}

export function TokenField({
  value,
  error,
  label = "Jeton d'accès",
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
  const id = useId();
  return (
    <Field data-invalid={error !== undefined}>
      <FieldLabel htmlFor={`${id}-token`}>{label}</FieldLabel>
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
        {tokenRights(host)} Il est chiffré, et ne revient jamais à la page.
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
  const id = useId();
  const query = useGetRepository(project.id);
  return (
    <section
      id="depot"
      aria-labelledby={`${id}-title`}
      className="flex scroll-mt-[calc(var(--header-h)+1rem)] flex-col gap-4 rounded-xl border bg-card p-4"
    >
      <h2 id={`${id}-title`} className="text-base font-semibold">
        Dépôt
      </h2>
      <QueryState
        query={query}
        loading="Chargement du dépôt…"
        error="Le dépôt n'a pas pu se lire : le serveur de l'outil n'a pas répondu."
      >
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
  const id = useId();
  if (project.environments.length === 0) return null;
  const branches = repository?.workspace?.branches;
  const names = branches === undefined ? null : new Set(branches.map((branch) => branch.name));
  const held = repository === undefined ? null : mergeRequestsOf(repository);
  return (
    <div className="flex flex-col gap-2">
      <h3 id={`${id}-title`} className="text-sm font-semibold">
        Branches des environnements
      </h3>
      {/* At 320 px, its four columns hold beside each other with these gaps. */}
      <table aria-labelledby={`${id}-title`} className="w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr>
            <th className="py-1 pr-2 font-medium">Environnement</th>
            <th className="py-1 pr-2 font-medium">Branche</th>
            <th className="py-1 pr-2 font-medium">Protégé</th>
            <th className="py-1 font-medium">
              <span className="sr-only">Réglage</span>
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
                        {(held === "tool" || held === "mirror") && PROMOTED.has(environment.slug)
                          ? "absente : créée à la première promotion"
                          : "absente du dépôt"}
                      </span>
                    </>
                  )}
              </td>
              <td className="py-1.5 pr-2">{environment.protected ? "oui" : "non"}</td>
              <td className="py-1.5 text-right">
                <Link
                  {...environmentSettingsLink({
                    project: project.slug,
                    environment: environment.slug,
                  })}
                  className={cn("hit-area", textLink)}
                >
                  Modifier<span className="sr-only"> {environment.name}</span>
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">
        La branche et la protection se règlent dans le formulaire de chaque environnement. Une
        branche protégée s'ouvre en lecture seule dans l'éditeur.
      </p>
    </div>
  );
}

function StartRepository({ project }: { project: Project }) {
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
      <p className="text-sm">Ce projet n'a pas encore de dépôt.</p>
      <RepositoryStartFields value={value} errors={errors} onChange={setValue} />
      <FormError message={failure} />
      <div className="flex justify-end">
        <Button type="submit" disabled={sending}>
          {sending ? "Création du dépôt…" : "Créer le dépôt"}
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
  return (
    <div className="flex flex-col gap-5">
      {repository.remote === null ? (
        <LinkRemote project={project} />
      ) : (
        <RemoteDetails project={project} repository={repository} />
      )}
      {repository.workspace === null ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
          <p className="text-sm">
            Le serveur d'exécution ne répond pas : les branches ne se lisent pas pour l'instant.
          </p>
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw aria-hidden /> Réessayer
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

const CONVENTION_KINDS: { value: CommitConvention["kind"]; label: string }[] = [
  { value: "none", label: "Aucune" },
  { value: "conventional", label: "Conventional Commits" },
  { value: "pattern", label: "Expression régulière" },
];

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
        Convention des commits
      </h3>
      <Segmented
        label="Convention des titres de commit"
        value={kind}
        options={CONVENTION_KINDS}
        onChange={(next) => {
          setKind(next);
          setSaved(false);
        }}
        aria-describedby={`${id}-hint`}
      />
      {kind === "pattern" && (
        <Field data-invalid={error !== undefined}>
          <FieldLabel htmlFor={`${id}-pattern`}>Expression régulière</FieldLabel>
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
          <FieldDescription>
            Une expression de JavaScript, que le titre du commit doit vérifier.
          </FieldDescription>
          {error !== undefined && <FieldError errors={[{ message: error }]} />}
        </Field>
      )}
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {kind === "conventional"
          ? "Le titre de chaque commit s'écrit type(portée): description, comme « feat(commandes): prévenir le client »."
          : kind === "pattern"
            ? "Le titre de chaque commit, sa première ligne, doit vérifier cette expression."
            : "Les titres des commits s'écrivent librement."}{" "}
        Les commits que l'outil écrit lui-même (ses migrations) n'y sont pas tenus.
      </p>
      <FormError message={failure} />
      <div className="flex items-center justify-end gap-3">
        {saved && (
          <p role="status" className="text-sm text-muted-foreground">
            Enregistré.
          </p>
        )}
        <Button type="submit" size="sm" disabled={sending || unchanged}>
          {sending ? "Enregistrement…" : "Enregistrer"}
        </Button>
      </div>
    </form>
  );
}

function LinkRemote({ project }: { project: Project }) {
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
      <p className="text-sm text-muted-foreground">
        Reliez un dépôt vide : l'outil y pousse toutes les branches.
      </p>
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
          {sending ? "Envoi des branches…" : "Relier le dépôt"}
        </Button>
      </div>
    </form>
  );
}

function RemoteDetails({ project, repository }: { project: Project; repository: Repository }) {
  const keep = useKeepRepository(project.id);
  const remote = repository.remote!;
  const [fetching, setFetching] = useState(false);
  const [fetchFailure, setFetchFailure] = useState<string>();
  const [replacing, setReplacing] = useState(false);
  const [choosing, setChoosing] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      <dl className="grid gap-x-4 gap-y-2 text-sm @lg/page:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">Adresse</dt>
        <dd className="min-w-0 font-mono break-all">{remote.url}</dd>
        <dt className="text-muted-foreground">Hébergeur</dt>
        <dd>
          {remote.host === null ? (
            "Pas encore reconnu : il le sera à sa première demande de fusion."
          ) : (
            <>
              {HOST_NAMES[remote.host.kind]} · {remote.host.chosen ? "choisi" : "reconnu"}{" "}
              <span className="mt-0.5 block text-xs text-muted-foreground">
                {remote.host.kind === "git"
                  ? "L'outil tient ses demandes de fusion, puis pousse la branche fusionnée."
                  : MIRRORED.has(remote.host.kind)
                    ? `Ses demandes de fusion sont celles de ${HOST_NAMES[remote.host.kind]} : l'outil les lit, les ouvre et les fusionne là-bas.`
                    : `Ses demandes de fusion se font sur ${HOST_NAMES[remote.host.kind]}.`}
              </span>
            </>
          )}
        </dd>
        <dt className="text-muted-foreground">Jeton</dt>
        <dd>
          {remote.tokenHint === null ? (
            "Aucun : le dépôt se lit sans jeton, et l'outil ne peut pas y pousser."
          ) : (
            <>
              Masqué, se terminant par <code className="font-mono">{remote.tokenHint}</code> ·
              ajouté <Time value={remote.tokenSetAt} />
            </>
          )}
        </dd>
        <dt className="text-muted-foreground">Dernière récupération</dt>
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
          <RefreshCw aria-hidden /> {fetching ? "Récupération…" : "Récupérer maintenant"}
        </Button>
        {!replacing && (
          <Button type="button" variant="outline" size="sm" onClick={() => setReplacing(true)}>
            {remote.tokenHint === null ? "Donner un jeton" : "Remplacer le jeton"}
          </Button>
        )}
        {!choosing && (
          <Button type="button" variant="outline" size="sm" onClick={() => setChoosing(true)}>
            Corriger l'hébergeur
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
        <FieldLabel htmlFor={`${id}-host`}>Hébergeur</FieldLabel>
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
          <option value="auto">Le reconnaître depuis l'adresse</option>
        </Select>
        <FieldDescription id={`${id}-host-hint`}>
          Le reconnaître interroge l'adresse du dépôt, avec son jeton. Un hébergeur inconnu se
          choisit comme un serveur git sans interface.
        </FieldDescription>
      </Field>
      <FormError message={failure} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={() => onDone()}>
          Annuler
        </Button>
        <Button type="submit" disabled={sending}>
          {sending ? "Enregistrement…" : "Enregistrer"}
          <span className="sr-only"> l'hébergeur</span>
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
        label="Nouveau jeton"
        value={token}
        error={error}
        host={host}
        onChange={setToken}
      />
      <p className="text-sm text-muted-foreground">
        L'outil récupère le dépôt avec ce jeton avant de le garder : un jeton refusé n'est jamais
        enregistré.
      </p>
      <FormError message={failure} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={() => onDone()}>
          Annuler
        </Button>
        <Button type="submit" disabled={sending}>
          {sending ? "Vérification…" : "Remplacer"}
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
        Branches
      </h3>
      {workspace.branches.length === 0 ? (
        <p className="text-sm text-muted-foreground">Aucune branche : le dépôt est vide.</p>
      ) : (
        <ul aria-labelledby={`${id}-branches`} className="flex flex-col divide-y rounded-lg border">
          {workspace.branches.map((branch) => (
            <li key={branch.name} className="flex items-center justify-between gap-3 px-3 py-2">
              <span className="flex min-w-0 items-center gap-2">
                <GitBranch aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate font-mono text-sm">{branch.name}</span>
                {branch.name === workspace.defaultBranch && (
                  <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs">par défaut</span>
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
                    aria-label={`Télécharger le code de ${branch.name} (.zip)`}
                    title={`Télécharger le code de ${branch.name} (.zip), sans les changements pas encore commités`}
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
              <FieldLabel htmlFor={`${id}-name`}>Nouvelle branche</FieldLabel>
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
              <FieldLabel htmlFor={`${id}-from`}>Partir de</FieldLabel>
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
              {sending ? "Création…" : "Créer la branche"}
            </Button>
          </div>
          <FormError message={failure} />
        </form>
      )}
    </div>
  );
}
