/**
 * Moves the issues of the Roadmap project as their code goes through the branches
 * (`.github/workflows/project-status.yml`): In progress when a branch names the issue, In review
 * when its pull request to `dev` opens, On dev, On staging and Released as it is merged and
 * promoted. A Released issue is closed, and so is a parent whose sub-issues are all closed.
 *
 * GitHub links an issue to a pull request, and closes it, only when the pull request targets the
 * default branch, `main`: a pull request to `dev` links nothing. So the issues are read from the
 * name of the branch and from the closing keywords of the description, as GitHub would.
 */
import { readFileSync } from "node:fs";

export const STATUS = {
  inProgress: "In progress",
  inReview: "In review",
  onDev: "On dev",
  onStaging: "On staging",
  released: "Released",
} as const;
export type Status = (typeof STATUS)[keyof typeof STATUS];

/** The issue a branch is for: `<type>/<issue>-<topic>`, the type of a Conventional Commit. */
export function issueOfBranch(branch: string) {
  const found = /^(?:feat|fix|refactor|perf|test|docs|chore|build|ci|style)\/(\d+)(?:-|$)/.exec(
    branch,
  );
  return found ? Number(found[1]) : undefined;
}

/** The issues of this repository that a text closes, by the keywords GitHub knows. */
export function issuesClosedBy(text: string, repository: string) {
  const issues = new Set<number>();
  const keyword = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+([\w.-]+\/[\w.-]+)?#(\d+)\b/gi;
  for (const [, repo, number] of text.matchAll(keyword)) {
    if (repo === undefined || repo.toLowerCase() === repository.toLowerCase()) {
      issues.add(Number(number));
    }
  }
  return issues;
}

/**
 * What an event asks: the status to set, on which issues, and whether to close them. With no
 * status, the issues are only added to the project, where its own default applies.
 */
export type Plan =
  | { kind: "issues"; issues: number[]; status?: Status }
  // When this workflow changes on dev: every open issue goes into the project, so that the issues
  // made before it are there too.
  | { kind: "all" }
  // A promotion brings every pull request merged in `dev` since the last one: its issues are
  // read from the commits of the promotion.
  | { kind: "promotion"; pullRequest: number; status: Status; close: boolean };

type PullRequestEvent = {
  action: string;
  pull_request: {
    number: number;
    draft: boolean;
    merged: boolean;
    body: string | null;
    base: { ref: string };
    head: { ref: string };
  };
};

export function plan(event: string, payload: unknown, repository: string): Plan | undefined {
  if (event === "create") {
    const { ref, ref_type } = payload as { ref: string; ref_type: string };
    const issue = ref_type === "branch" ? issueOfBranch(ref) : undefined;
    return issue === undefined
      ? undefined
      : { kind: "issues", issues: [issue], status: STATUS.inProgress };
  }
  if (event === "issues") {
    const { action, issue } = payload as { action: string; issue: { number: number } };
    return ["opened", "reopened", "transferred"].includes(action)
      ? { kind: "issues", issues: [issue.number] }
      : undefined;
  }
  if (event === "push") {
    return (payload as { ref: string }).ref === "refs/heads/dev" ? { kind: "all" } : undefined;
  }
  if (event !== "pull_request") return undefined;
  const { action, pull_request: pr } = payload as PullRequestEvent;
  const merged = action === "closed" && pr.merged;
  if (pr.base.ref === "dev") {
    const issues = new Set(issuesClosedBy(pr.body ?? "", repository));
    const ofBranch = issueOfBranch(pr.head.ref);
    if (ofBranch !== undefined) issues.add(ofBranch);
    if (issues.size === 0) return undefined;
    if (merged) return { kind: "issues", issues: [...issues], status: STATUS.onDev };
    const opened = ["opened", "reopened", "ready_for_review"].includes(action);
    // A draft is still in progress; a pull request closed without a merge changes nothing.
    if (opened && !pr.draft)
      return { kind: "issues", issues: [...issues], status: STATUS.inReview };
    return undefined;
  }
  if (!merged) return undefined;
  if (pr.base.ref === "staging") {
    return { kind: "promotion", pullRequest: pr.number, status: STATUS.onStaging, close: false };
  }
  if (pr.base.ref === "main") {
    return { kind: "promotion", pullRequest: pr.number, status: STATUS.released, close: true };
  }
  return undefined;
}

async function graphql<T>(token: string, query: string, variables: Record<string, unknown>) {
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const result = (await response.json()) as { data?: T; errors?: { message: string }[] };
  if (!response.ok || result.errors || !result.data) {
    throw new Error(`GitHub GraphQL: ${JSON.stringify(result.errors ?? response.status)}`);
  }
  return result.data;
}

async function rest<T>(token: string, path: string, init: RequestInit = {}) {
  const response = await fetch(`https://api.github.com/${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "content-type": "application/json",
    },
  });
  if (!response.ok) throw new Error(`GitHub ${path}: ${response.status} ${await response.text()}`);
  return (await response.json()) as T;
}

type Context = {
  repository: string;
  token: string;
  projectToken: string;
  project: { id: string; field: string; options: Map<string, string> };
};

/** The number of the open project of the organization named Roadmap, whatever its case. */
async function findRoadmap(token: string, owner: string) {
  const data = await graphql<{
    organization: { projectsV2: { nodes: { number: number; title: string; closed: boolean }[] } };
  }>(
    token,
    `
      query ($owner: String!) {
        organization(login: $owner) {
          projectsV2(first: 20, query: "Roadmap") {
            nodes {
              number
              title
              closed
            }
          }
        }
      }
    `,
    { owner },
  );
  const found = data.organization.projectsV2.nodes.find(
    (project) => !project.closed && project.title.trim().toLowerCase() === "roadmap",
  );
  if (!found) throw new Error(`No open project named Roadmap in ${owner}`);
  return found.number;
}

async function loadProject(token: string, owner: string, number: number) {
  const data = await graphql<{
    organization: {
      projectV2: {
        id: string;
        field: { id: string; options: { id: string; name: string }[] } | null;
      } | null;
    };
  }>(
    token,
    `
      query ($owner: String!, $number: Int!) {
        organization(login: $owner) {
          projectV2(number: $number) {
            id
            field(name: "Status") {
              ... on ProjectV2SingleSelectField {
                id
                options {
                  id
                  name
                }
              }
            }
          }
        }
      }
    `,
    { owner, number },
  );
  const project = data.organization.projectV2;
  if (!project?.field) throw new Error(`No project ${number} with a Status field in ${owner}`);
  return {
    id: project.id,
    field: project.field.id,
    options: new Map(project.field.options.map((option) => [option.name, option.id])),
  };
}

/** The issues the pull requests of a promotion close, read from its commits. */
async function issuesOfPromotion(context: Context, pullRequest: number) {
  const issues = new Set<number>();
  const commits = await rest<{ sha: string }[]>(
    context.token,
    `repos/${context.repository}/pulls/${pullRequest}/commits?per_page=250`,
  );
  for (const { sha } of commits) {
    const pulls = await rest<PullRequestEvent["pull_request"][]>(
      context.token,
      `repos/${context.repository}/commits/${sha}/pulls`,
    );
    for (const pr of pulls) {
      if (pr.base.ref !== "dev") continue;
      for (const issue of issuesClosedBy(pr.body ?? "", context.repository)) issues.add(issue);
      const ofBranch = issueOfBranch(pr.head.ref);
      if (ofBranch !== undefined) issues.add(ofBranch);
    }
  }
  return [...issues];
}

type Issue = {
  id: string;
  state: string;
  parent: { number: number; subIssuesSummary: { total: number; completed: number } } | null;
};

async function readIssue(context: Context, number: number) {
  const [owner, name] = context.repository.split("/");
  const data = await graphql<{ repository: { issue: Issue | null } }>(
    context.token,
    `
      query ($owner: String!, $name: String!, $number: Int!) {
        repository(owner: $owner, name: $name) {
          issue(number: $number) {
            id
            state
            parent {
              number
              subIssuesSummary {
                total
                completed
              }
            }
          }
        }
      }
    `,
    { owner, name, number },
  );
  return data.repository.issue;
}

async function setStatus(context: Context, issue: Issue, status?: Status) {
  const option = status && context.project.options.get(status);
  if (status && !option) throw new Error(`The Status field has no option "${status}"`);
  // Adding an issue that is already in the project returns its item.
  const added = await graphql<{ addProjectV2ItemById: { item: { id: string } } }>(
    context.projectToken,
    `
      mutation ($project: ID!, $content: ID!) {
        addProjectV2ItemById(input: { projectId: $project, contentId: $content }) {
          item {
            id
          }
        }
      }
    `,
    { project: context.project.id, content: issue.id },
  );
  if (!option) return;
  await graphql(
    context.projectToken,
    `
      mutation ($project: ID!, $item: ID!, $field: ID!, $option: String!) {
        updateProjectV2ItemFieldValue(
          input: {
            projectId: $project
            itemId: $item
            fieldId: $field
            value: { singleSelectOptionId: $option }
          }
        ) {
          projectV2Item {
            id
          }
        }
      }
    `,
    {
      project: context.project.id,
      item: added.addProjectV2ItemById.item.id,
      field: context.project.field,
      option,
    },
  );
}

async function release(context: Context, number: number, seen: Set<number>) {
  if (seen.has(number)) return;
  seen.add(number);
  const issue = await readIssue(context, number);
  if (!issue) return;
  await setStatus(context, issue, STATUS.released);
  if (issue.state === "OPEN") {
    await rest(context.token, `repos/${context.repository}/issues/${number}`, {
      method: "PATCH",
      body: JSON.stringify({ state: "closed", state_reason: "completed" }),
    });
  }
  // Read again after the close: the summary of the parent now counts this issue.
  const parent = issue.parent && (await readIssue(context, number))?.parent;
  if (parent && parent.subIssuesSummary.completed === parent.subIssuesSummary.total) {
    await release(context, parent.number, seen);
  }
}

async function main() {
  const env = process.env;
  const repository = env.GITHUB_REPOSITORY!;
  const payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH!, "utf8"));
  const todo = plan(env.GITHUB_EVENT_NAME!, payload, repository);
  if (!todo) {
    console.log("Nothing to move.");
    return;
  }
  if (!env.PROJECT_TOKEN) {
    console.log("No PROJECT_TOKEN: the Roadmap project is not set up here.");
    return;
  }
  const [owner] = repository.split("/");
  // The variable is only needed if the organization has another project named Roadmap.
  const number = env.PROJECT_NUMBER
    ? Number(env.PROJECT_NUMBER)
    : await findRoadmap(env.PROJECT_TOKEN, owner!);
  const context: Context = {
    repository,
    token: env.GITHUB_TOKEN!,
    projectToken: env.PROJECT_TOKEN!,
    project: await loadProject(env.PROJECT_TOKEN, owner!, number),
  };
  if (todo.kind === "all") {
    for (let page = 1; ; page++) {
      const found = await rest<{ number: number; pull_request?: unknown }[]>(
        context.token,
        `repos/${repository}/issues?state=open&per_page=100&page=${page}`,
      );
      for (const { number, pull_request } of found) {
        if (pull_request) continue;
        const issue = await readIssue(context, number);
        if (issue) await setStatus(context, issue);
        console.log(`#${number}: in the project`);
      }
      if (found.length < 100) return;
    }
  }
  const issues =
    todo.kind === "issues" ? todo.issues : await issuesOfPromotion(context, todo.pullRequest);
  const close = todo.kind === "promotion" && todo.close;
  const seen = new Set<number>();
  for (const number of issues) {
    if (close) {
      await release(context, number, seen);
    } else {
      const issue = await readIssue(context, number);
      if (issue) await setStatus(context, issue, todo.status);
    }
    console.log(`#${number}: ${todo.status ?? "in the project"}`);
  }
}

if (import.meta.main) {
  await main();
}
