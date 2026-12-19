import { describe, expect, it } from "vitest";

import {
  defaultStatus,
  fieldsOfLabels,
  issueOfBranch,
  issuesClosedBy,
  plan,
  STATUS,
} from "#scripts/project-status";

const repository = "neithly-com/nocode-platform";

function pullRequest(
  base: string,
  action: string,
  { merged = false, draft = false, body = "", head = "feat/12-topic" } = {},
) {
  return {
    action,
    pull_request: { number: 99, draft, merged, body, base: { ref: base }, head: { ref: head } },
  };
}

describe("issueOfBranch", () => {
  it("reads the issue of a branch named by the type of its first commit", () => {
    expect(issueOfBranch("feat/12-fastapi-template")).toBe(12);
    expect(issueOfBranch("fix/7")).toBe(7);
    expect(issueOfBranch("docs/12-readme")).toBe(12);
  });

  it("finds none in another branch, or a number that is not the issue", () => {
    expect(issueOfBranch("feat/fastapi")).toBeUndefined();
    expect(issueOfBranch("feat/12fastapi")).toBeUndefined();
    expect(issueOfBranch("promote/staging-b97821de")).toBeUndefined();
    expect(issueOfBranch("wip/12-readme")).toBeUndefined();
    expect(issueOfBranch("claude/feat/12-topic")).toBeUndefined();
  });
});

describe("issuesClosedBy", () => {
  it("reads every closing keyword GitHub knows, in any case", () => {
    const text = "Closes #1, fixes #2 and Resolved: #3.\nclose #4 FIX #5 resolves #6";
    expect([...issuesClosedBy(text, repository)]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("takes this repository named in full, and not another one", () => {
    const text = "Fixes neithly-com/nocode-platform#8, fixes other/repo#9";
    expect([...issuesClosedBy(text, repository)]).toEqual([8]);
  });

  it("leaves a mention that closes nothing", () => {
    expect([...issuesClosedBy("See #4, part of #5, closest #6", repository)]).toEqual([]);
  });
});

describe("plan", () => {
  it("puts the issue of a new branch in progress", () => {
    expect(plan("create", { ref: "fix/3-drop", ref_type: "branch" }, repository)).toEqual({
      kind: "issues",
      issues: [3],
      status: STATUS.inProgress,
    });
    expect(plan("create", { ref: "fix/3-drop", ref_type: "tag" }, repository)).toBeUndefined();
    expect(plan("create", { ref: "dev-2", ref_type: "branch" }, repository)).toBeUndefined();
  });

  it("moves the issues of a pull request to dev: in review, then on dev", () => {
    const body = "Closes #13";
    expect(plan("pull_request", pullRequest("dev", "opened", { body }), repository)).toEqual({
      kind: "issues",
      issues: [13, 12],
      status: STATUS.inReview,
    });
    expect(
      plan("pull_request", pullRequest("dev", "closed", { body, merged: true }), repository),
    ).toEqual({ kind: "issues", issues: [13, 12], status: STATUS.onDev });
  });

  it("leaves a draft, a pull request closed without a merge, and one with no issue", () => {
    const draft = pullRequest("dev", "opened", { draft: true });
    expect(plan("pull_request", draft, repository)).toBeUndefined();
    expect(plan("pull_request", pullRequest("dev", "closed"), repository)).toBeUndefined();
    const none = pullRequest("dev", "opened", { head: "docs/readme" });
    expect(plan("pull_request", none, repository)).toBeUndefined();
  });

  it("puts a draft made ready in review", () => {
    expect(plan("pull_request", pullRequest("dev", "ready_for_review"), repository)).toEqual({
      kind: "issues",
      issues: [12],
      status: STATUS.inReview,
    });
  });

  it("moves what a merged promotion brings: on staging, then released and closed", () => {
    const merged = { merged: true, head: "promote/staging-b97821de" };
    expect(plan("pull_request", pullRequest("staging", "closed", merged), repository)).toEqual({
      kind: "promotion",
      pullRequest: 99,
      status: STATUS.onStaging,
      close: false,
    });
    expect(plan("pull_request", pullRequest("main", "closed", merged), repository)).toEqual({
      kind: "promotion",
      pullRequest: 99,
      status: STATUS.released,
      close: true,
    });
  });

  it("triages a new, reopened, moved or relabelled issue", () => {
    for (const action of ["opened", "reopened", "transferred", "labeled", "unlabeled"]) {
      expect(plan("issues", { action, issue: { number: 5 } }, repository)).toEqual({
        kind: "triage",
        issue: 5,
      });
    }
    expect(plan("issues", { action: "edited", issue: { number: 5 } }, repository)).toBeUndefined();
    expect(plan("issues", { action: "closed", issue: { number: 5 } }, repository)).toBeUndefined();
  });

  it("adds every open issue when the workflow changes on dev, and only there", () => {
    expect(plan("push", { ref: "refs/heads/dev" }, repository)).toEqual({ kind: "all" });
    expect(plan("push", { ref: "refs/heads/main" }, repository)).toBeUndefined();
  });

  it("does nothing for a promotion still open, or a pull request to another branch", () => {
    expect(plan("pull_request", pullRequest("main", "opened"), repository)).toBeUndefined();
    const other = pullRequest("feat/12-topic", "closed", { merged: true });
    expect(plan("pull_request", other, repository)).toBeUndefined();
  });
});

describe("defaultStatus", () => {
  it("makes a bug or a task ready, plans a feature or an epic", () => {
    expect(defaultStatus("Bug")).toBe(STATUS.ready);
    expect(defaultStatus("Task")).toBe(STATUS.ready);
    expect(defaultStatus("Feature")).toBe(STATUS.planned);
    expect(defaultStatus("Epic")).toBe(STATUS.planned);
  });

  it("leaves an issue with no type, or a type it does not know, as an idea", () => {
    expect(defaultStatus(null)).toBe(STATUS.idea);
    expect(defaultStatus(undefined)).toBe(STATUS.idea);
    expect(defaultStatus("Question")).toBe(STATUS.idea);
  });
});

describe("fieldsOfLabels", () => {
  it("reads the area and the priority of the labels, the first area first", () => {
    expect(fieldsOfLabels(["priority:high", "area:web", "area:api"])).toEqual({
      Area: "web",
      Priority: "high",
    });
  });

  it("gives nothing for a field no label names", () => {
    expect(fieldsOfLabels(["documentation"])).toEqual({ Area: undefined, Priority: undefined });
  });
});
