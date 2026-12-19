import { type ChildProcess, spawn } from "node:child_process";
import { access, chmod, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from "@nestjs/common";
import {
  breakingWithoutVersion,
  indexProject,
  KEPT_VERSION,
  oldVersionUses,
  type ProjectIndex,
  readFile,
  versionStarts,
} from "@repo/element-index";

import { type AppRun, runOf, spawnOf } from "#src/app-run";
import { baseEnv, CommandError, runCommand } from "#src/command";
import { DevBackends, DevUnavailable } from "#src/dev-backends";
import { DEV_MEMORY, DevProcess } from "#src/dev-process";
import { allocatePorts, appId, type DevConfig, devPassword, DevStore } from "#src/dev-store";
import { type AppEnv, ENV } from "#src/env";
import { Isolation, isolationEnabled, projectUser } from "#src/isolation";
import { holdDeploy, type Job, JobBoard, newJob, type StepName, tail } from "#src/jobs";
import { CLOSE, LanguageServerRefusal, SESSIONS_PER_PROJECT } from "#src/language-server";
import { Locks } from "#src/locks";
import {
  asNew,
  hintArguments,
  type MigrationHint,
  questionsOf,
  readEnvelope,
  refusedAnswer,
  stoppedForAnswers,
  unresolvedOf,
} from "#src/migration-hints";
import { chained, UnknownHistory, without } from "#src/migration-history";
import { type MigrationCheck, replayMigrations } from "#src/migration-replay";
import { migrationWarnings, warningLines } from "#src/migration-warnings";
import { branchName, InvalidRequest, projectId as validProjectId } from "#src/names";
import { pnpmCommand } from "#src/pnpm";
import {
  changedPaths,
  Conflict,
  gitPrefix,
  type MergeInput,
  NotFound,
  type Publish,
  type RemoteAuth,
  Repository,
  type Change,
  type ResolutionInput,
  type ToolCodeInput,
  type ToolCodeMerge,
  type ToolCodeUpdate,
  type ToolMarks,
} from "#src/repository";
import { patternOf, type SearchQuery } from "#src/search";
import { runSearch } from "#src/searcher";
import { defaultWorkspacesDir, repositoryAround } from "#src/workspaces-dir";

/** The largest file the editor gets: larger ones are refused. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;

/**
 * The largest file whose bytes the console gets, to show an image or download a file: more than
 * the editor's, as a binary file is not typed in. Sent in base64, a third larger.
 */
export const MAX_RAW_BYTES = 20 * 1024 * 1024;

/**
 * The largest zip of a branch the console downloads (« Télécharger le code »): a generated
 * project weighs less than a megabyte, its images and fixtures aside. Sent in base64 as well.
 */
export const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;

/** The most files a migrations job commits at once: drizzle-kit writes two per migration. */
const MAX_MIGRATION_FILES = 1000;
/** What the element index reads of a branch: its element files and modules, each this small. */
const INDEX_LIMITS = { files: 2000, bytes: 512 * 1024 };
/** The most paths the list of a branch's files gives: the palette's, not a copy of the repository. */
const FILES_LIMIT = 20_000;
/**
 * How far back the index looks for where the version of each workflow started (ADR 0022): the
 * last commits that touched a workflow file, and of those, the last ones of each file.
 */
const HISTORY_LIMITS = { commits: 500, perFile: 50, bytes: INDEX_LIMITS.bytes };
/** How far back the code of a version is looked for, and how many files are read at a time. */
const SOURCE_LIMITS = { commits: 2000, bytes: INDEX_LIMITS.bytes, batch: 100 };
/** The indexes kept, by project and commit: a commit's index never changes. */
const KEPT_INDEXES = 32;
/**
 * What a search reads of a branch: its text files, each up to 1 MiB, the first 5,000 by path and
 * 32 MiB in all. A larger file is rarely code, and a project past these is left partly unread.
 */
const SEARCH_LIMITS = { files: 5000, bytes: 1024 * 1024, total: 32 * 1024 * 1024 };
/** The most lines a search finds: past them it says there are more. */
const SEARCH_RESULTS = 2000;
/**
 * How many times an application of Dev may stop before it answers /health once deployed: one stop
 * may be a moment (a port still held), three in a row are a start that fails.
 */
const START_STOPS = 3;

/** How long a search has to match, the start of its process included. */
const SEARCH_TIMEOUT_MS = 5000;
/** How much of a text a NUL byte makes it binary in, as git and the editor read it. */
const BINARY_PREFIX = 8000;

/** A search in the files of a branch, with the drafts that stand for their files. */
export type SearchRequest = SearchQuery & {
  branch: string;
  /** `content` null: a draft that deletes its file. */
  drafts: { path: string; content: string | null }[];
};

export type RemoteInput = { url: string; token?: string | undefined };

/**
 * A step of a job: an exit code other than 0 is an answer (it failed), not an error. It may tell
 * `live` what its command writes as it comes, which the job shows until the step ends; then the
 * output it resolves with takes its place.
 */
type StepRun = (live: Live) => Promise<{ exitCode: number; output: string }>;

/** A file in conflict to read, and the names git's marks give its two sides. */
type ToolCodeConflictInput = { path: string; source: string; target: string };

/** Hears what a step's command writes as it comes. */
type Live = (text: string) => void;

/** A language server of a project: counted once asked for, its process known once it runs. */
type LanguageServerSlot = { server: ChildProcess | undefined };

/**
 * What the API asks of a project's Dev: its branch, and the admin key of each application. A
 * branch the repository lacks is made from its default branch, pushed with the token. `anyway`:
 * deployed though the migration of the branch could not be written, as someone asks by hand.
 */
export type DevInput = {
  branch: string;
  apps: { id: string; adminKey: string }[];
  token?: string | undefined;
  anyway?: boolean;
};

/** What the API asks of a job that commits what it wrote: on its branch, as whom, pushed how. */
export type LockfileInput = {
  branch: string;
  message: string;
  author: { name: string; email: string };
  token?: string | undefined;
};

/** What the API asks of a migrations job: the commit it makes of what drizzle-kit wrote. */
export type MigrationsInput = {
  branch: string;
  /** The name drizzle-kit gives the migration: `init` for the first one. */
  name?: string | undefined;
  message: string;
  author: { name: string; email: string };
  token?: string | undefined;
  /** The answers to the questions drizzle-kit asked the job before: rename or new. */
  hints?: MigrationHint[] | undefined;
  /**
   * Puts the migrations of two branches in a row first, in a commit of its own with this message:
   * those drizzle-kit finds in conflict, and writes none after.
   */
  repair?: { message: string } | undefined;
  /**
   * Removes these migrations first, by their folders, in a commit of its own with this message:
   * all those that block Dev (`blockingMigrations`), none else.
   */
  remove?: { message: string; migrations: string[] } | undefined;
};

/** drizzle-kit generate of a project, as its package has it. */
const GENERATE = ["--filter", "@repo/db", "db:generate"];
/** drizzle-kit generate reads the schema only: the address it is given is never reached. */
const GENERATE_ENV = { DATABASE_URL: "postgres://generate@127.0.0.1:1/generate" };

/** What pnpm resolved of the packages of a project: its installs take nothing else. */
const LOCKFILE = "pnpm-lock.yaml";
/** The files it resolves them from. Drafts of one leave the lockfile behind until their commit. */
const MANIFESTS = /(?:^|\/)package\.json$|^pnpm-workspace\.yaml$/;

/** Where drizzle-kit writes the migrations of a project, as `pnpm bootstrap` has them. */
const MIGRATIONS = "packages/db/migrations";
/** The migration a file belongs to: its folder there, its date and its name. */
const migrationName = (path: string) => path.slice(MIGRATIONS.length + 1).split("/")[0]!;

/** An answer of git about commits, or no when the repository no longer has one of them. */
async function ofCommits(ask: () => Promise<boolean>) {
  try {
    return await ask();
  } catch (error) {
    if (error instanceof CommandError && error.reason === "exit") return false;
    throw error;
  }
}

/**
 * Whether the migration of `failed`, a commit it could not be written after, is still missing at
 * `head`, for who is at `had`: not if they have that commit already, nor once one more was
 * written. Changing those that were there writes nothing of what is missing (M4).
 */
const stillUnwritten = (repository: Repository, failed: string, head: string, had: string | null) =>
  // A commit the repository no longer has, its history rewritten: that job says nothing of it.
  ofCommits(async () => {
    if (had !== null && (await repository.isAncestor(failed, had))) return false;
    const added = await repository.addedFiles(failed, head, MIGRATIONS);
    return !added.some((path) => path.endsWith("/migration.sql"));
  });

/**
 * What the comparison of two branches lists (ADR 0029): enough commits and files for a page to
 * show, with their totals; every migration the target lacks, read as a migrations job reads them.
 */
const COMPARE_LIMITS = {
  commits: 250,
  files: 1000,
  migrations: { folder: MIGRATIONS, files: MAX_MIGRATION_FILES, bytes: MAX_FILE_BYTES },
};

/** The replays of migrations kept: one for each merge request a person has before them. */
const REPLAYS = 50;

/** The most commits listed of those a branch alone has, before its deletion (K32). */
const OWN_COMMITS = 50;

/**
 * The git index of a checkout's folder, next to it. No folder of a branch takes that name: a `~`
 * in it stands for a `/` of the branch name, and no part of a branch name starts with `.`.
 */
function indexFile(folder: string) {
  return `${folder}~.index`;
}

/** What a step that threw shows: the end of what its command wrote, then why it was stopped. */
function failureOutput(error: unknown) {
  if (error instanceof CommandError && error.reason !== "exit") {
    const written = tail(`${error.stdout}${error.stderr}`);
    const separator = written === "" || written.endsWith("\n") ? "" : "\n";
    return `${written}${separator}Stopped: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * The workspaces of the projects: a folder each, with a bare git repository. What moves the
 * branches of a project goes one at a time, what reads them waits for none of it (`Locks`), and
 * all runs as the project's own system user when isolation is on.
 */
@Injectable()
export class WorkspacesService implements OnModuleInit, OnApplicationShutdown {
  private readonly root: string;
  private readonly locks = new Locks();
  private readonly indexes = new Map<string, Promise<ReturnType<typeof summaryOf>>>();
  /** The replays of migrations, by project and heads, the oldest first (K29). */
  private readonly replays = new Map<string, Promise<MigrationCheck>>();
  private readonly board = new JobBoard();
  private readonly isolation: Isolation;
  private readonly devStore: DevStore;
  private readonly devBackends: DevBackends;
  /** The applications of Dev that run, by project then by application. */
  private readonly devApps = new Map<string, Map<string, DevProcess>>();
  private readonly logger = new Logger(WorkspacesService.name);
  /** The language servers of each project, starting or running. */
  private readonly languageServers = new Map<string, Set<LanguageServerSlot>>();
  /** The projects being deleted: their jobs skip what is left, nothing of theirs starts. */
  private readonly closing = new Set<string>();
  /** What stops the commands of a project's jobs when it is deleted. */
  private readonly aborts = new Map<string, AbortController>();
  /** Whether the executor is stopping: no job step, no command of a job, no Dev starts. */
  private stopping = false;
  /** The folder of the askpass script, made for this run of the executor. */
  private askpassDir = "";
  private askpass = "";
  /** The warning for a Dev whose configuration cannot be read: the others run all the same. */
  private readonly unreadableDev = (projectId: string, error: Error) =>
    this.logger.warn(`The Dev of ${projectId} cannot be read: ${error.message}`);

  constructor(@Inject(ENV) private readonly env: AppEnv) {
    this.root = resolve(env.WORKSPACES_DIR);
    this.isolation = new Isolation(isolationEnabled(env.ISOLATE), runCommand);
    this.devStore = new DevStore(this.root);
    this.devBackends = new DevBackends(env.DEV_DATABASE_URL, env.DEV_VALKEY_URL);
  }

  async onModuleInit() {
    await mkdir(this.root, { recursive: true });
    // As an old .env of a checkout has it: the projects in the repository of the platform.
    const repository = repositoryAround(this.root);
    if (repository !== undefined) {
      this.logger.warn(
        `The projects are in ${this.root}, inside the repository ${repository}: its .gitignore ` +
          "hides their files from their own tools, and their lint finds none. Move them out, " +
          `and remove WORKSPACES_DIR from .env to keep them in ${defaultWorkspacesDir()}.`,
      );
    }
    // Git asks this script for the user name and the token of a remote: it reads the token from
    // the environment of the one git command that needs it, and holds no secret itself. In a
    // folder of a name no one can guess, made for it: the users of the projects run it, none of
    // them may change it.
    this.askpassDir = await mkdtemp(join(tmpdir(), "nocode-askpass-"));
    await chmod(this.askpassDir, 0o755);
    this.askpass = join(this.askpassDir, "askpass.sh");
    await writeFile(
      this.askpass,
      '#!/bin/sh\ncase "$1" in\n  Username*) echo "x-access-token" ;;\n  *) echo "$NOCODE_GIT_TOKEN" ;;\nesac\n',
      { flag: "wx", mode: 0o755 },
    );
    await chmod(this.askpass, 0o755);
    // The users of the projects live in the container: a new one makes them again first.
    await this.isolation.restore(this.root, (message) => this.logger.warn(message));
    // Dev runs again as it was, from what its last deploy built: in the background, but in the
    // work of each project from now on, before any request can queue a job there.
    for (const projectId of await this.devStore.projectsUnwritten()) {
      await this.recallUnwritten(projectId);
    }
    const devs = await this.devStore.list(this.unreadableDev);
    for (const { projectId, config } of devs) {
      await this.recallHeld(projectId, config);
      void this.locks.run(`${projectId}#work`, () => this.bootDev(projectId, config));
    }
  }

  async onApplicationShutdown() {
    // What the projects run, which leads a process group of its own on POSIX: it would outlive
    // the executor. The steps after it are skipped, and nothing starts any more.
    this.stopping = true;
    for (const controller of this.aborts.values()) controller.abort();
    this.aborts.clear();
    for (const slots of this.languageServers.values()) {
      for (const slot of slots) slot.server?.kill("SIGKILL");
    }
    await Promise.all(
      [...this.devApps.values()].flatMap((apps) =>
        [...apps.values()].map((app) => app.stop(5_000)),
      ),
    );
    if (this.askpassDir) await rm(this.askpassDir, { recursive: true, force: true });
  }

  private home(projectId: string) {
    return join(this.root, validProjectId(projectId));
  }

  /** The folder a branch is put in for its checks and its language server. */
  private workFolder(projectId: string, branch: string) {
    return join(this.home(projectId), "work", branch.replaceAll("/", "~"));
  }

  /**
   * Where the checks of a branch's drafts run: not in its folder, which its migrations, its
   * language server and the checks of its commits read as committed.
   */
  private draftsFolder(projectId: string, branch: string) {
    return join(this.home(projectId), "work-drafts", branch.replaceAll("/", "~"));
  }

  private auth(token: string | undefined): RemoteAuth {
    return { askpass: this.askpass, token };
  }

  private remoteUrl(url: string) {
    if (this.env.ALLOW_FILE_REMOTES && isAbsolute(url)) return url;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new InvalidRequest("The repository address must be an https URL");
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      throw new InvalidRequest("The repository address must be an https URL, without credentials");
    }
    return parsed.toString();
  }

  private async repository(projectId: string, { mustExist = true } = {}) {
    const home = this.home(projectId);
    const dir = join(home, "repo.git");
    // Before its account: a project without a workspace gets no user.
    if (mustExist) {
      try {
        await stat(join(dir, "HEAD"));
      } catch {
        throw new NotFound("This project has no workspace", "no_workspace");
      }
    }
    const account = await this.isolation.account(projectId, home);
    const repository = new Repository(dir, (args, options = {}) =>
      runCommand("git", [...gitPrefix(dir), ...args], {
        cwd: home,
        timeoutMs: this.env.COMMAND_TIMEOUT_MS,
        account,
        ...(options.env ? { env: options.env } : {}),
        ...(options.input !== undefined ? { input: options.input } : {}),
        ...(options.maxOutput !== undefined ? { maxOutput: options.maxOutput } : {}),
        ...(options.accept ? { accept: options.accept } : {}),
        ...(options.converse ? { converse: options.converse } : {}),
      }),
    );
    return { repository, home, account };
  }

  private async summary(repository: Repository) {
    const remote = await repository.remoteUrl();
    return {
      defaultBranch: await repository.defaultBranch(),
      remote: remote === null ? null : { url: remote },
      branches: await repository.branches(),
    };
  }

  /**
   * Creates the workspace of a project: an empty repository on `defaultBranch`, or the branches of
   * its remote, with the remote's default branch.
   */
  async create(
    projectId: string,
    input: { defaultBranch: string; remote?: RemoteInput | undefined },
  ) {
    const defaultBranch = branchName(input.defaultBranch);
    const url = input.remote ? this.remoteUrl(input.remote.url) : null;
    return this.locks.alone(projectId, async () => {
      const home = this.home(projectId);
      try {
        await stat(join(home, "repo.git", "HEAD"));
        throw new Conflict("This project already has a workspace", "workspace_exists");
      } catch (error) {
        if (error instanceof Conflict) throw error;
      }
      await mkdir(home, { recursive: true });
      const dir = join(home, "repo.git");
      try {
        await runCommand("git", ["init", "--bare", `--initial-branch=${defaultBranch}`, dir], {
          cwd: home,
          timeoutMs: this.env.COMMAND_TIMEOUT_MS,
        });
        const { repository, account } = await this.repository(projectId);
        await this.isolation.own(home, account);
        if (url !== null) {
          const auth = this.auth(input.remote?.token);
          await repository.setRemote(url);
          await repository.fetch(auth);
          // A repository that exists keeps its own default branch; an empty one takes the one asked.
          const remoteDefault = await repository.remoteDefaultBranch(auth);
          if (remoteDefault !== null) await repository.setDefaultBranch(remoteDefault);
        }
        return await this.summary(repository);
      } catch (error) {
        // A workspace half made would block the next attempt; its user would outlive it. A user
        // that cannot be removed is said, and the error that stopped the creation answers.
        await rm(home, { recursive: true, force: true });
        await this.isolation
          .forget(projectId)
          .catch((cleanup: unknown) =>
            this.logger.warn(
              `The user of project ${projectId} cannot be removed: ${(cleanup as Error).message}`,
            ),
          );
        throw error;
      }
    });
  }

  describe(projectId: string) {
    return this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return this.summary(repository);
    });
  }

  /**
   * Deletes the workspace of a project, its Dev and its user. What the project runs is stopped
   * first, so that the job running does not hold the deletion: its step ends, the steps after
   * it are skipped. Then, after its work and its actions, everything goes.
   */
  async delete(projectId: string) {
    const id = validProjectId(projectId);
    this.closing.add(id);
    try {
      await this.stopProcesses(id);
      // The work first, then the actions: a job takes them in that order too.
      await this.locks.run(`${id}#work`, () =>
        this.locks.alone(id, async () => {
          // What started while the locks were awaited.
          await this.stopProcesses(id);
          await this.removeDev(id);
          await this.devStore.forgetUnwritten(id);
          await rm(this.home(id), { recursive: true, force: true });
          await this.isolation.forget(id);
          this.board.forget(id);
        }),
      );
    } finally {
      this.closing.delete(id);
    }
  }

  /**
   * Stops every process of a project: the command of its job, its language servers, its Dev,
   * then whatever its user still runs.
   */
  private async stopProcesses(projectId: string) {
    this.aborts.get(projectId)?.abort();
    this.aborts.delete(projectId);
    for (const slot of this.languageServers.get(projectId) ?? []) slot.server?.kill("SIGKILL");
    const dev = this.stopDevApps(projectId);
    await this.isolation.kill(projectId);
    await dev;
  }

  /** What stops the commands of a project's jobs when the project is deleted, or the executor stops. */
  private abortSignal(projectId: string) {
    if (this.stopping) return AbortSignal.abort();
    let controller = this.aborts.get(projectId);
    if (!controller) {
      controller = new AbortController();
      this.aborts.set(projectId, controller);
    }
    return controller.signal;
  }

  /**
   * Checks a branch as a CI would: its head put in a folder of its own, installed with pnpm, then
   * checked (CHECK_ARGS). It runs in the background, one job of a project at a time, apart from
   * the actions on its repository, which do not wait for it. With drafts, they are put over the
   * head, in a folder of their own: what a commit of them would be.
   */
  async startChecks(
    projectId: string,
    input: { branch: string; drafts?: { savedAt: string; changes: Change[] } | undefined },
  ) {
    const branch = branchName(input.branch);
    const drafts = input.drafts;
    if (drafts) changedPaths(drafts.changes);
    await this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      await repository.requireHead(branch);
    });
    const job = newJob(branch);
    if (drafts) job.drafts = { count: drafts.changes.length, savedAt: drafts.savedAt };
    this.board.add(projectId, job);
    const work = drafts ? this.draftsFolder(projectId, branch) : this.workFolder(projectId, branch);
    // A commit of these drafts has its lockfile written after it: these checks resolve it as well.
    const resolves = drafts?.changes.some((change) => MANIFESTS.test(change.path)) ?? false;
    void this.locks.run(`${projectId}#work`, () =>
      this.runJob(projectId, job, {
        checkout: () => this.checkout(projectId, job, work, drafts?.changes),
        install: (live) =>
          this.install(projectId, work, live, resolves ? ["--no-frozen-lockfile"] : []),
        checks: (live) =>
          this.pnpm(projectId, work, this.env.CHECK_ARGS.split(/\s+/).filter(Boolean), {}, live),
      }),
    );
    return job;
  }

  async jobs(projectId: string, branch: string | undefined, kind?: Job["kind"]) {
    validProjectId(projectId);
    const jobs = this.board.list(
      projectId,
      branch === undefined ? undefined : branchName(branch),
      kind,
    );
    const seen = new Set<string>();
    return {
      jobs: await Promise.all(
        jobs.map(async (job) => {
          if (job.kind !== "migrations" || seen.has(job.branch)) return job;
          seen.add(job.branch);
          return (await this.settledSince(projectId, job)) ? { ...job, settled: true } : job;
        }),
      ),
    };
  }

  /**
   * Whether the migration a job could not write is on its branch since: a merge or a push brought
   * it, and no job ran for it. Judged as for Dev, which then holds nothing (`heldBack`): the editor
   * still asked its question (test of 2026-12-16, Q1).
   */
  private async settledSince(projectId: string, { status, commit: failed, branch }: Job) {
    if (status !== "failed" || failed === null) return false;
    try {
      return await this.locks.read(projectId, async () => {
        const { repository } = await this.repository(projectId);
        const head = await repository.head(branch);
        return head !== null && !(await stillUnwritten(repository, failed, head, null));
      });
    } catch (error) {
      // Its question stays: answered again, it does no harm.
      this.logger.warn(`Migrations of ${projectId} not compared: ${(error as Error).message}`);
      return false;
    }
  }

  job(projectId: string, id: string) {
    validProjectId(projectId);
    const job = this.board.get(projectId, id);
    if (!job) throw new NotFound("No such job");
    return job;
  }

  /**
   * Runs the steps of a job in order: a step that fails skips the ones after it, and so do the
   * deletion of its project and the end of the executor.
   */
  private async runJob(projectId: string, job: Job, runs: Partial<Record<StepName, StepRun>>) {
    job.status = "running";
    job.startedAt = new Date().toISOString();
    let failed = false;
    for (const step of job.steps) {
      if (failed || this.stopping || this.closing.has(projectId)) {
        step.status = "skipped";
        failed = true;
        continue;
      }
      step.status = "running";
      step.startedAt = new Date().toISOString();
      try {
        const run = runs[step.name];
        if (!run) throw new Error(`No step ${step.name}`);
        // The end of what it wrote so far, for whoever reads the job meanwhile: the last lines
        // of an install show where it is.
        const live: Live = (text) => {
          if (step.status === "running") step.output = tail(step.output + text);
        };
        const { exitCode, output } = await run(live);
        step.exitCode = exitCode;
        step.output = output;
        step.status = exitCode === 0 ? "passed" : "failed";
      } catch (error) {
        step.status = "failed";
        step.output = failureOutput(error);
      }
      step.endedAt = new Date().toISOString();
      failed = step.status === "failed";
    }
    job.status = failed ? "failed" : "passed";
    job.endedAt = new Date().toISOString();
  }

  /**
   * The head of the branch in its folder, which the project's user makes: its own. With changes,
   * the head with them over it.
   */
  private checkout(projectId: string, job: Job, work: string, changes?: Change[]) {
    return this.locks.run(projectId, async () => {
      const { repository, home, account } = await this.repository(projectId);
      const commit = await repository.head(job.branch);
      if (commit === null) throw new NotFound(`No branch ${job.branch}`);
      job.commit = commit;
      // An older executor kept the index of a folder at `<folder>.index`, where the folder of the
      // branch `<name>.index` goes. Taken to its place by whichever of the two branches comes
      // first: a folder there is that branch's, and stays.
      if (work.endsWith(".index")) {
        const owner = work.slice(0, -".index".length);
        await this.isolation.moveFile(work, indexFile(owner), home, account);
      }
      await this.isolation.folder(work, home, account);
      await this.isolation.moveFile(`${work}.index`, indexFile(work), home, account);
      if (!changes) {
        await repository.checkout(commit, work, indexFile(work), [LOCKFILE]);
        return { exitCode: 0, output: `${commit}\n` };
      }
      const tree = await repository.treeOf(commit, changes);
      await repository.checkout(tree, work, indexFile(work), [LOCKFILE]);
      const paths = changes.map(
        (change) => `  ${change.path}${change.content === null ? " (deleted)" : ""}`,
      );
      return {
        exitCode: 0,
        output: `${commit}\nWith ${changes.length} drafts over it:\n${paths.join("\n")}\n`,
      };
    });
  }

  /**
   * `pnpm install` in a folder, with the project's own store. Under CI, as here, it refuses a
   * lockfile that does not have what the manifests ask.
   */
  private install(projectId: string, folder: string, live?: Live, options: string[] = []) {
    return this.pnpm(
      projectId,
      folder,
      ["install", ...options, "--store-dir", join(this.home(projectId), ".pnpm-store")],
      {},
      live,
    );
  }

  /**
   * pnpm in the folder of a branch, as the project's user, at a low priority on Linux: an exit
   * code other than 0 is an answer (the checks failed), not an error.
   */
  private async pnpm(
    projectId: string,
    work: string,
    args: string[],
    extra: Record<string, string> = {},
    live?: Live,
  ) {
    const home = this.home(projectId);
    const account = await this.isolation.account(projectId, home);
    const linux = process.platform === "linux";
    const pnpm = pnpmCommand(this.env.PNPM);
    const { stdout, stderr, exitCode } = await runCommand(
      linux ? "nice" : pnpm.bin,
      linux ? ["-n", "10", pnpm.bin, ...pnpm.args, ...args] : [...pnpm.args, ...args],
      {
        cwd: work,
        timeoutMs: this.env.JOB_STEP_TIMEOUT_MS,
        account,
        maxOutput: 64 * 1024 * 1024,
        accept: () => true,
        signal: this.abortSignal(projectId),
        ...(live ? { onOutput: live } : {}),
        env: {
          HOME: home,
          CI: "true",
          TURBO_TELEMETRY_DISABLED: "1",
          NODE_OPTIONS: "--max-old-space-size=2048",
          ...extra,
        },
      },
    );
    return { exitCode, output: tail(`${stdout.toString()}${stderr}`) };
  }

  /**
   * Writes `pnpm-lock.yaml` again from the manifests of a branch, and commits it there: after a
   * commit that changed one (a library added, an application made or removed), every install
   * refuses the branch until it is done, and its author may have no terminal to do it (test of
   * 2026-12-15, L13 and L14). It resolves the versions and installs nothing: no script of a
   * package runs. A branch that has none yet, as a project the tool just made, gets its first one
   * (its Dockerfile needs it), unless the project keeps it out of git.
   */
  async startLockfile(projectId: string, input: LockfileInput) {
    const branch = branchName(input.branch);
    await this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      await repository.requireHead(branch);
    });
    const job = newJob(branch, "lockfile");
    this.board.add(projectId, job);
    const work = this.workFolder(projectId, branch);
    void this.locks.run(`${projectId}#work`, () =>
      this.runJob(projectId, job, {
        checkout: () => this.checkout(projectId, job, work),
        lock: (live) =>
          this.install(projectId, work, live, ["--lockfile-only", "--no-frozen-lockfile"]),
        commit: () =>
          this.commitWritten(projectId, job, work, input, {
            folder: LOCKFILE,
            files: 1,
            none: "The lockfile was up to date",
            absent: `The project has no ${LOCKFILE}`,
          }),
      }),
    );
    return job;
  }

  /**
   * Writes the migrations of a project's tables with its own drizzle-kit, as `pnpm bootstrap`
   * does on a developer's machine, and commits what it wrote on the branch: the first one after
   * the starter monorepo, which Dev needs to build, then one after each commit that changes the
   * tables. A job in the background, after those before it; the jobs after it (the checks, a
   * deploy of Dev) find the commit. A repair of their history is made at once, before the job:
   * what refuses it is the answer.
   */
  async startMigrations(projectId: string, input: MigrationsInput) {
    const branch = branchName(input.branch);
    await this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      await repository.requireHead(branch);
    });
    if (input.remove) {
      const { message, migrations } = input.remove;
      await this.removeMigrations(projectId, { ...input, message }, migrations);
    }
    if (input.repair) await this.repairMigrations(projectId, { ...input, ...input.repair });
    const job = newJob(branch, "migrations");
    if (input.hints && input.hints.length > 0) job.hints = input.hints;
    this.board.add(projectId, job);
    const work = this.workFolder(projectId, branch);
    void this.locks.run(`${projectId}#work`, async () => {
      await this.runJob(projectId, job, {
        checkout: () => this.checkout(projectId, job, work),
        install: (live) => this.install(projectId, work, live),
        // Its input is a pipe, never a terminal: drizzle-kit asks nothing. A change it cannot
        // tell a rename from (a column gone, another come), with no answer given, stops it with
        // its report, the step failed, nothing written: the job then holds what it asked.
        generate: async (live) => {
          const write = (hints: MigrationHint[]) =>
            this.pnpm(
              projectId,
              work,
              [...GENERATE, ...(input.name ? ["--name", input.name] : []), ...hintArguments(hints)],
              GENERATE_ENV,
              live,
            );
          let hints = input.hints ?? [];
          let run = await write(hints);
          if (run.exitCode !== 0 && refusedAnswer(run.output)) {
            // An answer that no longer holds (a column renamed, then changed by hand): it asks.
            hints = [];
            delete job.hints;
            run = await write(hints);
          }
          if (run.exitCode !== 0 && stoppedForAnswers(run.output)) {
            const questions = await this.migrationQuestions(projectId, work, hints);
            if (questions) job.questions = questions;
          }
          return run;
        },
        commit: () => this.commitMigrations(projectId, job, work, input),
      });
      await this.keepUnwritten(projectId, job);
    });
    return job;
  }

  /** Keeps a migrations job that wrote none for after a restart. */
  private async keepUnwritten(projectId: string, job: Job) {
    if (job.commit === null) return;
    try {
      await this.devStore.update(() => this.devStore.keepUnwritten(projectId, job));
    } catch (error) {
      this.logger.warn(`Migrations of ${projectId} not kept: ${(error as Error).message}`);
    }
  }

  /**
   * Puts the jobs kept before a restart back among those of the project: the editor shows them,
   * with their questions, Dev stays held, and a merge still says the migration is missing.
   */
  private async recallUnwritten(projectId: string) {
    try {
      for (const job of await this.devStore.unwritten(projectId)) this.board.add(projectId, job);
    } catch (error) {
      this.logger.warn(`Migrations of ${projectId} not read: ${(error as Error).message}`);
    }
  }

  /**
   * Commits the snapshots of a branch with its migrations one after the other (`chained`). No
   * commit when they are already: repaired meanwhile, or never in conflict.
   */
  private async repairMigrations(projectId: string, input: LockfileInput) {
    const { head, files } = await this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return repository.snapshots(input.branch, COMPARE_LIMITS.migrations);
    });
    await this.commitHistory(projectId, input, head, () => chained(files));
  }

  /**
   * The migration that does not apply in Dev, as its last deploy of this branch that came to them
   * said, and the ones to remove for the next to go: itself and those after it, of which Dev has
   * applied none. drizzle applies what is missing in the order of the names, in one transaction:
   * while it is there, no commit reaches Dev (test of 2026-12-15, L6). None when nothing fails, or
   * the branch lost it since.
   */
  async blockingMigrations(projectId: string, branch: string) {
    const none = { failed: null, migrations: [] as string[] };
    const id = validProjectId(projectId);
    const config = await this.devStore.read(id);
    if (!config) throw new NotFound("This project has no Dev", "no_dev");
    if (config.branch !== branchName(branch)) return none;
    const step = this.board
      .list(id, branch, "dev")
      .map((job) => job.steps.find(({ name }) => name === "migrate"))
      .find((found) => found?.status === "passed" || found?.status === "failed");
    const failed =
      step?.status === "failed" ? /^Migration (\S+) failed: /m.exec(step.output)?.[1] : undefined;
    if (failed === undefined) return none;
    const { paths } = await this.locks.read(id, async () => {
      const { repository } = await this.repository(id);
      return repository.snapshots(branch, COMPARE_LIMITS.migrations);
    });
    const names = new Set(paths.map(migrationName));
    const applied = new Set(
      await this.devBackends.appliedMigrations(projectUser(id), config.databasePassword),
    );
    // Applied since, or no longer there: it blocks nothing.
    if (!names.has(failed) || applied.has(failed)) return none;
    return {
      failed,
      migrations: [...names].filter((name) => name >= failed && !applied.has(name)).sort(),
    };
  }

  /**
   * Commits a branch without the migrations that block Dev, those the person saw: others since, or
   * a deploy that may be applying them, refuse it.
   */
  private async removeMigrations(projectId: string, input: LockfileInput, names: string[]) {
    const changed = () =>
      new Conflict("The migrations that block Dev are not these any more", "migrations_changed");
    const deploying = this.board
      .list(projectId, undefined, "dev")
      .some((job) => job.status === "queued" || job.status === "running");
    if (deploying) throw changed();
    const { migrations } = await this.blockingMigrations(projectId, input.branch);
    if (migrations.length === 0 || migrations.join("\n") !== names.toSorted().join("\n")) {
      throw changed();
    }
    const { head, paths, files } = await this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return repository.snapshots(input.branch, COMPARE_LIMITS.migrations);
    });
    const gone = new Set(migrations);
    await this.commitHistory(projectId, input, head, () => [
      ...paths
        .filter((path) => gone.has(migrationName(path)))
        .map((path) => ({ path, content: null })),
      ...without(files, gone),
    ]);
  }

  /** Commits what a change of the history of the migrations gives, on the head it was read from. */
  private async commitHistory(
    projectId: string,
    { branch, message, author, token }: LockfileInput,
    head: string,
    change: () => Change[],
  ) {
    let changes: Change[];
    try {
      changes = change();
    } catch (error) {
      if (!(error instanceof UnknownHistory)) throw error;
      throw new Conflict(error.message, "migrations_unreadable", [error.path]);
    }
    if (changes.length === 0) return;
    // A branch that moved meanwhile refuses it.
    await this.commit(projectId, { branch, parent: head, message, author, changes, token });
  }

  /**
   * What drizzle-kit asked, and for each new thing, the things of its kind gone it may be a
   * rename of: drizzle-kit names those in its prompt only. Two dry runs, which write nothing:
   * what is left to answer, then what every new thing answered « new » would drop. Undefined
   * when either did not answer as expected: the job then says to answer on a developer's machine.
   */
  private async migrationQuestions(projectId: string, work: string, hints: MigrationHint[]) {
    const explain = async (given: MigrationHint[]) => {
      const { output } = await this.pnpm(
        projectId,
        work,
        [...GENERATE, "--output", "json", "--explain", ...hintArguments(given)],
        GENERATE_ENV,
      );
      return readEnvelope(output);
    };
    try {
      const unresolved = unresolvedOf(await explain(hints));
      if (!unresolved) return undefined;
      return questionsOf(unresolved, await explain([...hints, ...unresolved.map(asNew)]));
    } catch {
      // Stopped, or out of time: the step failed all the same, with drizzle-kit's own report.
      return undefined;
    }
  }

  /** Commits the migrations drizzle-kit wrote, and says what they may do to the rows there. */
  private commitMigrations(projectId: string, job: Job, work: string, input: MigrationsInput) {
    return this.commitWritten(projectId, job, work, input, {
      folder: MIGRATIONS,
      files: MAX_MIGRATION_FILES,
      none: "No new migration",
      absent: "No migration: the project has no packages/db",
      committed: (changes) => {
        // Said once it is committed: the console shows them beside the deploy that applies them.
        const warnings = changes
          .filter((change) => change.path.endsWith("/migration.sql"))
          .flatMap((change) => migrationWarnings(change.path, change.content));
        if (warnings.length > 0) job.warnings = warnings;
        return warningLines(warnings);
      },
    });
  }

  /**
   * Commits the files under `folder`, or the file of that path, that a job wrote and that the head
   * of the branch lacks or has otherwise. Git lists and reads them, as the project's user: the
   * executor never opens a file the project's code wrote, nor a link it put there.
   */
  private async commitWritten(
    projectId: string,
    job: Job,
    work: string,
    input: LockfileInput,
    written: {
      folder: string;
      /** The most files it commits. */
      files: number;
      /** What the step says when there is nothing to commit, and when `folder` has no file. */
      none: string;
      absent: string;
      /** What it says more of what it committed. */
      committed?: (changes: { path: string; content: string }[]) => string;
    },
  ) {
    const files = await this.locks.run(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return repository.changedFiles(work, indexFile(work), written.folder, {
        files: written.files,
        bytes: MAX_FILE_BYTES,
      });
    });
    if (files === null) return { exitCode: 0, output: `${written.absent}\n` };
    const { files: atHead } = await this.status(projectId, {
      branch: job.branch,
      paths: files.map((file) => file.path),
    });
    const known = new Map(atHead.map((file) => [file.path, file.sha]));
    const changes = files
      .filter((file) => known.get(file.path) !== file.sha)
      .map((file) => ({ path: file.path, content: file.content.toString("utf8") }));
    if (changes.length === 0) return { exitCode: 0, output: `${written.none}\n` };
    // On the commit it was written from: a branch that moved meanwhile refuses it.
    const result = await this.commit(projectId, {
      branch: job.branch,
      parent: job.commit,
      message: input.message,
      author: input.author,
      changes,
      token: input.token,
    });
    return {
      exitCode: 0,
      output: `${changes.map((change) => change.path).join("\n")}\nCommit ${result.commit}${result.pushed ? ", pushed" : ""}\n${written.committed?.(changes) ?? ""}`,
    };
  }

  /** Makes a branch from the default one when the repository lacks it. */
  private async ensureBranch(projectId: string, branch: string, token: string | undefined) {
    const from = await this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return (await repository.head(branch)) === null ? repository.defaultBranch() : null;
    });
    if (from === null) return;
    try {
      await this.createBranch(projectId, { name: branch, from, token });
    } catch (error) {
      // Made meanwhile by another request: it is there.
      if (!(error instanceof Conflict && error.code === "branch_exists")) throw error;
    }
  }

  /**
   * Starts the language server of the editor in the folder of a branch, as the project's user:
   * the project's own TypeScript 7 (`tsc --lsp --stdio`), the one its checks run. The folder is
   * the one the checks of the branch installed; without it, nothing starts.
   */
  async startLanguageServer(projectId: string, branch: string) {
    let id: string;
    let name: string;
    try {
      id = validProjectId(projectId);
      name = branchName(branch);
    } catch {
      throw new LanguageServerRefusal(CLOSE.invalid, "invalid");
    }
    const home = this.home(id);
    if (this.closing.has(id)) throw new LanguageServerRefusal(CLOSE.notFound, "no_workspace");
    try {
      await stat(join(home, "repo.git", "HEAD"));
    } catch {
      throw new LanguageServerRefusal(CLOSE.notFound, "no_workspace");
    }
    const folder = this.workFolder(id, name);
    const locate = join(folder, "node_modules", "@typescript", "native", "lib", "getExePath.js");
    try {
      await stat(locate);
    } catch {
      throw new LanguageServerRefusal(CLOSE.notInstalled, "not_installed");
    }
    const slots = this.languageServers.get(id) ?? new Set<LanguageServerSlot>();
    if (slots.size >= SESSIONS_PER_PROJECT) throw new LanguageServerRefusal(CLOSE.busy, "busy");
    const slot: LanguageServerSlot = { server: undefined };
    slots.add(slot);
    this.languageServers.set(id, slots);
    const done = () => {
      slots.delete(slot);
      if (slots.size === 0 && this.languageServers.get(id) === slots) {
        this.languageServers.delete(id);
      }
    };
    try {
      const account = await this.isolation.account(id, home);
      // The binary of TypeScript 7 for this machine, as its own `tsc` finds it.
      const { stdout } = await runCommand(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import exe from ${JSON.stringify(pathToFileURL(locate).href)}; console.log(exe());`,
        ],
        { cwd: folder, timeoutMs: 30_000, account },
      );
      if (this.closing.has(id)) throw new LanguageServerRefusal(CLOSE.notFound, "no_workspace");
      const exe = stdout.toString().trim();
      const linux = process.platform === "linux";
      const server = spawn(
        linux ? "nice" : exe,
        linux ? ["-n", "10", exe, "--lsp", "--stdio"] : ["--lsp", "--stdio"],
        {
          cwd: folder,
          // Nothing of the executor's: its secret above all.
          env: { ...baseEnv(home), GOMEMLIMIT: "1536MiB" },
          stdio: ["pipe", "pipe", "pipe"],
          ...(account ? { uid: account.uid, gid: account.gid } : {}),
        },
      );
      slot.server = server;
      server.once("exit", done);
      server.once("error", done);
      return { server, folder };
    } catch (error) {
      done();
      throw error instanceof LanguageServerRefusal
        ? error
        : new LanguageServerRefusal(CLOSE.failed, "failed");
    }
  }

  // ---- Dev (ADR 0020, 0021): the applications of a project, run by the executor ----

  /**
   * Deploys the Dev of a project: the head of its branch built in the folder that does not run,
   * its database and Valkey user made, then its applications started from there in place of the
   * old ones. A build that fails leaves the old ones running. Answers at once with the port of
   * each application, which stays the same from one deploy to the next.
   */
  async deployDev(projectId: string, input: DevInput) {
    const branch = branchName(input.branch);
    const ids = input.apps.map((app) => appId(app.id));
    if (new Set(ids).size !== ids.length) throw new InvalidRequest("An application is twice");
    if (!this.devBackends.available) {
      throw new DevUnavailable("Dev needs DEV_DATABASE_URL and DEV_VALKEY_URL");
    }
    // Its workspace must be there; its branch is made by the job, after the jobs before it.
    await this.locks.read(projectId, () => this.repository(projectId));
    // Under the lock of the store: the ports another deploy gives meanwhile are seen.
    const config = await this.devStore.update(async () => {
      // A project being deleted, or deleted since its workspace was seen, keeps no Dev.
      const gone = new NotFound("This project has no workspace", "no_workspace");
      if (this.closing.has(projectId)) throw gone;
      try {
        await stat(join(this.home(projectId), "repo.git", "HEAD"));
      } catch {
        throw gone;
      }
      const others = (await this.devStore.list(this.unreadableDev)).filter(
        (entry) => entry.projectId !== projectId,
      );
      const taken = new Set(others.flatMap((entry) => entry.config.apps.map((app) => app.port)));
      const current = await this.devStore.read(projectId);
      const ports = allocatePorts(ids, current?.apps ?? [], taken, this.env.DEV_PORTS);
      const next: DevConfig = {
        branch,
        apps: input.apps.map((app) => ({
          id: app.id,
          adminKey: app.adminKey,
          port: ports.get(app.id) ?? 0,
        })),
        databasePassword: current?.databasePassword ?? devPassword(),
        valkeyPassword: current?.valkeyPassword ?? devPassword(),
        slot: current?.slot ?? null,
        commit: current?.commit ?? null,
        deployedAt: current?.deployedAt ?? null,
      };
      await this.devStore.write(projectId, next);
      return next;
    });
    const job = this.board.add(projectId, newJob(branch, "dev"));
    void this.locks.run(`${projectId}#work`, () => this.runDeploy(projectId, job, input));
    return { apps: config.apps.map(({ id, port }) => ({ id, port })), job };
  }

  /** The Dev of a project: its branch, its commit, and how each application runs. */
  async describeDev(projectId: string) {
    const config = await this.devStore.read(validProjectId(projectId));
    if (!config) throw new NotFound("This project has no Dev", "no_dev");
    const running = this.devApps.get(projectId);
    return {
      branch: config.branch,
      commit: config.commit,
      deployedAt: config.deployedAt ?? null,
      apps: config.apps.map(({ id, port }) => ({
        id,
        port,
        ...(running?.get(id)?.current ?? {
          status: "stopped" as const,
          restarts: 0,
          startedAt: null,
          output: "",
        }),
      })),
    };
  }

  /**
   * Stops the Dev of a project and removes it: its configuration and its applications at once,
   * then its folders, its database and its Valkey user after the job running, which still uses
   * them. A deploy asked for afterwards comes after that. Those stay marked to drop until they
   * are: a drop that fails is tried again by the next deploy or the deletion of the project.
   */
  async deleteDev(projectId: string) {
    const id = validProjectId(projectId);
    await this.devStore.update(async () => {
      if (!(await this.hasDev(id))) throw new NotFound("This project has no Dev", "no_dev");
      await this.devStore.markTeardown(id);
      await this.devStore.remove(id);
    });
    await this.stopDevApps(id);
    void this.locks
      .run(`${id}#work`, async () => {
        await this.teardownDev(id);
        await this.devStore.clearTeardown(id);
      })
      .catch((error: unknown) =>
        this.logger.warn(`The Dev of ${id} is not all removed: ${(error as Error).message}`),
      );
  }

  /** Whether a project has a configuration of Dev: one that cannot be read counts. */
  private async hasDev(projectId: string) {
    try {
      return (await this.devStore.read(projectId)) !== undefined;
    } catch {
      return true;
    }
  }

  /**
   * The Dev of a project that is deleted: all it holds, then its configuration. In that order: a
   * drop that fails keeps the configuration, and the deletion tried again drops it then. The
   * deletion holds the work of the project: no deploy comes in between.
   */
  private async removeDev(projectId: string) {
    const had = (await this.hasDev(projectId)) || (await this.devStore.teardownPending(projectId));
    if (had) await this.teardownDev(projectId);
    else await this.stopDevApps(projectId);
    await this.devStore.update(async () => {
      await this.devStore.remove(projectId);
      await this.devStore.clearTeardown(projectId);
    });
  }

  /** What a Dev leaves once its configuration is gone: its applications, bases and folders. */
  private async teardownDev(projectId: string) {
    await this.stopDevApps(projectId);
    if (this.devBackends.available) await this.devBackends.drop(projectUser(projectId));
    await rm(join(this.home(projectId), "dev"), { recursive: true, force: true });
  }

  /**
   * The head of a branch Dev is not to run yet, if any: the migration of its tables could not be
   * written (a rename to settle, migrations in conflict), and its code would read columns the
   * database does not have, every route of those tables down (test of 2026-12-15, L2 and L4).
   * Read from the last migrations job that ended: one asked for meanwhile has its own deploy after
   * it. Nothing to hold for a Dev that runs nothing yet, one that runs the code of that job
   * already, or a migration written since by someone else: one more, as a change of those that
   * were there writes nothing of what is missing (test of 2026-12-15, M4).
   */
  private async heldBack(projectId: string, { branch, commit: running, slot }: DevConfig) {
    const [latest] = this.board
      .list(projectId, branch, "migrations")
      .filter((job) => job.status === "passed" || job.status === "failed");
    if (latest?.status !== "failed" || latest.commit === null) return undefined;
    if (running === null || slot === null) return undefined;
    const failed = latest.commit;
    return this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      const head = await repository.head(branch);
      if (head === null) return undefined;
      return (await stillUnwritten(repository, failed, head, running)) ? head : undefined;
    });
  }

  /**
   * Says again after a restart that Dev is held, as the deploy that said it is forgotten: the
   * dashboard only told of a commit to deploy, beside a button that deploys it without its
   * migration (test of 2026-12-16, N5). Since when the migration could not be written.
   */
  private async recallHeld(projectId: string, config: DevConfig) {
    try {
      const head = await this.heldBack(projectId, config);
      if (head === undefined) return;
      const [latest] = this.board.list(projectId, config.branch, "migrations");
      const at = latest?.endedAt ?? undefined;
      const job = newJob(config.branch, "dev");
      this.board.add(projectId, holdDeploy({ ...job, createdAt: at ?? job.createdAt }, head, at));
    } catch (error) {
      this.logger.warn(`What holds Dev of ${projectId} not read: ${(error as Error).message}`);
    }
  }

  /**
   * Whether merging a branch would bring tables without their migration (test of 2026-12-16, N1):
   * the replay of those it brings says nothing of one that is not there. `writing`: a job is still
   * to write it. `failed`: the last one could not, as for Dev (`heldBack`), and the target does not
   * have that code yet.
   */
  private async unwrittenIn(
    projectId: string,
    repository: Repository,
    { source, target }: { source: { name: string; head: string }; target: { head: string | null } },
  ) {
    const jobs = this.board.list(projectId, source.name, "migrations");
    if (jobs.some((job) => job.status === "queued" || job.status === "running")) {
      return "writing" as const;
    }
    const [latest] = jobs;
    if (latest?.status !== "failed" || latest.commit === null) return undefined;
    const failed = latest.commit;
    // Left out by a push that rewrote the branch: what is there now was not asked of the tool.
    const there = await ofCommits(() => repository.isAncestor(failed, source.head));
    return there && (await stillUnwritten(repository, failed, source.head, target.head))
      ? ("failed" as const)
      : undefined;
  }

  private async runDeploy(
    projectId: string,
    job: Job,
    { token, anyway = false }: Pick<DevInput, "token" | "anyway">,
  ) {
    // The configuration as it is now: a later deploy may have changed it while this one waited.
    let config: DevConfig | undefined;
    let unreadable = "";
    try {
      config = await this.devStore.read(projectId);
    } catch (error) {
      unreadable = (error as Error).message;
    }
    if (!config) {
      const reason = unreadable
        ? `The configuration of this Dev cannot be read: ${unreadable}`
        : "This project has no Dev any more";
      await this.runJob(projectId, job, {
        checkout: () => Promise.reject(new Error(reason)),
      });
      return;
    }
    const built = config;
    let held: string | undefined;
    try {
      held = anyway ? undefined : await this.heldBack(projectId, built);
    } catch (error) {
      // What git could not say here, the checkout says as its own failure.
      this.logger.warn(`Migrations of ${projectId} not read: ${(error as Error).message}`);
    }
    if (held !== undefined) {
      holdDeploy(job, held);
      return;
    }
    const slot = built.slot === "a" ? "b" : "a";
    const folder = join(this.home(projectId), "dev", slot);
    // Without an application, nothing to install or build: `turbo run build` would build all.
    const nothing: StepRun = async () => ({ exitCode: 0, output: "No application to build\n" });
    await this.runJob(projectId, job, {
      checkout: async () => {
        await this.ensureBranch(projectId, built.branch, token);
        return this.checkout(projectId, job, folder);
      },
      install: built.apps.length === 0 ? nothing : (live) => this.install(projectId, folder, live),
      build:
        built.apps.length === 0
          ? nothing
          : (live) =>
              this.pnpm(
                projectId,
                folder,
                [
                  "turbo",
                  "run",
                  "build",
                  ...built.apps.map((app) => `--filter=${app.id}`),
                  "--output-logs=errors-only",
                ],
                {},
                live,
              ),
      database: async () => {
        const name = projectUser(projectId);
        // A Dev removed whose drop failed: its old rows and keys go first, the new one starts empty.
        if (this.devBackends.available && (await this.devStore.teardownPending(projectId))) {
          await this.devBackends.drop(name);
          await this.devStore.clearTeardown(projectId);
        }
        await this.devBackends.ensure(name, {
          database: built.databasePassword,
          valkey: built.valkeyPassword,
        });
        return { exitCode: 0, output: `Postgres: database ${name}\nValkey: user ${name}\n` };
      },
      // Before the version running stops: a migration that fails leaves it running.
      migrate:
        built.apps.length === 0
          ? async () => ({ exitCode: 0, output: "No application to migrate\n" })
          : (live) => this.migrateDev(projectId, folder, built, live),
      start: async () => {
        await this.stopDevApps(projectId);
        // The configuration as it is now, of which only where it runs changes: a deploy asked
        // for meanwhile keeps its keys. Passwords made again: the Dev was removed meanwhile.
        const latest = await this.devStore.update(async () => {
          const now = await this.devStore.read(projectId);
          if (!now || now.databasePassword !== built.databasePassword) return undefined;
          const next: DevConfig = {
            ...now,
            slot,
            commit: job.commit,
            deployedAt: new Date().toISOString(),
          };
          await this.devStore.write(projectId, next);
          return next;
        });
        if (!latest) throw new Error("This Dev was removed meanwhile: nothing starts");
        // The applications this job built, with what the configuration gives them now.
        const ids = new Set(built.apps.map((app) => app.id));
        const running = { ...latest, apps: latest.apps.filter((app) => ids.has(app.id)) };
        await this.startDevApps(projectId, running);
        const result = await this.waitForDev(projectId, running);
        return result.exitCode === 0
          ? result
          : this.startPreviousDev(projectId, built, slot, result);
      },
    });
  }

  /**
   * When the new version of a Dev does not answer, the one before runs again, from its folder,
   * which the deploy built beside it, rather than leaving Dev down (test of 2026-12-14, J33). The
   * deploy still fails, and says it. Nothing when there was none before, or when the Dev was
   * removed meanwhile. Its applications as the configuration gives them now, those it built.
   */
  private async startPreviousDev(
    projectId: string,
    built: DevConfig,
    slot: "a" | "b",
    failed: { exitCode: number; output: string },
  ) {
    const { slot: previous, commit } = built;
    if (previous === null || commit === null) return failed;
    const back = await this.devStore.update(async () => {
      const now = await this.devStore.read(projectId);
      if (!now || now.databasePassword !== built.databasePassword || now.slot !== slot) {
        return undefined;
      }
      const next: DevConfig = {
        ...now,
        slot: previous,
        commit,
        deployedAt: built.deployedAt ?? null,
      };
      await this.devStore.write(projectId, next);
      return next;
    });
    if (!back) return failed;
    const folder = join(this.home(projectId), "dev", previous);
    const apps: DevConfig["apps"] = [];
    for (const app of back.apps) {
      const at = join(folder, "apps", app.id);
      try {
        await access(join(at, (await runOf(at)).built));
        apps.push(app);
      } catch {
        // An application this deploy added: the version before has none.
      }
    }
    await this.startDevApps(projectId, { ...back, apps });
    return {
      exitCode: failed.exitCode,
      output: `${failed.output}The version before, ${commit.slice(0, 7)}, runs again.\n`,
    };
  }

  /**
   * Applies the migrations of a project's Dev with the migration of the first application built
   * whose kind has one and that has its file (`dist/migrate.js` of the generated APIs since
   * 2026-12-14; they share the migrations of @repo/db),
   * as the project's user, before the version running stops. The step shows what Postgres said,
   * and a migration that fails stops nothing: the application used to migrate as it started, and
   * stopped at each start without a word, Dev down (test of 2026-12-14, J33). Without one, the
   * applications still migrate as they start.
   */
  private async migrateDev(projectId: string, folder: string, config: DevConfig, live?: Live) {
    let app: DevConfig["apps"][number] | undefined;
    let migrate: NonNullable<AppRun["migrate"]> | undefined;
    for (const candidate of config.apps) {
      const at = join(folder, "apps", candidate.id);
      try {
        const run = await runOf(at);
        if (!run.migrate) continue;
        await access(join(at, run.migrate.requires));
        app = candidate;
        migrate = run.migrate;
        break;
      } catch {
        // Built without it: an older project, or not an API.
      }
    }
    if (!app || !migrate) {
      return {
        exitCode: 0,
        output: "No dist/migrate.js: the applications migrate as they start\n",
      };
    }
    const home = this.home(projectId);
    const account = await this.isolation.account(projectId, home);
    const linux = process.platform === "linux";
    const command = spawnOf(migrate.command, linux);
    const { stdout, stderr, exitCode } = await runCommand(command.command, command.args, {
      cwd: join(folder, "apps", app.id),
      timeoutMs: this.env.JOB_STEP_TIMEOUT_MS,
      account,
      accept: () => true,
      signal: this.abortSignal(projectId),
      ...(live ? { onOutput: live } : {}),
      env: {
        HOME: home,
        NODE_ENV: "production",
        DATABASE_URL: this.devBackends.databaseUrlFor(
          projectUser(projectId),
          config.databasePassword,
        ),
        NODE_OPTIONS: "--max-old-space-size=512 --enable-source-maps",
      },
    });
    return {
      exitCode,
      output: tail(`${app.id}: ${migrate.requires}\n${stdout.toString()}${stderr}`),
    };
  }

  /**
   * Starts the applications of a project's Dev, from the folder of its last deploy, in place of
   * those that run. Nothing starts for a project being deleted, nor once the executor stops.
   */
  private async startDevApps(projectId: string, config: DevConfig) {
    if (config.slot === null) return;
    const home = this.home(projectId);
    const account = await this.isolation.account(projectId, home);
    await this.stopDevApps(projectId);
    if (this.stopping || this.closing.has(projectId)) return;
    const name = projectUser(projectId);
    const folder = join(home, "dev", config.slot);
    const linux = process.platform === "linux";
    const apps = new Map<string, DevProcess>();
    for (const app of config.apps) {
      const env = {
        ...baseEnv(home),
        NODE_ENV: "production",
        PORT: String(app.port),
        LOG_LEVEL: "info",
        DATABASE_URL: this.devBackends.databaseUrlFor(name, config.databasePassword),
        VALKEY_URL: this.devBackends.valkeyUrlFor(name, config.valkeyPassword),
        VALKEY_PREFIX: name,
        ADMIN_API_KEY: app.adminKey,
        // Dev is the environment the tool deploys to try a branch: its rows are written from the
        // console, and its test mode is open, as in development, though it runs built.
        ADMIN_DATA_WRITES: "on",
        ADMIN_TEST_MODE: "on",
        // The commit it runs, that its admin API says (ADR 0022).
        ...(config.commit === null ? {} : { APP_COMMIT: config.commit }),
        NODE_OPTIONS: "--max-old-space-size=512 --enable-source-maps",
      };
      const cwd = join(folder, "apps", app.id);
      const { command, args } = spawnOf((await runOf(cwd)).start, linux);
      const running = new DevProcess({
        command,
        args,
        cwd,
        env,
        account,
        maxMemory: DEV_MEMORY,
        // A line in the logs of the tool at each stop, so that one is seen there too and not only
        // in the console's « Journaux » (first pass of the staging test of 2026-12-13). Without
        // what the application wrote: that is the project's data, kept out of these logs.
        onStop: (how, delay) =>
          this.logger.warn(
            `The Dev application ${app.id} of ${projectId} stopped: ${how}. Starting again in ${delay / 1000} s`,
          ),
      });
      apps.set(app.id, running);
      running.start();
    }
    this.devApps.set(projectId, apps);
  }

  private async stopDevApps(projectId: string) {
    const apps = this.devApps.get(projectId);
    this.devApps.delete(projectId);
    await Promise.all([...(apps?.values() ?? [])].map((app) => app.stop()));
  }

  /**
   * Waits for each application to answer /health: it migrates its database first. One that stops
   * `START_STOPS` times before it answers fails the deploy then, not at the end of the wait: it
   * stops at each start, and its restarts would keep the deploy running for the whole wait (first
   * pass of the staging test of 2026-12-13). It is still started again, as any application of Dev.
   */
  private async waitForDev(projectId: string, config: DevConfig) {
    const until = Date.now() + this.env.DEV_START_TIMEOUT_MS;
    const lines: string[] = [];
    let failed = false;
    for (const app of config.apps) {
      const url = `http://127.0.0.1:${app.port}/health`;
      const running = this.devApps.get(projectId)?.get(app.id);
      let ok = false;
      let stopping = false;
      while (!ok && Date.now() < until && !this.closing.has(projectId)) {
        if ((running?.current.restarts ?? 0) >= START_STOPS) {
          stopping = true;
          break;
        }
        try {
          ok = (await fetch(url, { signal: AbortSignal.timeout(2_000) })).ok;
        } catch {
          ok = false;
        }
        if (!ok) await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (ok) {
        lines.push(`${app.id}: port ${app.port}, answers`);
      } else {
        failed = true;
        const output = running?.current.output ?? "";
        const why = stopping
          ? `stopped ${START_STOPS} times before it answered /health`
          : "does not answer /health";
        lines.push(`${app.id}: port ${app.port}, ${why}\n${tail(output, 8 * 1024)}`);
      }
    }
    return { exitCode: failed ? 1 : 0, output: `${lines.join("\n")}\n` };
  }

  /**
   * At the start of the executor, in the work of the project: the applications of its Dev
   * start again from their last build, after the processes a crash of the executor left behind
   * are stopped.
   */
  private async bootDev(projectId: string, config: DevConfig) {
    try {
      if (config.slot === null) return;
      await this.isolation.kill(projectId);
      await this.devBackends.ensure(projectUser(projectId), {
        database: config.databasePassword,
        valkey: config.valkeyPassword,
      });
      await this.startDevApps(projectId, config);
    } catch (error) {
      this.logger.warn(`The Dev of ${projectId} cannot start again: ${(error as Error).message}`);
    }
  }

  /**
   * Creates a branch from another one and, when the project has a remote, pushes it: a branch the
   * remote lacks would be dropped by the next fetch.
   */
  async createBranch(
    projectId: string,
    input: { name: string; from: string; token?: string | undefined },
  ) {
    const made = await this.locks.run(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return this.published(repository, input.token, (publish) =>
        repository.createBranch(branchName(input.name), branchName(input.from), publish),
      );
    });
    await this.passUnwritten(projectId, input.from, made.name);
    return made;
  }

  /**
   * Tells a branch just made that the migration of its tables is missing, when the one it comes
   * from lacks it: the same code went where that one could not (test of 2026-12-16, O1). With the
   * job that failed, so that its question is asked there too. Still being written: once that ends.
   */
  private async passUnwritten(projectId: string, from: string, name: string) {
    const made = new Date().toISOString();
    const pass = () => this.takeUnwritten(projectId, from, { name, made });
    const jobs = this.board.list(projectId, from, "migrations");
    if (jobs.some((job) => job.status === "queued" || job.status === "running")) {
      void this.locks.run(`${projectId}#work`, pass);
    } else await pass();
  }

  private async takeUnwritten(
    projectId: string,
    from: string,
    { name, made }: { name: string; made: string },
  ) {
    const [latest] = this.board.list(projectId, from, "migrations");
    if (latest?.status !== "failed" || latest.commit === null) return;
    // One asked of the branch itself meanwhile says more; not one of a branch of that name before.
    const [own] = this.board.list(projectId, name, "migrations");
    if (own !== undefined && own.createdAt > made) return;
    const failed = latest.commit;
    try {
      const lacks = await this.locks.read(projectId, async () => {
        const { repository } = await this.repository(projectId);
        const head = await repository.head(name);
        return (
          head !== null &&
          (await ofCommits(() => repository.isAncestor(failed, head))) &&
          (await stillUnwritten(repository, failed, head, null))
        );
      });
      if (!lacks) return;
      const job = { ...structuredClone(latest), id: newJob(name, "migrations").id, branch: name };
      this.board.add(projectId, job);
      await this.keepUnwritten(projectId, job);
    } catch (error) {
      this.logger.warn(
        `Migrations of ${projectId} on ${from} not passed to ${name}: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Moves a branch, its commit pushed first when the project has a remote: the workspace never
   * shows a commit the remote lacks, not even while the remote takes its time to turn it down.
   */
  private async published<T extends object>(
    repository: Repository,
    token: string | undefined,
    move: (publish?: Publish) => Promise<T>,
  ) {
    if ((await repository.remoteUrl()) === null) return { ...(await move()), pushed: false };
    const moved = await move((branch, commit) => repository.push(branch, commit, this.auth(token)));
    return { ...moved, pushed: true };
  }

  /** The commits a branch has and no other does: what its deletion would lose (K32). */
  ownCommits(projectId: string, branch: string) {
    return this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return repository.ownCommits(branchName(branch), OWN_COMMITS);
    });
  }

  /**
   * Deletes a branch (K32), on the remote first when the project has one: a branch kept there would
   * come back with the next fetch. It stays in both when the remote refuses.
   */
  deleteBranch(
    projectId: string,
    input: { name: string; expected: string; unmerged: boolean; token?: string | undefined },
  ) {
    return this.locks.run(projectId, async () => {
      const { repository } = await this.repository(projectId);
      const remote = (await repository.remoteUrl()) !== null;
      const deleted = await repository.deleteBranch(
        input,
        remote
          ? (branch, commit) => repository.pushDeletion(branch, commit, this.auth(input.token))
          : undefined,
      );
      this.forgetWork(projectId, deleted.name);
      return { ...deleted, pushed: remote };
    });
  }

  /**
   * Removes the folders the jobs of a deleted branch ran in, after the job that runs: each holds
   * its dependencies, and nothing would remove them before the project goes. One left behind (a
   * file still open) takes room and nothing else.
   */
  private forgetWork(projectId: string, branch: string) {
    void this.locks
      .run(`${projectId}#work`, async () => {
        const { repository } = await this.repository(projectId);
        // Made again meanwhile: the folders are its own.
        if (await repository.head(branch)) return;
        for (const folder of [
          this.workFolder(projectId, branch),
          this.draftsFolder(projectId, branch),
        ]) {
          await rm(folder, { recursive: true, force: true });
          await rm(indexFile(folder), { force: true });
        }
      })
      .catch((error: unknown) =>
        this.logger.warn(
          `The folders of ${branch} of ${projectId} were not removed: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
  }

  tree(projectId: string, branch: string, path: string) {
    return this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return { branch, path, entries: await repository.tree(branch, path) };
    });
  }

  /** The paths of every file of a branch, for the palette of the console (ADR 0020). */
  files(projectId: string, branch: string) {
    return this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      const { paths, truncated } = await repository.files(branchName(branch), FILES_LIMIT);
      return { branch, paths, truncated };
    });
  }

  /**
   * The element index of a branch: its workflows, functions, events and tables, and what is wrong
   * with them. Kept by commit; the outline of each workflow is left out (the console reads it from
   * the file it opens).
   */
  index(projectId: string, branch: string) {
    return this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      const head = await repository.requireHead(branch);
      const key = `${projectId}\n${head}`;
      let index = this.indexes.get(key);
      if (!index) {
        // Kept from the start, not from its end: the reads that come meanwhile wait for this one.
        index = this.readIndex(repository, head);
        this.indexes.set(key, index);
        index.catch(() => this.indexes.delete(key));
        for (const old of this.indexes.keys()) {
          if (this.indexes.size <= KEPT_INDEXES) break;
          this.indexes.delete(old);
        }
      }
      return { branch, ...(await index) };
    });
  }

  private async readIndex(repository: Repository, head: string) {
    const { files, truncated } = await repository.elementSources(head, INDEX_LIMITS);
    const index = indexProject(files);
    index.problems.push(...(await this.versionProblems(repository, head, files)));
    return summaryOf(head, index, truncated);
  }

  /**
   * The workflows whose code breaks the runs of their version against the commit where it
   * started (ADR 0022): code committed outside the tool, which raises the version itself. A
   * history that cannot be read leaves the check out, never the index.
   */
  private async versionProblems(
    repository: Repository,
    head: string,
    files: { path: string; text: string }[],
  ) {
    const workflows = files.filter(
      (file) => file.path.endsWith(".workflow.ts") && !KEPT_VERSION.test(file.path),
    );
    try {
      const histories = await repository.workflowHistory(
        head,
        workflows.map((file) => file.path),
        HISTORY_LIMITS,
      );
      return workflows.flatMap((file) => {
        const problem = breakingWithoutVersion(
          file.path,
          file.text,
          histories.get(file.path) ?? [],
        );
        return problem ? [problem] : [];
      });
    } catch (error) {
      this.logger.warn(`The versions of ${head} cannot be checked: ${(error as Error).message}`);
      return [];
    }
  }

  /**
   * Where the code of version `version` of the workflow `slug` is (ADR 0022): in the branch
   * itself, or in the newest commit of its history that has it, for the console to restore it
   * for the runs it blocks.
   */
  async versionSource(projectId: string, branch: string, slug: string, version: number) {
    const declares = (path: string, text: string) =>
      readFile(path, text).elements.some(
        (element) =>
          element.kind === "workflow" && element.slug === slug && element.version === version,
      );
    const index = await this.index(projectId, branch);
    const here = index.elements.find(
      (element) =>
        element.kind === "workflow" && element.slug === slug && element.version === version,
    );
    if (here) return { branch, inHead: true, path: here.path, commit: index.head, content: null };
    return this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      const found = await repository.findWorkflowFile(index.head, declares, SOURCE_LIMITS);
      if (!found) {
        throw new NotFound(`No commit of ${branch} has version ${version} of ${slug}`);
      }
      return { branch, inHead: false, path: found.path, commit: found.commit, content: found.text };
    });
  }

  /**
   * When each version of the workflow `slug` started on the branch, and why (ADR 0022,
   * « v4 · abc1234 »): read in the history of its file, as far as the index reads it.
   */
  async versionHistory(projectId: string, branch: string, slug: string) {
    const index = await this.index(projectId, branch);
    const workflow = index.elements.find(
      (element) =>
        element.kind === "workflow" && element.slug === slug && !KEPT_VERSION.test(element.path),
    );
    if (!workflow) throw new NotFound(`No workflow ${slug} in ${branch}`);
    return this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      const history =
        (await repository.workflowHistory(index.head, [workflow.path], HISTORY_LIMITS)).get(
          workflow.path,
        ) ?? [];
      const { versions, complete } = versionStarts(workflow.path, history, {
        bounded: history.length >= HISTORY_LIMITS.perFile,
      });
      return { branch, head: index.head, path: workflow.path, versions, complete };
    });
  }

  file(projectId: string, branch: string, path: string, commit?: string) {
    return this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return { branch, ...(await repository.readFile(branch, path, MAX_FILE_BYTES, commit)) };
    });
  }

  /** The bytes of a file of a branch, whatever they hold, in base64: an image, a download. */
  raw(projectId: string, branch: string, path: string) {
    return this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      const { bytes, ...blob } = await repository.readBlob(branch, path, MAX_RAW_BYTES);
      return { branch, ...blob, content: bytes.toString("base64") };
    });
  }

  /** The committed files of a branch as a zip, in base64: the code of a project with no remote. */
  archive(projectId: string, branch: string, prefix: string) {
    return this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      const { commit, bytes } = await repository.archive(branch, prefix, MAX_ARCHIVE_BYTES);
      return { branch, commit, size: bytes.length, content: bytes.toString("base64") };
    });
  }

  /**
   * Searches the text files of a branch (Ctrl Maj F in the editor), each draft the API sends in
   * place of its file. Read first, then matched in a process apart, which has SEARCH_TIMEOUT_MS: a
   * pattern that backtracks without end holds neither the project, whose deletion waits for its
   * reads, nor the executor. A regular expression that does not read is refused before anything is
   * read.
   */
  async search(projectId: string, input: SearchRequest) {
    try {
      patternOf(input);
    } catch (error) {
      throw new InvalidRequest(`The pattern does not read: ${(error as Error).message}`);
    }
    const read = await this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      const head = await repository.requireHead(input.branch);
      return { head, ...(await repository.textFiles(head, () => true, SEARCH_LIMITS)) };
    });
    const drafted = new Set(input.drafts.map((draft) => draft.path));
    const files = [
      ...read.files
        .filter((file) => !drafted.has(file.path))
        .map((file) => ({ ...file, draft: false })),
      ...input.drafts.flatMap((draft) =>
        draft.content === null ? [] : [{ path: draft.path, text: draft.content, draft: true }],
      ),
    ]
      .filter((file) => !file.text.slice(0, BINARY_PREFIX).includes("\0"))
      // By code point, as git sorts paths.
      .toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const { query, caseSensitive, wholeWord, regex } = input;
    const found = await runSearch(
      { query, caseSensitive, wholeWord, regex, files, limit: SEARCH_RESULTS },
      SEARCH_TIMEOUT_MS,
    );
    return {
      branch: input.branch,
      head: read.head,
      files: found?.files ?? [],
      total: found?.total ?? 0,
      truncated: found?.truncated ?? false,
      partial: read.truncated,
      timedOut: found === undefined,
    };
  }

  /**
   * Commits changes on a branch and, when the project has a remote, pushes them. The branch stays
   * where it is when the remote refuses the push.
   */
  commit(
    projectId: string,
    input: {
      branch: string;
      parent: string | null;
      message: string;
      author: { name: string; email: string };
      changes: Change[];
      token?: string | undefined;
    },
  ) {
    return this.locks.run(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return this.published(repository, input.token, (publish) =>
        repository.commit(input, publish),
      );
    });
  }

  status(projectId: string, input: { branch: string; paths: string[] }) {
    return this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return repository.status(branchName(input.branch), input.paths);
    });
  }

  merge(projectId: string, input: { branch: string; path: string; base: string; content: string }) {
    return this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return repository.merge({ ...input, branch: branchName(input.branch) });
    });
  }

  /**
   * What merging a branch into another would do and bring (ADR 0029), each migration the target
   * lacks with what it may do to the rows there, as said at its commit. Given its commits, what it
   * brought; `sourceCommit` without `targetCommit`: into a target that was absent.
   */
  compare(
    projectId: string,
    input: {
      source: string;
      target: string;
      sourceCommit?: string | undefined;
      targetCommit?: string | undefined;
    },
  ) {
    return this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      const compared = await repository.compare(
        input.source,
        input.target,
        COMPARE_LIMITS,
        input.sourceCommit === undefined
          ? undefined
          : { source: input.sourceCommit, target: input.targetCommit ?? null },
      );
      // What a request merged brought does not depend on what is written now.
      const unwritten =
        input.sourceCommit === undefined
          ? await this.unwrittenIn(projectId, repository, compared)
          : undefined;
      return {
        ...compared,
        ...(unwritten && { unwritten }),
        migrations: compared.migrations.map(({ path, sql }) =>
          sql === null
            ? { path, warnings: [], unread: true as const }
            : { path, warnings: migrationWarnings(path, sql) },
        ),
      };
    });
  }

  /**
   * Replays the migrations a merge would leave on an empty database (K29), and says the first that
   * fails. Once per pair of commits: the text of a commit never changes.
   */
  async checkMigrations(projectId: string, input: { source: string; target: string }) {
    const id = validProjectId(projectId);
    const { heads, target, merged } = await this.locks.read(id, async () => {
      const { repository } = await this.repository(id);
      return repository.migrationsMerged(input.source, input.target, COMPARE_LIMITS.migrations);
    });
    const key = `${id} ${heads}`;
    let check = this.replays.get(key);
    if (check === undefined) {
      check = this.locks.run(`${id}#replay`, () =>
        replayMigrations(this.devBackends, target, merged),
      );
      this.replays.set(key, check);
      if (this.replays.size > REPLAYS) this.replays.delete(this.replays.keys().next().value!);
      // Not told for lack of a Postgres, or of time: asked again the next time.
      check.then(
        (found) => found.state === "unknown" && this.replays.delete(key),
        () => this.replays.delete(key),
      );
    }
    return check;
  }

  /**
   * Merges a branch into another (ADR 0029), and pushes the target when the project has a remote:
   * a git server the tool merges for. The target stays where it is when the push is refused.
   */
  mergeBranches(projectId: string, input: MergeInput & { token?: string | undefined }) {
    return this.locks.run(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return this.published(repository, input.token, (publish) =>
        repository.mergeBranches(input, publish),
      );
    });
  }

  /** The files that conflict when a branch is merged into another (K27). */
  conflicts(projectId: string, input: { source: string; target: string }) {
    return this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return repository.conflicts(input.source, input.target, MAX_FILE_BYTES);
    });
  }

  /** One of them, with the texts of both branches. */
  conflict(projectId: string, input: { source: string; target: string; path: string }) {
    return this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return repository.conflict(input.source, input.target, input.path, MAX_FILE_BYTES);
    });
  }

  /**
   * Settles the conflicts of a merge by a commit on the source, then pushed when the project has a
   * remote: the source stays where it is when the push is refused.
   */
  resolveConflicts(projectId: string, input: ResolutionInput & { token?: string | undefined }) {
    return this.locks.run(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return this.published(repository, input.token, (publish) =>
        repository.resolveConflicts(input, publish),
      );
    });
  }

  /** Where the tool last wrote its code in the history of a branch (ADR 0030, K2). */
  toolCode(projectId: string, input: ToolMarks & { branch: string }) {
    return this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return repository.toolCode(branchName(input.branch), input);
    });
  }

  /** What bringing it up to date would do: the files it changes, and those in conflict. */
  prepareToolCode(projectId: string, input: ToolCodeInput) {
    return this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return repository.prepareToolCode(input, {
        files: COMPARE_LIMITS.files,
        bytes: MAX_FILE_BYTES,
      });
    });
  }

  toolCodeConflict(projectId: string, input: ToolCodeMerge & ToolCodeConflictInput) {
    return this.locks.read(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return repository.toolCodeConflict(input, input, MAX_FILE_BYTES);
    });
  }

  /** Makes the branch that brings it up to date, pushed when the project has a remote. */
  async updateToolCode(
    projectId: string,
    input: ToolCodeUpdate & { label: string; token?: string | undefined },
  ) {
    const made = await this.locks.run(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return this.published(repository, input.token, (publish) =>
        repository.updateToolCode(input, input.label, publish),
      );
    });
    await this.passUnwritten(projectId, input.branch, made.name);
    return made;
  }

  fetch(projectId: string, token: string | undefined) {
    return this.locks.run(projectId, async () => {
      const { repository } = await this.repository(projectId);
      if ((await repository.remoteUrl()) === null) {
        throw new Conflict("This project has no remote repository", "no_remote");
      }
      await repository.fetch(this.auth(token));
      return this.summary(repository);
    });
  }

  /**
   * Links a remote to a project that had none: the remote must be empty, and gets every branch. It
   * is the project's once it has them, as a page may read the project meanwhile.
   */
  async linkRemote(projectId: string, remote: RemoteInput) {
    const url = this.remoteUrl(remote.url);
    return this.locks.run(projectId, async () => {
      const { repository } = await this.repository(projectId);
      if ((await repository.remoteUrl()) !== null) {
        throw new Conflict("This project already has a remote repository", "has_remote");
      }
      const auth = this.auth(remote.token);
      if (!(await repository.remoteIsEmpty(url, auth))) {
        throw new Conflict("The remote repository is not empty", "remote_not_empty");
      }
      await repository.pushAll(url, auth);
      await repository.setRemote(url);
      return this.summary(repository);
    });
  }
}

/** An index as the API gives it: each workflow without its outline. */
function summaryOf(head: string, index: ProjectIndex, truncated: boolean) {
  return {
    head,
    elements: index.elements.map((element) => {
      if (element.kind !== "workflow") return element;
      const { outline: _outline, declared: _declared, ...summary } = element;
      return summary;
    }),
    problems: index.problems,
    // The outlines stay here: what the old versions use goes with the summary, each once.
    oldVersionColumns: [
      ...new Map(
        oldVersionUses(index.elements).map(({ at: _at, ...use }) => [JSON.stringify(use), use]),
      ).values(),
    ],
    truncated,
  };
}
