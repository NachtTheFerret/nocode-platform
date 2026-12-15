import { describe, expect, it } from "vitest";

import { giteaRepository, messageOf, requestOf } from "#src/projects/gitea-requests";

describe("a repository of Gitea or Forgejo (ADR 0029)", () => {
  it("is asked under /api/v1 of its server, its port kept and its credentials left out", () => {
    expect(giteaRepository("https://codeberg.org/equipe/boutique.git")).toEqual({
      api: new URL("https://codeberg.org/api/v1/repos/equipe/boutique/"),
      fullName: "equipe/boutique",
    });
    const own = giteaRepository("https://me:secret@git.example.com:3000/equipe/boutique/");
    expect(own.api.href).toBe("https://git.example.com:3000/api/v1/repos/equipe/boutique/");
  });

  it("refuses an address that names no repository", () => {
    for (const path of ["/equipe", "/equipe/web/boutique.git"]) {
      expect(() => giteaRepository(`https://git.example.com${path}`)).toThrow(
        expect.objectContaining({ statusCode: 409, problem: "invalid" }),
      );
    }
  });
});

describe("the source of a pull request of Gitea or Forgejo", () => {
  const side = { sha: "a".repeat(40), repo_id: 7, repo: { full_name: "equipe/boutique" } };
  const pull = (head: Partial<Parameters<typeof requestOf>[0]["head"]>) =>
    requestOf({
      number: 3,
      title: "Le panier",
      state: "open",
      html_url: "https://git.example.com/equipe/boutique/pulls/3",
      user: null,
      created_at: "2026-12-15T07:00:00Z",
      closed_at: null,
      merged: false,
      merged_at: null,
      merged_by: null,
      merge_commit_sha: null,
      head: { ...side, label: "panier", ref: "panier", ...head },
      base: { ...side, label: "main", ref: "main" },
    }).source;

  it("is its branch, even gone, and never one of the repository for a fork's or one without a branch", () => {
    expect(pull({})).toBe("panier");
    expect(pull({ ref: "refs/pull/3/head" })).toBe("panier");
    expect(pull({ repo_id: 9, repo: { full_name: "ada/boutique" } })).toBe("ada:panier");
    // A repository the token cannot see.
    expect(pull({ repo_id: -1, repo: null })).toBe("?:panier");
    // Pushed to `refs/for/main`, with no branch.
    expect(pull({ label: "", ref: "refs/pull/3/head" })).toBe("equipe:refs/pull/3/head");
  });
});

describe("what Gitea and Forgejo say when they refuse", () => {
  const answer = (status: number, text: string | null) => ({
    status,
    headers: new Headers(),
    text,
  });

  it("is their message, with the errors some carry, or their status without words", () => {
    expect(messageOf(answer(405, '{"message":"Please try again later","url":"x"}'))).toBe(
      "Please try again later",
    );
    expect(
      messageOf(
        answer(404, '{"message":"Not found","url":"x","errors":["could not find \'dev\'"]}'),
      ),
    ).toBe("Not found: could not find 'dev'");
    expect(messageOf(answer(405, '{"message":"","url":"x"}'))).toBe("HTTP 405");
    expect(messageOf(answer(409, ""))).toBe("HTTP 409");
  });
});
