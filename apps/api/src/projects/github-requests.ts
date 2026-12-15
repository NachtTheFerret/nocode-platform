import type { MergeRequest } from "@repo/schemas";

import { ExecutorError } from "#src/projects/executor-client";
import type { HostRequest, HostRequests } from "#src/projects/host-requests";
import { type HostAnswer, type HostClient, reasonOf } from "#src/projects/repository-hosts";

/** A list of 100 pull requests is a few MB of JSON: past 16, the host is not answering one. */
const MAX_ANSWER_BYTES = 16 * 1024 * 1024;

/** The most pull requests listed: GitHub's largest page. Older ones are read on GitHub. */
export const LISTED_PULLS = 100;

/** A repository of GitHub, or of GitHub Enterprise Server, as its API names it. */
export interface GitHubRepository {
  /** `https://api.github.com/repos/team/shop/`, or `https://git.example.com/api/v3/repos/…/`. */
  api: URL;
  /** `team/shop`, as GitHub names the repository of a pull request's branch. */
  fullName: string;
  /** Its page, without the credentials an address may hold. */
  web: string;
}

/** The repository a remote's address names: github.com has its API apart, a server under `/api/v3`. */
export function gitHubRepository(remoteUrl: string): GitHubRepository {
  const url = new URL(remoteUrl);
  const [owner, name] = url.pathname
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .split("/");
  if (!owner || !name) {
    throw new ExecutorError(
      409,
      "invalid",
      `${url.origin}${url.pathname} names no repository of GitHub (owner/name)`,
    );
  }
  const root = url.hostname === "github.com" ? "https://api.github.com/" : `${url.origin}/api/v3/`;
  return {
    api: new URL(`repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/`, root),
    fullName: `${owner}/${name}`,
    web: `${url.origin}/${owner}/${name}`,
  };
}

/** What GitHub gives of a pull request: the fields read here, the others left. */
interface Pull {
  number: number;
  title: string;
  state: "open" | "closed";
  html_url: string;
  user: { login: string } | null;
  created_at: string;
  closed_at: string | null;
  merged_at: string | null;
  merge_commit_sha: string | null;
  /** Only in the answer of a single pull request. */
  merged_by?: { login: string } | null;
  head: { ref: string; label: string; sha: string; repo: { full_name: string } | null };
  base: { ref: string; sha: string; repo: { full_name: string } };
}

/** A pull request whose branch is in another repository (a fork): the tool has not its branch. */
export const isFork = (pull: Pull) => pull.head.repo?.full_name !== pull.base.repo.full_name;

const iso = (date: string | null) => (date === null ? null : new Date(date).toISOString());

/** A pull request as the tool shows a merge request; GitHub gives logins, not e-mails. */
export function requestOf(pull: Pull): MergeRequest {
  const merged = pull.merged_at !== null;
  return {
    number: pull.number,
    title: pull.title,
    // From a fork, `owner:branch`: as GitHub names it, and no branch of the repository.
    source: isFork(pull) ? pull.head.label : pull.head.ref,
    target: pull.base.ref,
    state: merged ? "merged" : pull.state === "open" ? "open" : "closed",
    author: { name: pull.user?.login ?? "", email: "" },
    createdAt: iso(pull.created_at)!,
    mergedAt: iso(pull.merged_at),
    closedAt: merged ? null : iso(pull.closed_at),
    merge:
      merged && pull.merge_commit_sha !== null
        ? {
            by: { name: pull.merged_by?.login ?? "", email: "" },
            commit: pull.merge_commit_sha,
            // GitHub's own buttons may squash or rebase: how, only GitHub knows.
            method: "host",
          }
        : null,
    url: pull.html_url,
  };
}

/** The message GitHub gives with a refusal, and the messages of its errors. */
function messageOf(answer: HostAnswer) {
  try {
    const body = JSON.parse(answer.text ?? "") as {
      message?: unknown;
      errors?: { message?: unknown; field?: unknown; code?: unknown }[];
    };
    const details = (body.errors ?? [])
      .map((error) => (typeof error.message === "string" ? error.message : undefined))
      .filter((message) => message !== undefined);
    return {
      message: [typeof body.message === "string" ? body.message : "", ...details]
        .filter(Boolean)
        .join(": "),
      errors: body.errors ?? [],
    };
  } catch {
    return { message: `HTTP ${answer.status}`, errors: [] };
  }
}

/**
 * The pull requests of a repository of GitHub (ADR 0029), asked with the token of its remote:
 * GitHub stays their reference, the tool keeps none of them.
 */
export class GitHubRequests implements HostRequests {
  readonly name = "GitHub";

  constructor(
    private readonly client: Pick<HostClient, "send">,
    private readonly repository: GitHubRepository,
    private readonly token: string | undefined,
  ) {}

  private async call(method: string, path: string, body?: unknown) {
    let answer: HostAnswer;
    try {
      answer = await this.client.send(
        method,
        new URL(path, this.repository.api),
        {
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          ...(this.token === undefined ? {} : { authorization: `Bearer ${this.token}` }),
        },
        body,
        MAX_ANSWER_BYTES,
      );
    } catch (error) {
      throw new ExecutorError(
        502,
        "remote_unreachable",
        `GitHub could not be asked: ${reasonOf(error)}`,
      );
    }
    if (answer.status === 401) {
      throw new ExecutorError(502, "remote_auth", "GitHub refused the token of the repository");
    }
    if (answer.status === 403 || answer.status === 429) {
      // A token that may push but not open requests, or the limit of calls reached: its words
      // tell them apart.
      const said = messageOf(answer).message;
      throw new ExecutorError(
        502,
        "host_forbidden",
        `GitHub refused the request: ${said}`,
        undefined,
        said || undefined,
      );
    }
    if (answer.status >= 500 || answer.text === null) {
      throw new ExecutorError(
        502,
        "remote_failed",
        `GitHub failed: ${answer.text === null ? "an answer too large" : messageOf(answer).message}`,
      );
    }
    return answer;
  }

  private static json<T>(answer: HostAnswer): T {
    return JSON.parse(answer.text!) as T;
  }

  /** The 100 latest pull requests, the open ones first. */
  async list() {
    const answer = await this.call(
      "GET",
      `pulls?state=all&sort=created&direction=desc&per_page=${LISTED_PULLS}`,
    );
    if (answer.status === 404) {
      // A repository the token cannot see is not found to it.
      throw new ExecutorError(
        502,
        "host_forbidden",
        `GitHub shows no repository ${this.repository.fullName} to this token`,
      );
    }
    if (answer.status !== 200) throw this.refusal(answer);
    const pulls = GitHubRequests.json<Pull[]>(answer);
    const requests = pulls.map(requestOf);
    return [
      ...requests.filter((request) => request.state === "open"),
      ...requests.filter((request) => request.state !== "open"),
    ];
  }

  async get(number: number): Promise<HostRequest> {
    const pull = await this.pull(number);
    return {
      view: requestOf(pull),
      source: pull.head.ref,
      target: pull.base.ref,
      fork: isFork(pull),
    };
  }

  private async pull(number: number) {
    const answer = await this.call("GET", `pulls/${number}`);
    if (answer.status === 404) {
      throw new ExecutorError(404, "not_found", `No pull request #${number} on GitHub`);
    }
    if (answer.status !== 200) throw this.refusal(answer);
    return GitHubRequests.json<Pull>(answer);
  }

  /** The open one of a pair of branches, if any. */
  private async openOf(source: string, target: string) {
    const owner = this.repository.fullName.split("/")[0]!;
    const answer = await this.call(
      "GET",
      `pulls?state=open&head=${encodeURIComponent(`${owner}:${source}`)}&base=${encodeURIComponent(target)}`,
    );
    if (answer.status !== 200) return undefined;
    return GitHubRequests.json<Pull[]>(answer)[0];
  }

  /** Opens a pull request, by the token's account: GitHub names its author. */
  async create(input: { title: string; source: string; target: string }) {
    const answer = await this.call("POST", "pulls", {
      title: input.title,
      head: input.source,
      base: input.target,
    });
    if (answer.status === 201) return requestOf(GitHubRequests.json<Pull>(answer));
    if (answer.status === 422) {
      const { message, errors } = messageOf(answer);
      if (/already exists/i.test(message)) {
        const open = await this.openOf(input.source, input.target);
        throw new ExecutorError(
          409,
          "merge_request_exists",
          `#${open?.number ?? "?"} already merges ${input.source} into ${input.target}`,
        );
      }
      if (errors.some((error) => error.field === "base")) {
        throw new ExecutorError(
          409,
          "target_absent",
          `GitHub has no branch ${input.target}: make it before a pull request goes into it`,
        );
      }
      if (errors.some((error) => error.field === "head")) {
        throw new ExecutorError(404, "not_found", `GitHub has no branch ${input.source}`);
      }
      if (/no commits between/i.test(message)) {
        throw new ExecutorError(409, "up_to_date", `The branch ${input.target} has it all`);
      }
    }
    throw this.refusal(answer);
  }

  async close(number: number) {
    const answer = await this.call("PATCH", `pulls/${number}`, { state: "closed" });
    if (answer.status === 404) {
      throw new ExecutorError(404, "not_found", `No pull request #${number} on GitHub`);
    }
    if (answer.status !== 200) throw this.refusal(answer);
    return requestOf(GitHubRequests.json<Pull>(answer));
  }

  /**
   * Merges by a merge commit of GitHub, on the head the page read: its protections and its checks
   * apply, and its refusal is said as it gives it.
   */
  async merge(number: number, head: string) {
    const answer = await this.call("PUT", `pulls/${number}/merge`, {
      merge_method: "merge",
      sha: head,
    });
    if (answer.status === 200) return GitHubRequests.json<{ sha: string }>(answer).sha;
    if (answer.status === 409) {
      throw new ExecutorError(409, "branch_moved", "The branch of the pull request moved");
    }
    throw this.refusal(answer);
  }

  /** A refusal GitHub gave, said as it gave it. */
  private refusal(answer: HostAnswer) {
    const said = messageOf(answer).message;
    return new ExecutorError(
      409,
      "host_refused",
      `GitHub refused: ${said}`,
      undefined,
      said || undefined,
    );
  }
}
