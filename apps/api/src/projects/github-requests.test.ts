import { describe, expect, it } from "vitest";

import { gitHubRepository, requestOf } from "#src/projects/github-requests";

describe("a repository of GitHub (ADR 0029)", () => {
  it("is asked at api.github.com, or under /api/v3 of a GitHub Enterprise server", () => {
    expect(gitHubRepository("https://github.com/equipe/boutique.git")).toEqual({
      api: new URL("https://api.github.com/repos/equipe/boutique/"),
      fullName: "equipe/boutique",
      web: "https://github.com/equipe/boutique",
    });
    // The credentials an address may hold never reach the page given back.
    expect(gitHubRepository("https://ada:secret@git.example.com:8443/equipe/boutique/")).toEqual({
      api: new URL("https://git.example.com:8443/api/v3/repos/equipe/boutique/"),
      fullName: "equipe/boutique",
      web: "https://git.example.com:8443/equipe/boutique",
    });
  });

  it("refuses an address that names no repository", () => {
    expect(() => gitHubRepository("https://github.com/equipe")).toThrow(
      expect.objectContaining({ statusCode: 409, problem: "invalid" }),
    );
  });
});

describe("a pull request, as the tool shows a merge request", () => {
  const pull = {
    number: 7,
    title: "Les commandes",
    state: "open" as const,
    html_url: "https://github.com/equipe/boutique/pull/7",
    user: { login: "ada" },
    created_at: "2026-12-15T07:00:00Z",
    closed_at: null,
    merged_at: null,
    merge_commit_sha: "a".repeat(40),
    head: {
      ref: "dev",
      label: "equipe:dev",
      sha: "b".repeat(40),
      repo: { full_name: "equipe/boutique" },
    },
    base: { ref: "main", sha: "c".repeat(40), repo: { full_name: "equipe/boutique" } },
  };

  it("is open, merged by the host, or closed, with its page and its author's login", () => {
    // GitHub fills merge_commit_sha before a merge (a test merge): no merge for an open one.
    expect(requestOf(pull)).toEqual({
      number: 7,
      title: "Les commandes",
      source: "dev",
      target: "main",
      state: "open",
      author: { name: "ada", email: "" },
      createdAt: "2026-12-15T07:00:00.000Z",
      mergedAt: null,
      closedAt: null,
      merge: null,
      url: "https://github.com/equipe/boutique/pull/7",
    });
    const merged = {
      ...pull,
      state: "closed" as const,
      closed_at: "2026-12-15T09:00:00Z",
      merged_at: "2026-12-15T09:00:00Z",
      merged_by: { login: "grace" },
    };
    expect(requestOf(merged)).toMatchObject({
      state: "merged",
      mergedAt: "2026-12-15T09:00:00.000Z",
      closedAt: null,
      merge: { by: { name: "grace", email: "" }, commit: "a".repeat(40), method: "host" },
    });
    expect(
      requestOf({ ...pull, state: "closed", closed_at: "2026-12-15T08:00:00Z" }),
    ).toMatchObject({
      state: "closed",
      closedAt: "2026-12-15T08:00:00.000Z",
      merge: null,
    });
  });

  it("names the branch of a fork as GitHub does, and a deleted account with no login", () => {
    const fork = {
      ...pull,
      user: null,
      head: {
        ...pull.head,
        label: "ada:panier",
        ref: "panier",
        repo: { full_name: "ada/boutique" },
      },
    };
    expect(requestOf(fork)).toMatchObject({
      source: "ada:panier",
      author: { name: "", email: "" },
    });
    // Its repository deleted since: a fork still.
    expect(requestOf({ ...fork, head: { ...fork.head, repo: null } }).source).toBe("ada:panier");
  });
});
