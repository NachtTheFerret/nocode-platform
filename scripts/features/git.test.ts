import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { describeVersion, git, resolveCommit } from "#scripts/features/git";

/** An empty repository, removed after the test, and how to commit in it. */
function repository() {
  const root = mkdtempSync(join(tmpdir(), "features-git-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "--quiet");
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "commit.gpgSign", "false");
  git(root, "config", "tag.gpgSign", "false");
  git(root, "config", "core.hooksPath", ".git/hooks");
  const commit = (message: string) => {
    git(root, "commit", "--quiet", "--allow-empty", "-m", message);
    return git(root, "rev-parse", "HEAD");
  };
  return { root, commit };
}

describe("resolveCommit", () => {
  it("takes a version as list names it: the tag of the template, before that of the project", () => {
    const { root, commit } = repository();
    const template = commit("template");
    git(root, "tag", "template/v1.1.0");
    commit("project");
    git(root, "tag", "v1.1.0");
    expect(resolveCommit(root, "v1.1.0")).toBe(template);
  });
});

describe("describeVersion", () => {
  it("names a version by its tag, fetched under template/ as an annotated tag is", () => {
    const { root, commit } = repository();
    const version = commit("template");
    // As fetchTemplate stores it: the tag says v2.0.0, its ref template/v2.0.0.
    git(root, "tag", "--annotate", "--message", "v2.0.0", "v2.0.0");
    git(root, "update-ref", "refs/tags/template/v2.0.0", "refs/tags/v2.0.0");
    git(root, "tag", "--delete", "v2.0.0");
    expect(describeVersion(root, version)).toBe("v2.0.0");
    const later = commit("later");
    expect(describeVersion(root, later)).toMatch(/^v2\.0\.0-1-g[0-9a-f]+$/);
  });
});
