import { Inject, Injectable, Logger } from "@nestjs/common";
import { projectName } from "@repo/generator";
import {
  hasConflictMarks,
  type RepositoryTree,
  type ToolCode,
  TOOL_SIDE,
  type toolCodeConflictQuerySchema,
  type updateToolCodeSchema,
} from "@repo/schemas";
import type { z } from "zod";

import { bestEffort, messageOf } from "#src/projects/background";
import { BranchCommits } from "#src/projects/branch-commits.service";
import { ExecutorClient, ExecutorError } from "#src/projects/executor-client";
import { MergeRequestsService } from "#src/projects/merge-requests.service";
import {
  PLATFORM_AUTHOR,
  RepositoryService,
  STARTER_MESSAGE,
} from "#src/projects/repository.service";

/** The commit of what the tool writes: the next update is known by it in the history. */
export const TOOL_MESSAGE = "chore: code of the tool";
/** Of what it wrote before, for the applications added since the last one. */
const BEFORE_MESSAGE = "chore: code of the tool, before its update";
const UPDATE_MESSAGE = "chore: update the code of the tool";
const REQUEST_TITLE = "Update the code of the tool";

/**
 * The subjects that tell the code of the tool in the history of a project: the French ones are
 * those of the projects made before the tool spoke English.
 */
const SUBJECTS = [
  TOOL_MESSAGE,
  STARTER_MESSAGE,
  "chore: code de l'outil",
  "chore: monorepo de départ",
];

/** Flat: `tool/…` has no place in a repository with a branch named `tool`. */
const UPDATE_BRANCH = "tool-update";
/** An update still open may have the name it had in French. */
const UPDATE_BRANCHES = new RegExp(`^(?:${UPDATE_BRANCH}|mise-a-jour-outil)(-\\d+)?$`);
/** The names tried, for a branch made meanwhile under the one that was free. */
const NAME_ATTEMPTS = 5;

/** Where a generated API listens, when its folder no longer says it. */
const DEFAULT_PORT = 3000;

/** The pushes the server turned down or the branch it moved on: the tool takes its branches. */
const REMOTE_REFUSALS = new Set(["remote_moved", "remote_refused"]);

const isMissing = (error: unknown) =>
  error instanceof ExecutorError && error.problem === "not_found";

/**
 * The code the tool wrote in a project, brought up to date (ADR 0030, K2): what it writes today is
 * merged with what the project made of what it wrote last, on a branch of its own, which a merge
 * request brings to the branch it was asked for. Nothing changes before someone merges it.
 */
@Injectable()
export class ToolCodeService {
  private readonly logger = new Logger(ToolCodeService.name);

  constructor(
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
    @Inject(MergeRequestsService) private readonly requests: MergeRequestsService,
    @Inject(BranchCommits) private readonly branchCommits: BranchCommits,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
  ) {}

  /** What an update of a branch would change, and the conflicts to settle first. */
  async read(projectId: string, branch: string): Promise<ToolCode> {
    await this.repositories.existing(projectId);
    const found = await this.executor.toolCode(projectId, {
      branch,
      email: PLATFORM_AUTHOR.email,
      subjects: SUBJECTS,
    });
    if (found.commit === null) {
      return {
        state: "foreign",
        branch,
        head: found.head,
        merge: null,
        files: { total: 0, items: [] },
        conflicts: [],
        request: null,
      };
    }
    const title = await this.titleAt(projectId, branch, found.commit);
    const apps = await this.appsOf(projectId, branch, found.apps);
    const [first] = found.apps;
    // What the tool wrote for an application added since is worked out from one it had then.
    const model =
      first !== undefined && apps.some((app) => !found.apps.includes(app.id))
        ? {
            app: first,
            files: (
              await this.repositories.toolFiles(title, [{ id: first, port: DEFAULT_PORT }])
            ).filter((file) => file.path.startsWith(`apps/${first}/`)),
          }
        : undefined;
    const prepared = await this.executor.prepareToolCode(projectId, {
      branch,
      commit: found.commit,
      apps: apps.map((app) => app.id),
      files: await this.repositories.toolFiles(title, apps),
      ...(model ? { model } : {}),
      message: TOOL_MESSAGE,
      baseMessage: BEFORE_MESSAGE,
      author: PLATFORM_AUTHOR,
    });
    const { head, base, update, files, conflicts } = prepared;
    const paths = [...files.items, ...conflicts].map((file) => file.path);
    const outdated = paths.length > 0;
    return {
      state: outdated ? "outdated" : "up_to_date",
      branch,
      head,
      merge: outdated ? { base, update } : null,
      files,
      conflicts,
      request: await this.openRequest(projectId, branch),
    };
  }

  /** A file both changed: its text in the project and in what the tool writes. */
  async conflict(projectId: string, query: z.output<typeof toolCodeConflictQuerySchema>) {
    await this.repositories.existing(projectId);
    const { branch, ...file } = query;
    return this.executor.toolCodeConflict(projectId, {
      ...file,
      source: branch,
      target: TOOL_SIDE,
    });
  }

  /**
   * Makes the branch of the update, every conflict as chosen, and opens its merge request. A host
   * that refuses the request leaves the branch, and its reason is given with it.
   */
  async update(projectId: string, body: z.output<typeof updateToolCodeSchema>) {
    await this.repositories.existing(projectId);
    const marked = body.files.filter(
      (file) => "content" in file && hasConflictMarks(file.content, body.branch, TOOL_SIDE),
    );
    if (marked.length > 0) {
      throw new ExecutorError(
        409,
        "merge_conflict",
        "Conflict marks are left",
        marked.map((file) => file.path),
      );
    }
    const made = await this.makeBranch(projectId, body);
    await this.branchCommits.follow(projectId, {
      branch: made.name,
      commit: made.commit,
      paths: made.paths,
    });
    const answer = { branch: made.name, commit: made.commit };
    try {
      const { number } = await this.requests.create(projectId, {
        title: body.title ?? REQUEST_TITLE,
        source: made.name,
        target: body.branch,
        author: body.author,
      });
      return { ...answer, request: number, refusal: null };
    } catch (error) {
      if (!(error instanceof ExecutorError)) throw error;
      this.logger.warn(`No request for ${made.name} of ${projectId}: ${error.message}`);
      const { problem, said } = error;
      return { ...answer, request: null, refusal: { problem, ...(said ? { said } : {}) } };
    }
  }

  private async makeBranch(projectId: string, body: z.output<typeof updateToolCodeSchema>) {
    for (let attempt = 1; ; attempt++) {
      const { branches } = await this.executor.describeWorkspace(projectId);
      const taken = new Set(branches.map((branch) => branch.name));
      let name = UPDATE_BRANCH;
      for (let next = 2; taken.has(name); next++) name = `${UPDATE_BRANCH}-${next}`;
      try {
        return await this.repositories.updateToolCode(projectId, {
          ...body,
          name,
          label: TOOL_SIDE,
          message: UPDATE_MESSAGE,
        });
      } catch (error) {
        if (!(error instanceof ExecutorError)) throw error;
        if (error.problem === "branch_exists" && attempt < NAME_ATTEMPTS) continue;
        if (REMOTE_REFUSALS.has(error.problem)) {
          await bestEffort(this.logger, `Branches of ${projectId} not fetched`, () =>
            this.repositories.fetch(projectId),
          );
        }
        throw error;
      }
    }
  }

  /** The number of an update of the branch still open. A host that does not say: none. */
  private async openRequest(projectId: string, branch: string) {
    try {
      const { requests } = await this.requests.list(projectId);
      const open = requests.find(
        (request) =>
          request.state === "open" &&
          request.target === branch &&
          UPDATE_BRANCHES.test(request.source),
      );
      return open?.number ?? null;
    } catch (error) {
      if (!(error instanceof ExecutorError)) throw error;
      this.logger.warn(`The requests of ${projectId} not read: ${messageOf(error)}`);
      return null;
    }
  }

  /**
   * The name the tool gave the monorepo: the title of its README, as it wrote it, or the name of
   * its package. Not that of the project today: renamed since, it would rename the volumes of the
   * databases of its developers with its `compose.yaml`.
   */
  private async titleAt(projectId: string, branch: string, commit: string) {
    const [readme, manifest] = await Promise.all(
      ["README.md", "package.json"].map((path) =>
        this.executor.file(projectId, branch, path, commit),
      ),
    );
    const title = /^# (.+)$/m.exec(readme!.content ?? "")?.[1]?.trim() ?? "";
    const { name } = JSON.parse(manifest!.content ?? "{}") as { name: string };
    return projectName(title) === name ? title : name;
  }

  /**
   * The applications the tool writes on a branch, with their ports: those it wrote there before, and
   * those that have the admin API it gives each one. A folder a developer made is theirs.
   */
  private async appsOf(projectId: string, branch: string, known: readonly string[]) {
    const folders = (await this.entriesOf(projectId, branch, "apps")).filter(
      (entry) => entry.type === "folder",
    );
    const apps = await Promise.all(
      folders.map(async ({ name, path }) => {
        if (!known.includes(name)) {
          const admin = await this.entriesOf(projectId, branch, `${path}/src/admin`);
          if (!admin.some((entry) => entry.name === "admin.module.ts")) return [];
        }
        return [{ id: name, port: await this.portOf(projectId, branch, path) }];
      }),
    );
    return apps.flat();
  }

  private async portOf(projectId: string, branch: string, folder: string) {
    try {
      const { content } = await this.executor.file(projectId, branch, `${folder}/.env.example`);
      return Number(/^PORT=(\d+)\s*$/m.exec(content ?? "")?.[1] ?? DEFAULT_PORT);
    } catch (error) {
      if (isMissing(error)) return DEFAULT_PORT;
      throw error;
    }
  }

  /** What a folder of a branch holds: nothing for one that is not there. */
  private async entriesOf(projectId: string, branch: string, path: string) {
    try {
      return (await this.executor.tree(projectId, branch, path)).entries;
    } catch (error) {
      if (isMissing(error)) return [] satisfies RepositoryTree["entries"];
      throw error;
    }
  }
}
