import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from "@nestjs/common";

import { baseEnv, CommandError, runCommand } from "#src/command";
import { DevBackends, DevUnavailable } from "#src/dev-backends";
import { DevProcess, killProcessesOf } from "#src/dev-process";
import { allocatePorts, appId, type DevConfig, devPassword, DevStore } from "#src/dev-store";
import { type AppEnv, ENV } from "#src/env";
import { Isolation, isolationEnabled, projectUser } from "#src/isolation";
import { type Job, JobBoard, newJob, type StepName, tail } from "#src/jobs";
import { CLOSE, LanguageServerRefusal, SESSIONS_PER_PROJECT } from "#src/language-server";
import { Locks } from "#src/locks";
import { branchName, InvalidRequest, projectId as validProjectId } from "#src/names";
import {
  Conflict,
  gitPrefix,
  NotFound,
  type RemoteAuth,
  Repository,
  type Change,
} from "#src/repository";

/** The largest file the editor gets: larger ones are refused. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;

export type RemoteInput = { url: string; token?: string | undefined };

/** A step of a job: an exit code other than 0 is an answer (it failed), not an error. */
type StepRun = () => Promise<{ exitCode: number; output: string }>;

/**
 * What the API asks of a project's Dev: its branch, and the admin key of each application. A
 * branch the repository lacks is made from its default branch, pushed with the token.
 */
export type DevInput = {
  branch: string;
  apps: { id: string; adminKey: string }[];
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
};

/** Where drizzle-kit writes the migrations of a project, as `pnpm bootstrap` has them. */
const MIGRATIONS = "packages/db/migrations";

/** The id git gives a file: equal contents, equal ids. */
function blobOf(content: Buffer) {
  return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

/**
 * The workspaces of the projects: a folder each, with a bare git repository. Every action on a
 * project waits for the one before it, and runs as the project's own system user when
 * isolation is on.
 */
@Injectable()
export class WorkspacesService implements OnModuleInit, OnApplicationShutdown {
  private readonly root: string;
  private readonly locks = new Locks();
  private readonly board = new JobBoard();
  private readonly isolation: Isolation;
  private readonly devStore: DevStore;
  private readonly devBackends: DevBackends;
  /** The applications of Dev that run, by project then by application. */
  private readonly devApps = new Map<string, Map<string, DevProcess>>();
  private readonly logger = new Logger(WorkspacesService.name);
  /** The language servers of each project that run. */
  private readonly languageServers = new Map<string, number>();
  private askpass = "";

  constructor(@Inject(ENV) private readonly env: AppEnv) {
    this.root = resolve(env.WORKSPACES_DIR);
    this.isolation = new Isolation(isolationEnabled(env.ISOLATE), runCommand);
    this.devStore = new DevStore(this.root);
    this.devBackends = new DevBackends(env.DEV_DATABASE_URL, env.DEV_VALKEY_URL);
  }

  async onModuleInit() {
    await mkdir(this.root, { recursive: true });
    // Git asks this script for the user name and the token of a remote: it reads the token from
    // the environment of the one git command that needs it, and holds no secret itself.
    this.askpass = join(tmpdir(), `nocode-askpass-${process.pid}.sh`);
    await writeFile(
      this.askpass,
      '#!/bin/sh\ncase "$1" in\n  Username*) echo "x-access-token" ;;\n  *) echo "$NOCODE_GIT_TOKEN" ;;\nesac\n',
    );
    await chmod(this.askpass, 0o755);
    // The users of the projects live in the container: a new one makes them again first.
    await this.isolation.restore(this.root, (message) => this.logger.warn(message));
    // Dev runs again as it was, from what its last deploy built: in the background.
    void this.bootDev();
  }

  async onApplicationShutdown() {
    await Promise.all(
      [...this.devApps.values()].flatMap((apps) =>
        [...apps.values()].map((app) => app.stop(5_000)),
      ),
    );
  }

  private home(projectId: string) {
    return join(this.root, validProjectId(projectId));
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
    const account = await this.isolation.account(projectId, home);
    if (mustExist) {
      try {
        await stat(join(dir, "HEAD"));
      } catch {
        throw new NotFound("This project has no workspace", "no_workspace");
      }
    }
    const repository = new Repository(dir, (args, options = {}) =>
      runCommand("git", [...gitPrefix(dir), ...args], {
        cwd: home,
        timeoutMs: this.env.COMMAND_TIMEOUT_MS,
        account,
        ...(options.env ? { env: options.env } : {}),
        ...(options.input !== undefined ? { input: options.input } : {}),
        ...(options.maxOutput !== undefined ? { maxOutput: options.maxOutput } : {}),
        ...(options.accept ? { accept: options.accept } : {}),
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
    return this.locks.run(projectId, async () => {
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
        // A workspace half made would block the next attempt; its user would outlive it.
        await rm(home, { recursive: true, force: true });
        await this.isolation.forget(projectId);
        throw error;
      }
    });
  }

  describe(projectId: string) {
    return this.locks.run(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return this.summary(repository);
    });
  }

  delete(projectId: string) {
    return this.locks.run(projectId, async () => {
      await this.removeDev(projectId);
      await rm(this.home(projectId), { recursive: true, force: true });
      await this.isolation.forget(projectId);
      this.board.forget(projectId);
    });
  }

  /**
   * Checks a branch as a CI would: its head put in a folder of its own, installed with pnpm, then
   * checked (CHECK_ARGS). It runs in the background, one job of a project at a time, apart from
   * the actions on its repository, which do not wait for it.
   */
  async startChecks(projectId: string, input: { branch: string }) {
    const branch = branchName(input.branch);
    await this.locks.run(projectId, async () => {
      const { repository } = await this.repository(projectId);
      if ((await repository.head(branch)) === null) throw new NotFound(`No branch ${branch}`);
    });
    const job = this.board.add(projectId, newJob(branch));
    const work = join(this.home(projectId), "work", branch.replaceAll("/", "~"));
    void this.locks.run(`${projectId}#work`, () =>
      this.runJob(job, {
        checkout: () => this.checkout(projectId, job, work),
        install: () => this.install(projectId, work),
        checks: () => this.pnpm(projectId, work, this.env.CHECK_ARGS.split(/\s+/).filter(Boolean)),
      }),
    );
    return job;
  }

  jobs(projectId: string, branch: string | undefined, kind?: Job["kind"]) {
    validProjectId(projectId);
    return {
      jobs: this.board.list(projectId, branch === undefined ? undefined : branchName(branch), kind),
    };
  }

  job(projectId: string, id: string) {
    validProjectId(projectId);
    const job = this.board.get(projectId, id);
    if (!job) throw new NotFound("No such job");
    return job;
  }

  /** Runs the steps of a job in order: a step that fails skips the ones after it. */
  private async runJob(job: Job, runs: Partial<Record<StepName, StepRun>>) {
    job.status = "running";
    job.startedAt = new Date().toISOString();
    let failed = false;
    for (const step of job.steps) {
      if (failed) {
        step.status = "skipped";
        continue;
      }
      step.status = "running";
      step.startedAt = new Date().toISOString();
      try {
        const run = runs[step.name];
        if (!run) throw new Error(`No step ${step.name}`);
        const { exitCode, output } = await run();
        step.exitCode = exitCode;
        step.output = output;
        step.status = exitCode === 0 ? "passed" : "failed";
      } catch (error) {
        step.status = "failed";
        step.output =
          error instanceof CommandError && error.reason === "timeout"
            ? `Stopped: longer than ${this.env.JOB_STEP_TIMEOUT_MS} ms`
            : error instanceof Error
              ? error.message
              : String(error);
      }
      step.endedAt = new Date().toISOString();
      failed = step.status === "failed";
    }
    job.status = failed ? "failed" : "passed";
    job.endedAt = new Date().toISOString();
  }

  /** The head of the branch in its folder, owned by the project's user. */
  private checkout(projectId: string, job: Job, work: string) {
    return this.locks.run(projectId, async () => {
      const { repository, account } = await this.repository(projectId);
      const commit = await repository.head(job.branch);
      if (commit === null) throw new NotFound(`No branch ${job.branch}`);
      job.commit = commit;
      for (const folder of [dirname(work), work]) {
        try {
          await stat(folder);
        } catch {
          await mkdir(folder, { recursive: true });
          await this.isolation.own(folder, account);
        }
      }
      await repository.checkout(commit, work, `${work}.index`);
      return { exitCode: 0, output: `${commit}\n` };
    });
  }

  /** `pnpm install` in a folder, with the project's own store. */
  private install(projectId: string, folder: string) {
    return this.pnpm(projectId, folder, [
      "install",
      "--store-dir",
      join(this.home(projectId), ".pnpm-store"),
    ]);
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
  ) {
    const home = this.home(projectId);
    const account = await this.isolation.account(projectId, home);
    const linux = process.platform === "linux";
    const { stdout, stderr, exitCode } = await runCommand(
      linux ? "nice" : this.env.PNPM,
      linux ? ["-n", "10", this.env.PNPM, ...args] : args,
      {
        cwd: work,
        timeoutMs: this.env.JOB_STEP_TIMEOUT_MS,
        account,
        maxOutput: 64 * 1024 * 1024,
        accept: () => true,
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
   * Writes the migrations of a project's tables with its own drizzle-kit, as `pnpm bootstrap`
   * does on a developer's machine, and commits what it wrote on the branch: the first one after
   * the starter monorepo, which Dev needs to build. A job in the background, after those before
   * it; the jobs after it (a deploy of Dev) find the commit.
   */
  async startMigrations(projectId: string, input: MigrationsInput) {
    const branch = branchName(input.branch);
    await this.locks.run(projectId, async () => {
      const { repository } = await this.repository(projectId);
      if ((await repository.head(branch)) === null) throw new NotFound(`No branch ${branch}`);
    });
    const job = this.board.add(projectId, newJob(branch, "migrations"));
    const work = join(this.home(projectId), "work", branch.replaceAll("/", "~"));
    void this.locks.run(`${projectId}#work`, () =>
      this.runJob(job, {
        checkout: () => this.checkout(projectId, job, work),
        install: () => this.install(projectId, work),
        // drizzle-kit generate reads the schema only: the address is never reached.
        generate: () =>
          this.pnpm(
            projectId,
            work,
            ["--filter", "@repo/db", "db:generate", ...(input.name ? ["--name", input.name] : [])],
            { DATABASE_URL: "postgres://generate@127.0.0.1:1/generate" },
          ),
        commit: () => this.commitMigrations(projectId, job, work, input),
      }),
    );
    return job;
  }

  /** Commits the files of the migrations that the head of the branch lacks or has otherwise. */
  private async commitMigrations(
    projectId: string,
    job: Job,
    work: string,
    input: MigrationsInput,
  ) {
    let names: string[];
    try {
      names = await readdir(join(work, MIGRATIONS), { recursive: true });
    } catch {
      return { exitCode: 0, output: "No migration: the project has no packages/db\n" };
    }
    const files: { path: string; content: Buffer }[] = [];
    for (const name of names) {
      const path = `${MIGRATIONS}/${name.replaceAll("\\", "/")}`;
      if ((await stat(join(work, path))).isFile()) {
        files.push({ path, content: await readFile(join(work, path)) });
      }
    }
    const { files: atHead } = await this.status(projectId, {
      branch: job.branch,
      paths: files.map((file) => file.path),
    });
    const known = new Map(atHead.map((file) => [file.path, file.sha]));
    const changes = files
      .filter((file) => known.get(file.path) !== blobOf(file.content))
      .map((file) => ({ path: file.path, content: file.content.toString("utf8") }));
    if (changes.length === 0) return { exitCode: 0, output: "No new migration\n" };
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
      output: `${changes.map((change) => change.path).join("\n")}\nCommit ${result.commit}${result.pushed ? ", pushed" : ""}\n`,
    };
  }

  /** Makes a branch from the default one when the repository lacks it. */
  private async ensureBranch(projectId: string, branch: string, token: string | undefined) {
    const from = await this.locks.run(projectId, async () => {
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
    try {
      await stat(join(home, "repo.git", "HEAD"));
    } catch {
      throw new LanguageServerRefusal(CLOSE.notFound, "no_workspace");
    }
    const folder = join(home, "work", name.replaceAll("/", "~"));
    const locate = join(folder, "node_modules", "@typescript", "native", "lib", "getExePath.js");
    try {
      await stat(locate);
    } catch {
      throw new LanguageServerRefusal(CLOSE.notInstalled, "not_installed");
    }
    const running = this.languageServers.get(id) ?? 0;
    if (running >= SESSIONS_PER_PROJECT) throw new LanguageServerRefusal(CLOSE.busy, "busy");
    this.languageServers.set(id, running + 1);
    const done = () => this.languageServers.set(id, (this.languageServers.get(id) ?? 1) - 1);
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
      let counted = true;
      const end = () => {
        if (!counted) return;
        counted = false;
        done();
      };
      server.once("exit", end);
      server.once("error", end);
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
    await this.locks.run(projectId, () => this.repository(projectId));
    const config = await this.locks.run(`${projectId}#dev`, async () => {
      const others = (await this.devStore.list()).filter((entry) => entry.projectId !== projectId);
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
    void this.locks.run(`${projectId}#work`, () => this.runDeploy(projectId, job, input.token));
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

  /** Stops the Dev of a project and removes it: its folders, its database, its Valkey user. */
  deleteDev(projectId: string) {
    return this.locks.run(`${projectId}#work`, () => this.removeDev(validProjectId(projectId)));
  }

  private async removeDev(projectId: string) {
    await this.stopDevApps(projectId);
    const config = await this.devStore.read(projectId);
    if (!config) return;
    if (this.devBackends.available) await this.devBackends.drop(projectUser(projectId));
    await rm(join(this.home(projectId), "dev"), { recursive: true, force: true });
    await this.devStore.remove(projectId);
  }

  private async runDeploy(projectId: string, job: Job, token?: string) {
    // The configuration as it is now: a later deploy may have changed it while this one waited.
    const config = await this.devStore.read(projectId);
    if (!config) {
      job.status = "failed";
      job.endedAt = new Date().toISOString();
      return;
    }
    const slot = config.slot === "a" ? "b" : "a";
    const folder = join(this.home(projectId), "dev", slot);
    await this.runJob(job, {
      checkout: async () => {
        await this.ensureBranch(projectId, config.branch, token);
        return this.checkout(projectId, job, folder);
      },
      install: () => this.install(projectId, folder),
      build: () =>
        this.pnpm(projectId, folder, [
          "turbo",
          "run",
          "build",
          ...config.apps.map((app) => `--filter=${app.id}`),
          "--output-logs=errors-only",
        ]),
      database: async () => {
        const name = projectUser(projectId);
        await this.devBackends.ensure(name, {
          database: config.databasePassword,
          valkey: config.valkeyPassword,
        });
        return { exitCode: 0, output: `Postgres: database ${name}\nValkey: user ${name}\n` };
      },
      start: async () => {
        await this.stopDevApps(projectId);
        await this.devStore.write(projectId, {
          ...config,
          slot,
          commit: job.commit,
          deployedAt: new Date().toISOString(),
        });
        await this.startDevApps(projectId, { ...config, slot });
        return this.waitForDev(projectId, config);
      },
    });
  }

  /** Starts the applications of a project's Dev, from the folder of its last deploy. */
  private async startDevApps(projectId: string, config: DevConfig) {
    if (config.slot === null) return;
    const home = this.home(projectId);
    const account = await this.isolation.account(projectId, home);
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
        NODE_OPTIONS: "--max-old-space-size=512 --enable-source-maps",
      };
      // The executor's own Node: the version of the tool, which the projects ask for too.
      const node = [process.execPath, "dist/main.js"];
      const running = new DevProcess({
        command: linux ? "nice" : process.execPath,
        args: linux ? ["-n", "10", ...node] : node.slice(1),
        cwd: join(folder, "apps", app.id),
        env,
        account,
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

  /** Waits for each application to answer /health: it migrates its database first. */
  private async waitForDev(projectId: string, config: DevConfig) {
    const until = Date.now() + this.env.DEV_START_TIMEOUT_MS;
    const lines: string[] = [];
    let failed = false;
    for (const app of config.apps) {
      const url = `http://127.0.0.1:${app.port}/health`;
      let ok = false;
      while (!ok && Date.now() < until) {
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
        const output = this.devApps.get(projectId)?.get(app.id)?.current.output ?? "";
        lines.push(
          `${app.id}: port ${app.port}, does not answer /health\n${tail(output, 8 * 1024)}`,
        );
      }
    }
    return { exitCode: failed ? 1 : 0, output: `${lines.join("\n")}\n` };
  }

  /**
   * At the start of the executor: the applications of every Dev start again from their last
   * build, after the processes a crash of the executor left behind are stopped.
   */
  private async bootDev() {
    for (const { projectId, config } of await this.devStore.list()) {
      try {
        if (config.slot === null) continue;
        const account = await this.isolation.account(projectId, this.home(projectId));
        if (account) await killProcessesOf(account.uid);
        await this.devBackends.ensure(projectUser(projectId), {
          database: config.databasePassword,
          valkey: config.valkeyPassword,
        });
        await this.startDevApps(projectId, config);
      } catch (error) {
        this.logger.warn(`The Dev of ${projectId} cannot start again: ${(error as Error).message}`);
      }
    }
  }

  /**
   * Creates a branch from another one and, when the project has a remote, pushes it: a branch the
   * remote lacks would be dropped by the next fetch.
   */
  createBranch(
    projectId: string,
    input: { name: string; from: string; token?: string | undefined },
  ) {
    return this.locks.run(projectId, async () => {
      const { repository } = await this.repository(projectId);
      const branch = await repository.createBranch(branchName(input.name), branchName(input.from));
      if ((await repository.remoteUrl()) === null) return { ...branch, pushed: false };
      try {
        await repository.push(branch.name, branch.head, this.auth(input.token));
      } catch (error) {
        await repository.moveBack(branch.name, branch.head, null);
        throw error;
      }
      return { ...branch, pushed: true };
    });
  }

  tree(projectId: string, branch: string, path: string) {
    return this.locks.run(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return { branch, path, entries: await repository.tree(branch, path) };
    });
  }

  file(projectId: string, branch: string, path: string) {
    return this.locks.run(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return { branch, ...(await repository.readFile(branch, path, MAX_FILE_BYTES)) };
    });
  }

  /**
   * Commits changes on a branch and, when the project has a remote, pushes them. A push the
   * remote refuses puts the branch back: the workspace never holds a commit the remote lacks.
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
      const result = await repository.commit(input);
      const remote = await repository.remoteUrl();
      if (remote === null) return { ...result, pushed: false };
      try {
        await repository.push(result.branch, result.commit, this.auth(input.token));
      } catch (error) {
        await repository.moveBack(result.branch, result.commit, result.parent);
        throw error;
      }
      return { ...result, pushed: true };
    });
  }

  status(projectId: string, input: { branch: string; paths: string[] }) {
    return this.locks.run(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return repository.status(branchName(input.branch), input.paths);
    });
  }

  merge(projectId: string, input: { branch: string; path: string; base: string; content: string }) {
    return this.locks.run(projectId, async () => {
      const { repository } = await this.repository(projectId);
      return repository.merge({ ...input, branch: branchName(input.branch) });
    });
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

  /** Links a remote to a project that had none: the remote must be empty, and gets every branch. */
  async linkRemote(projectId: string, remote: RemoteInput) {
    const url = this.remoteUrl(remote.url);
    return this.locks.run(projectId, async () => {
      const { repository } = await this.repository(projectId);
      if ((await repository.remoteUrl()) !== null) {
        throw new Conflict("This project already has a remote repository", "has_remote");
      }
      await repository.setRemote(url);
      const auth = this.auth(remote.token);
      try {
        if (!(await repository.remoteIsEmpty(auth))) {
          throw new Conflict("The remote repository is not empty", "remote_not_empty");
        }
        await repository.pushAll(auth);
      } catch (error) {
        await repository.unsetRemote();
        throw error;
      }
      return this.summary(repository);
    });
  }
}
