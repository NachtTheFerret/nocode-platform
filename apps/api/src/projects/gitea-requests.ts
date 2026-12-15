import { FAILED_DEPENDENCY, type MergeRequest } from "@repo/schemas";

import { ExecutorError } from "#src/projects/executor-client";
import { HostApi } from "#src/projects/host-api";
import type { HostRequest, HostRequests } from "#src/projects/host-requests";
import type { HostAnswer, HostClient } from "#src/projects/repository-hosts";

/** The most pull requests of a page: what Gitea and Forgejo give by default at most. */
const PAGE = 50;

/** The pages listed: 100 pull requests, as of GitHub. Older ones are read on the host. */
const LISTED_PAGES = 2;

/** A repository of Gitea or Forgejo, as their API names it. */
export interface GiteaRepository {
  /** `https://codeberg.org/api/v1/repos/team/shop/`. */
  api: URL;
  /** `team/shop`. */
  fullName: string;
}

/**
 * The repository a remote's address names: Gitea or Forgejo at the root of the server, as
 * recognizing them asks (`/api/v1/version`).
 */
export function giteaRepository(remoteUrl: string): GiteaRepository {
  const url = new URL(remoteUrl);
  const [owner, name, ...rest] = url.pathname
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .split("/")
    .filter(Boolean);
  if (!owner || !name || rest.length > 0) {
    throw new ExecutorError(
      409,
      "invalid",
      `${url.origin}${url.pathname} names no repository (owner/name)`,
    );
  }
  return {
    api: new URL(`api/v1/repos/${owner}/${name}/`, url.origin),
    fullName: `${owner}/${name}`,
  };
}

/** One side of a pull request. */
interface Side {
  /** The name of its branch; empty for one pushed without a branch (`refs/for/…`). */
  label: string;
  /** Its branch, or `refs/pull/<number>/head` once the branch is gone. */
  ref: string;
  sha: string;
  /** -1 for a repository the token cannot see. */
  repo_id: number;
  repo?: { full_name: string } | null;
}

/** What they give of a pull request: the fields read here, the others left. */
interface Pull {
  number: number;
  title: string;
  state: "open" | "closed";
  html_url: string;
  user: { login: string } | null;
  created_at: string;
  closed_at: string | null;
  merged: boolean;
  merged_at: string | null;
  merged_by: { login: string } | null;
  merge_commit_sha: string | null;
  head: Side;
  base: Side;
}

/** A pull request whose branch is not one of the repository: a fork's, or pushed without one. */
const isFork = (pull: Pull) => pull.head.repo_id !== pull.base.repo_id || pull.head.label === "";

const iso = (date: string | null) => (date === null ? null : new Date(date).toISOString());

/** A pull request of Gitea or Forgejo as the tool shows a merge request. */
export function requestOf(pull: Pull): MergeRequest {
  // From a fork, `<owner>:<branch>`, as GitHub names it: a colon is in no branch name.
  const owner = pull.head.repo?.full_name.split("/")[0] ?? "?";
  const branch = pull.head.label || pull.head.ref;
  return {
    number: pull.number,
    title: pull.title,
    source: isFork(pull) ? `${owner}:${branch}` : branch,
    target: pull.base.label || pull.base.ref,
    state: pull.merged ? "merged" : pull.state,
    // Usernames, not e-mails: the host hides them to most tokens.
    author: { name: pull.user?.login ?? "", email: "" },
    createdAt: iso(pull.created_at)!,
    mergedAt: pull.merged ? (iso(pull.merged_at) ?? iso(pull.closed_at)) : null,
    closedAt: !pull.merged && pull.state === "closed" ? iso(pull.closed_at) : null,
    merge: pull.merged
      ? {
          by: { name: pull.merged_by?.login ?? "", email: "" },
          commit: pull.merge_commit_sha ?? pull.head.sha,
          // The host's own button may squash or rebase: how, only the host knows.
          method: "host",
        }
      : null,
    url: pull.html_url,
  };
}

/** What they say with a refusal: a `message`, and `errors` for some. */
export function messageOf(answer: HostAnswer) {
  try {
    const body = JSON.parse(answer.text ?? "") as { message?: unknown; errors?: unknown };
    const errors = Array.isArray(body.errors) ? body.errors : [];
    return (
      [body.message, ...errors]
        .filter((text): text is string => typeof text === "string" && text !== "")
        .join(": ") || `HTTP ${answer.status}`
    );
  } catch {
    return `HTTP ${answer.status}`;
  }
}

/**
 * The pull requests of a repository of Gitea or Forgejo (ADR 0029), asked with the token of its
 * remote: the host stays their reference, the tool keeps none of them. Forgejo is a fork of Gitea
 * and answers the same routes; what differs is told where it does.
 */
export class GiteaRequests extends HostApi implements HostRequests {
  constructor(
    client: Pick<HostClient, "send">,
    readonly name: "Gitea" | "Forgejo",
    private readonly repository: GiteaRepository,
    token: string | undefined,
  ) {
    super(client, repository.api, {
      accept: "application/json",
      ...(token === undefined ? {} : { authorization: `token ${token}` }),
    });
  }

  protected saidIn(answer: HostAnswer) {
    return messageOf(answer);
  }

  /** The latest pull requests of a state, page by page. */
  private async pulls(state: "all" | "open") {
    const pulls: Pull[] = [];
    for (let page = 1; page <= LISTED_PAGES; page++) {
      const answer = await this.call("GET", `pulls?state=${state}&page=${page}&limit=${PAGE}`);
      if (answer.status === 404) {
        // A repository the token cannot see is not found to it.
        throw new ExecutorError(
          FAILED_DEPENDENCY,
          "host_forbidden",
          `${this.name} shows no repository ${this.repository.fullName} to this token`,
        );
      }
      if (answer.status !== 200) throw this.refusal(answer);
      const read = this.json<(Pull | null)[]>(answer);
      // Forgejo gives null for a pull request it fails to load.
      pulls.push(...read.filter((pull) => pull !== null));
      if (read.length < PAGE) break;
    }
    return pulls.toSorted((one, other) => other.number - one.number);
  }

  /** The 100 latest pull requests, the open ones first. */
  async list() {
    const requests = (await this.pulls("all")).map(requestOf);
    return [
      ...requests.filter((request) => request.state === "open"),
      ...requests.filter((request) => request.state !== "open"),
    ];
  }

  async get(number: number): Promise<HostRequest> {
    const pull = await this.pull(number);
    return {
      view: requestOf(pull),
      source: pull.head.label || pull.head.ref,
      target: pull.base.label || pull.base.ref,
      fork: isFork(pull),
    };
  }

  private async pull(number: number) {
    const answer = await this.call("GET", `pulls/${number}`);
    if (answer.status === 404) {
      throw new ExecutorError(404, "not_found", `No pull request #${number} on ${this.name}`);
    }
    if (answer.status !== 200) throw this.refusal(answer);
    return this.json<Pull>(answer);
  }

  /** Opens a pull request, by the token's account: the host names its author. */
  async create(input: { title: string; source: string; target: string }) {
    const answer = await this.call("POST", "pulls", {
      title: input.title,
      head: input.source,
      base: input.target,
    });
    if (answer.status === 201) return requestOf(this.json<Pull>(answer));
    if (answer.status === 409) {
      // The host's words give ids of its database, not the number: read among the open ones.
      const open = (await this.pulls("open"))
        .map(requestOf)
        .find((request) => request.source === input.source && request.target === input.target);
      throw new ExecutorError(
        409,
        "merge_request_exists",
        `#${open?.number ?? "?"} already merges ${input.source} into ${input.target}`,
      );
    }
    if (answer.status === 404) {
      // Either branch: only Forgejo's words say which, so the target is asked for.
      if (!(await this.hasBranch(input.target))) {
        throw new ExecutorError(
          409,
          "target_absent",
          `${this.name} has no branch ${input.target}: make it before a pull request goes into it`,
        );
      }
      throw new ExecutorError(404, "not_found", `${this.name} has no branch ${input.source}`);
    }
    throw this.refusal(answer);
  }

  private async hasBranch(branch: string) {
    const path = branch.split("/").map(encodeURIComponent).join("/");
    return (await this.call("GET", `branches/${path}`)).status !== 404;
  }

  async close(number: number) {
    const answer = await this.call("PATCH", `pulls/${number}`, { state: "closed" });
    if (answer.status === 404) {
      throw new ExecutorError(404, "not_found", `No pull request #${number} on ${this.name}`);
    }
    // Both answer 201 to this change; 200 is what they say it should be.
    if (answer.status !== 201 && answer.status !== 200) throw this.refusal(answer);
    return requestOf(this.json<Pull>(answer));
  }

  /**
   * Moves the target to the head of the source by the host's own fast-forward: after a push, they
   * see a pull request merged only where the repository detects manual merges, which is off by
   * default, and it would stay open.
   */
  fastForward(number: number, head: string) {
    return this.mergeBy("fast-forward-only", number, head);
  }

  /** Merges by a merge commit of the host, its protections and its checks applied. */
  merge(number: number, head: string) {
    return this.mergeBy("merge", number, head);
  }

  /** On the head the page read, the source branch kept; its refusal is said as it gives it. */
  private async mergeBy(how: "fast-forward-only" | "merge", number: number, head: string) {
    const answer = await this.call("POST", `pulls/${number}/merge`, {
      // As Forgejo names it; Gitea takes `do` too.
      Do: how,
      head_commit_id: head,
      delete_branch_after_merge: false,
    });
    if (answer.status === 404) {
      throw new ExecutorError(404, "not_found", `No pull request #${number} on ${this.name}`);
    }
    if (answer.status === 409 && /out of date/i.test(messageOf(answer))) {
      throw new ExecutorError(409, "branch_moved", "The branch of the pull request moved");
    }
    if (answer.status !== 200) throw this.refusal(answer);
    // The answer is empty: the commit is the pull request's.
    return (await this.pull(number)).merge_commit_sha ?? head;
  }
}
