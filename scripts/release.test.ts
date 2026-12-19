import { describe, expect, it } from "vitest";

import { nextTag, releaseNotes, withRelease } from "#scripts/release";

describe("nextTag", () => {
  const day = new Date("2026-12-19T15:00:00Z");

  it("names a release by its day, and counts the next ones of the same day", () => {
    expect(nextTag(day, new Set())).toBe("v2026.12.19");
    expect(nextTag(day, new Set(["v2026.12.19"]))).toBe("v2026.12.19.2");
    expect(nextTag(day, new Set(["v2026.12.19", "v2026.12.19.2"]))).toBe("v2026.12.19.3");
    expect(nextTag(day, new Set(["v2026.12.18"]))).toBe("v2026.12.19");
  });
});

describe("releaseNotes", () => {
  it("groups the changes by kind, with their scope and pull request, each once", () => {
    const notes = releaseNotes([
      { message: "fix(web): keep the page when a refetch fails\n\nWhy.", pullRequest: 12 },
      { message: "feat: run an application in Python", pullRequest: 10 },
      { message: "feat(api): name the runs", pullRequest: 11 },
      { message: "fix(web): keep the page when a refetch fails", pullRequest: 12 },
      { message: "docs: add v2026.12.18 to the changelog" },
      { message: "perf(executor): index a branch once" },
    ]);
    expect(notes).toBe(
      [
        "### Features",
        "",
        "- run an application in Python (#10)",
        "- **api**: name the runs (#11)",
        "",
        "### Fixes",
        "",
        "- **web**: keep the page when a refetch fails (#12)",
        "",
        "### Performance",
        "",
        "- **executor**: index a branch once",
        "",
        "### Documentation",
        "",
        "- add v2026.12.18 to the changelog",
      ].join("\n"),
    );
  });

  it("puts breaking changes first, and leaves what concerns no user", () => {
    const notes = releaseNotes([
      { message: "feat(api)!: rename the routes of the runs" },
      { message: "fix(db): drop a column\n\nBREAKING CHANGE: the column goes." },
      { message: "test(web): steady a test" },
      { message: "refactor(web): move a file" },
      { message: "Merge dev into feat/12" },
    ]);
    expect(notes.split("\n\n").slice(0, 2)).toEqual([
      "### Breaking changes",
      "- **api**: rename the routes of the runs\n- **db**: drop a column",
    ]);
    expect(notes).not.toContain("steady");
    expect(notes).not.toContain("move a file");
  });

  it("says when a release changes nothing for the users", () => {
    expect(releaseNotes([{ message: "ci: cache the store" }])).toBe(
      "No change for the users of the tool.",
    );
  });
});

describe("withRelease", () => {
  it("starts the changelog, and puts each new release above the others", () => {
    const first = withRelease("", "v2026.12.19", "2026-12-19", "### Fixes\n\n- a fix");
    expect(first).toBe(
      "# Changelog\n\nEach release of `main`, newest first. Its GitHub Release holds the same notes.\n\n" +
        "## v2026.12.19 (2026-12-19)\n\n#### Fixes\n\n- a fix\n",
    );
    const second = withRelease(first, "v2026.12.20", "2026-12-20", "### Features\n\n- a feature");
    expect(second.indexOf("## v2026.12.20")).toBeLessThan(second.indexOf("## v2026.12.19"));
    expect(second.match(/# Changelog/g)).toHaveLength(1);
    expect(second.endsWith("#### Fixes\n\n- a fix\n")).toBe(true);
  });
});
