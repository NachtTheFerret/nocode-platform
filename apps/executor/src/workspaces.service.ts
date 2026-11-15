import { chmod, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";

import { CommandError, runCommand } from "#src/command";
import { type AppEnv, ENV } from "#src/env";
import { Isolation, isolationEnabled } from "#src/isolation";
import { type Job, JobBoard, newJob, type StepName, tail } from "#src/jobs";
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

/**
 * The workspaces of the projects: a folder each, with a bare git repository. Every action on a
 * project waits for the one before it, and runs as the project's own system user when
 * isolation is on.
 */
@Injectable()
export class WorkspacesService implements OnModuleInit {
  private readonly root: string;
  private readonly locks = new Locks();
  private readonly board = new JobBoard();
  private readonly isolation: Isolation;
  private askpass = "";

  constructor(@Inject(ENV) private readonly env: AppEnv) {
    this.root = resolve(env.WORKSPACES_DIR);
    this.isolation = new Isolation(isolationEnabled(env.ISOLATE), runCommand);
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
    const logger = new Logger(WorkspacesService.name);
    await this.isolation.restore(this.root, (message) => logger.warn(message));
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
    void this.locks.run(`${projectId}#work`, () => this.runJob(projectId, job));
    return job;
  }

  jobs(projectId: string, branch: string | undefined) {
    validProjectId(projectId);
    return {
      jobs: this.board.list(projectId, branch === undefined ? undefined : branchName(branch)),
    };
  }

  job(projectId: string, id: string) {
    validProjectId(projectId);
    const job = this.board.get(projectId, id);
    if (!job) throw new NotFound("No such job");
    return job;
  }

  private async runJob(projectId: string, job: Job) {
    job.status = "running";
    job.startedAt = new Date().toISOString();
    const home = this.home(projectId);
    const work = join(home, "work", job.branch.replaceAll("/", "~"));
    const runs: Record<StepName, () => Promise<{ exitCode: number; output: string }>> = {
      checkout: () => this.checkout(projectId, job, work),
      install: () =>
        this.pnpm(projectId, work, ["install", "--store-dir", join(home, ".pnpm-store")]),
      checks: () => this.pnpm(projectId, work, this.env.CHECK_ARGS.split(/\s+/).filter(Boolean)),
    };
    let failed = false;
    for (const step of job.steps) {
      if (failed) {
        step.status = "skipped";
        continue;
      }
      step.status = "running";
      step.startedAt = new Date().toISOString();
      try {
        const { exitCode, output } = await runs[step.name]();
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
      const { repository, account, home } = await this.repository(projectId);
      const commit = await repository.head(job.branch);
      if (commit === null) throw new NotFound(`No branch ${job.branch}`);
      job.commit = commit;
      for (const folder of [join(home, "work"), work]) {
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

  /**
   * pnpm in the folder of a branch, as the project's user, at a low priority on Linux: an exit
   * code other than 0 is an answer (the checks failed), not an error.
   */
  private async pnpm(projectId: string, work: string, args: string[]) {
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
        },
      },
    );
    return { exitCode, output: tail(`${stdout.toString()}${stderr}`) };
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
