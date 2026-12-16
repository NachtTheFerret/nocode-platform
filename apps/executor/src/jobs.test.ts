import { describe, expect, it } from "vitest";

import { holdDeploy, type Job, JobBoard, JOBS_KEPT, newJob } from "#src/jobs";

const PROJECT = "0198f0b2-0000-7000-8000-000000000001";

describe("the jobs a project keeps", () => {
  const board = () => {
    const jobs = new JobBoard();
    const add = (branch: string, kind: Job["kind"], status: Job["status"]) =>
      jobs.add(PROJECT, { ...newJob(branch, kind), status });
    const fill = () => {
      for (let at = 0; at < JOBS_KEPT; at += 1) add("dev", "checks", "passed");
    };
    return { jobs, add, fill };
  };

  it("keeps the latest ones", () => {
    const { jobs, add, fill } = board();
    add("dev", "migrations", "passed");
    add("dev", "checks", "failed");
    fill();

    expect(jobs.list(PROJECT)).toHaveLength(JOBS_KEPT);
    expect(jobs.list(PROJECT, "dev", "migrations")).toEqual([]);
  });

  // Dev is held while its migration is not written, however many jobs came since (test of
  // 2026-12-15, M4).
  it("keeps the last migration of a branch that was not written, until a later one is", () => {
    const { jobs, add, fill } = board();
    add("dev", "migrations", "failed");
    const last = add("dev", "migrations", "failed");
    const other = add("essai", "migrations", "failed");
    fill();

    expect(jobs.list(PROJECT, "dev", "migrations")).toEqual([last]);
    expect(jobs.list(PROJECT, "essai", "migrations")).toEqual([other]);

    const written = add("dev", "migrations", "passed");
    expect(jobs.list(PROJECT, "dev", "migrations")).toEqual([written]);
  });

  // The jobs of the other branches would take it away, and the dashboard would no longer say why
  // Dev waits (test of 2026-12-16, N5).
  it("keeps the deploy of Dev that is held, until the next one", () => {
    const { jobs, add, fill } = board();
    add("dev", "dev", "failed");
    fill();
    expect(jobs.list(PROJECT, undefined, "dev")).toEqual([]);

    const held = jobs.add(PROJECT, holdDeploy(newJob("dev", "dev"), "a".repeat(40)));
    fill();
    expect(jobs.list(PROJECT, undefined, "dev")).toEqual([held]);

    // Dev follows another branch now.
    const next = add("essai", "dev", "passed");
    expect(jobs.list(PROJECT, undefined, "dev")).toEqual([next]);
    fill();
    expect(jobs.list(PROJECT, undefined, "dev")).toEqual([]);
  });
});
