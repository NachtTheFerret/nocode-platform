import type { MergeRequest } from "@repo/schemas";

import { ExecutorError } from "#src/projects/executor-client";
import type { HostRequest, HostRequests } from "#src/projects/host-requests";
import { type HostAnswer, type HostClient, reasonOf } from "#src/projects/repository-hosts";

/** A list of 100 merge requests is a few MB of JSON: past 16, the host is not answering one. */
const MAX_ANSWER_BYTES = 16 * 1024 * 1024;

/** The most merge requests listed: GitLab's largest page. Older ones are read on GitLab. */
export const LISTED_MERGE_REQUESTS = 100;

/** A project of GitLab, on gitlab.com or a server of its own, as its API names it. */
export interface GitLabProject {
  /** `https://gitlab.com/api/v4/projects/team%2Fshop/`: its path, a group's included, encoded. */
  api: URL;
  /** `team/shop`, or `team/sub/shop` in a subgroup. */
  path: string;
}

/**
 * The project a remote's address names: GitLab at the root of the server, as recognizing it asks
 * (`/api/v4/version`). A project in subgroups has each of them in its path.
 */
export function gitLabProject(remoteUrl: string): GitLabProject {
  const url = new URL(remoteUrl);
  const path = url.pathname
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");
  if (path.split("/").filter(Boolean).length < 2) {
    throw new ExecutorError(
      409,
      "invalid",
      `${url.origin}${url.pathname} names no project of GitLab (group/name)`,
    );
  }
  return { api: new URL(`api/v4/projects/${encodeURIComponent(path)}/`, url.origin), path };
}

/** What GitLab gives of a merge request: the fields read here, the others left. */
interface GitLabRequest {
  iid: number;
  title: string;
  state: "opened" | "closed" | "locked" | "merged";
  web_url: string;
  author: { username: string } | null;
  created_at: string;
  merged_at: string | null;
  closed_at: string | null;
  merge_user?: { username: string } | null;
  /** Deprecated for `merge_user`, which older servers do not give. */
  merged_by?: { username: string } | null;
  merge_commit_sha: string | null;
  squash_commit_sha?: string | null;
  /** The head of its source. */
  sha: string;
  source_branch: string;
  target_branch: string;
  source_project_id: number;
  target_project_id: number;
}

/** A merge request from a branch of another project (a fork): the tool has not its branch. */
const isFork = (request: GitLabRequest) => request.source_project_id !== request.target_project_id;

const iso = (date: string | null) => (date === null ? null : new Date(date).toISOString());

/** A merge request of GitLab as the tool shows one; GitLab gives usernames, not e-mails. */
export function requestOf(request: GitLabRequest): MergeRequest {
  const merged = request.state === "merged";
  return {
    number: request.iid,
    title: request.title,
    // From a fork, `<its project>:<branch>`: a colon is in no branch name, so never the
    // repository's own; GitLab gives the number of the project, not its path.
    source: isFork(request)
      ? `${request.source_project_id}:${request.source_branch}`
      : request.source_branch,
    target: request.target_branch,
    // Locked is a merge under way, for a moment: still open.
    state: merged ? "merged" : request.state === "closed" ? "closed" : "open",
    author: { name: request.author?.username ?? "", email: "" },
    createdAt: iso(request.created_at)!,
    mergedAt: merged ? (iso(request.merged_at) ?? iso(request.closed_at)) : null,
    closedAt: request.state === "closed" ? iso(request.closed_at) : null,
    merge: merged
      ? {
          by: {
            name: request.merge_user?.username ?? request.merged_by?.username ?? "",
            email: "",
          },
          // A fast-forward makes no commit: the target is then at the source's head.
          commit: request.merge_commit_sha ?? request.squash_commit_sha ?? request.sha,
          // GitLab may squash, or fast-forward only: how, only GitLab knows.
          method: "host",
        }
      : null,
    url: request.web_url,
  };
}

/**
 * What GitLab says with a refusal: a `message` that is a text, a list of texts, or texts by field,
 * or an OAuth `error_description` for a token without the scope.
 */
export function messageOf(answer: HostAnswer) {
  try {
    const body = JSON.parse(answer.text ?? "") as {
      message?: unknown;
      error?: unknown;
      error_description?: unknown;
    };
    const texts = (value: unknown): string[] =>
      typeof value === "string"
        ? [value]
        : Array.isArray(value)
          ? value.flatMap(texts)
          : typeof value === "object" && value !== null
            ? Object.entries(value).flatMap(([field, inner]) =>
                texts(inner).map((text) => `${field} ${text}`),
              )
            : [];
    const said = [...texts(body.message), ...texts(body.error_description)].join(": ");
    return said || (typeof body.error === "string" ? body.error : `HTTP ${answer.status}`);
  } catch {
    return `HTTP ${answer.status}`;
  }
}

/**
 * The merge requests of a project of GitLab (ADR 0029), asked with the token of its remote:
 * GitLab stays their reference, the tool keeps none of them.
 */
export class GitLabRequests implements HostRequests {
  readonly name = "GitLab";

  constructor(
    private readonly client: Pick<HostClient, "send">,
    private readonly project: GitLabProject,
    private readonly token: string | undefined,
  ) {}

  private async call(method: string, path: string, body?: unknown) {
    let answer: HostAnswer;
    try {
      answer = await this.client.send(
        method,
        new URL(path, this.project.api),
        {
          accept: "application/json",
          // As recognizing GitLab sends it, its own header.
          ...(this.token === undefined ? {} : { "private-token": this.token }),
        },
        body,
        MAX_ANSWER_BYTES,
      );
    } catch (error) {
      throw new ExecutorError(
        502,
        "remote_unreachable",
        `GitLab could not be asked: ${reasonOf(error)}`,
      );
    }
    if (answer.status === 401) {
      throw new ExecutorError(502, "remote_auth", "GitLab refused the token of the repository");
    }
    if (answer.status === 403 || answer.status === 429) {
      // A token without the scope `api`, a role that may not, or the limit of calls reached: its
      // words tell them apart.
      const said = messageOf(answer);
      throw new ExecutorError(
        502,
        "host_forbidden",
        `GitLab refused the request: ${said}`,
        undefined,
        said,
      );
    }
    if (answer.status >= 500 || answer.text === null) {
      throw new ExecutorError(
        502,
        "remote_failed",
        `GitLab failed: ${answer.text === null ? "an answer too large" : messageOf(answer)}`,
      );
    }
    return answer;
  }

  private static json<T>(answer: HostAnswer): T {
    return JSON.parse(answer.text!) as T;
  }

  /** The 100 latest merge requests, the open ones first. */
  async list() {
    const answer = await this.call(
      "GET",
      `merge_requests?state=all&order_by=created_at&sort=desc&per_page=${LISTED_MERGE_REQUESTS}`,
    );
    if (answer.status === 404) {
      // A project the token cannot see is not found to it.
      throw new ExecutorError(
        502,
        "host_forbidden",
        `GitLab shows no project ${this.project.path} to this token`,
      );
    }
    if (answer.status !== 200) throw this.refusal(answer);
    const requests = GitLabRequests.json<GitLabRequest[]>(answer).map(requestOf);
    return [
      ...requests.filter((request) => request.state === "open"),
      ...requests.filter((request) => request.state !== "open"),
    ];
  }

  async get(number: number): Promise<HostRequest> {
    const request = await this.request(number);
    return {
      view: requestOf(request),
      source: request.source_branch,
      target: request.target_branch,
      fork: isFork(request),
    };
  }

  private async request(number: number) {
    const answer = await this.call("GET", `merge_requests/${number}`);
    if (answer.status === 404) {
      throw new ExecutorError(404, "not_found", `No merge request !${number} on GitLab`);
    }
    if (answer.status !== 200) throw this.refusal(answer);
    return GitLabRequests.json<GitLabRequest>(answer);
  }

  /** The open one of a pair of branches, if any. */
  private async openOf(source: string, target: string) {
    const answer = await this.call(
      "GET",
      `merge_requests?state=opened&source_branch=${encodeURIComponent(source)}&target_branch=${encodeURIComponent(target)}`,
    );
    if (answer.status !== 200) return undefined;
    return GitLabRequests.json<GitLabRequest[]>(answer)[0];
  }

  /**
   * Opens a merge request, by the token's account: GitLab names its author. GitLab documents no
   * answer for its refusals: they are told apart by its words, whatever their status.
   */
  async create(input: { title: string; source: string; target: string }) {
    const answer = await this.call("POST", "merge_requests", {
      title: input.title,
      source_branch: input.source,
      target_branch: input.target,
    });
    if (answer.status === 201) return requestOf(GitLabRequests.json<GitLabRequest>(answer));
    const said = messageOf(answer);
    if (/already exists/i.test(said)) {
      const number =
        /!(\d+)/.exec(said)?.[1] ?? (await this.openOf(input.source, input.target))?.iid;
      throw new ExecutorError(
        409,
        "merge_request_exists",
        `#${number ?? "?"} already merges ${input.source} into ${input.target}`,
      );
    }
    if (/target.?branch/i.test(said) && /(not exist|not found|invalid)/i.test(said)) {
      throw new ExecutorError(
        409,
        "target_absent",
        `GitLab has no branch ${input.target}: make it before a merge request goes into it`,
      );
    }
    if (/source.?branch/i.test(said) && /(not exist|not found|invalid)/i.test(said)) {
      throw new ExecutorError(404, "not_found", `GitLab has no branch ${input.source}`);
    }
    throw this.refusal(answer);
  }

  async close(number: number) {
    const answer = await this.call("PUT", `merge_requests/${number}`, { state_event: "close" });
    if (answer.status === 404) {
      throw new ExecutorError(404, "not_found", `No merge request !${number} on GitLab`);
    }
    if (answer.status !== 200) throw this.refusal(answer);
    return requestOf(GitLabRequests.json<GitLabRequest>(answer));
  }

  /**
   * Merges by GitLab's merge, on the head the page read: its protections, its pipelines and its
   * merge method apply (a project that fast-forwards only refuses two branches that went apart),
   * and its refusal is said as it gives it. Never squashed, and the source branch stays.
   */
  async merge(number: number, head: string) {
    let answer: HostAnswer;
    try {
      answer = await this.call("PUT", `merge_requests/${number}/merge`, {
        sha: head,
        squash: false,
        should_remove_source_branch: false,
      });
    } catch (error) {
      // 401 here is also a role that may not merge: the token itself serves the other calls.
      if (error instanceof ExecutorError && error.problem === "remote_auth") {
        throw new ExecutorError(
          502,
          "host_forbidden",
          "GitLab refused the merge to this token",
          undefined,
          "401 Unauthorized",
        );
      }
      throw error;
    }
    if (answer.status === 200) {
      const merged = GitLabRequests.json<GitLabRequest>(answer);
      return merged.merge_commit_sha ?? merged.squash_commit_sha ?? merged.sha;
    }
    if (answer.status === 409) {
      throw new ExecutorError(409, "branch_moved", "The branch of the merge request moved");
    }
    throw this.refusal(answer);
  }

  /** A refusal GitLab gave, said as it gave it. */
  private refusal(answer: HostAnswer) {
    const said = messageOf(answer);
    return new ExecutorError(409, "host_refused", `GitLab refused: ${said}`, undefined, said);
  }
}
