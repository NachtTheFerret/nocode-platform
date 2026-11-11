import type { AdminMeta, AdminWorkflows } from "@repo/schemas";
import { describe, expect, it } from "vitest";

import { stateOf } from "#src/projects/environment-state";

const meta: AdminMeta = {
  api: "admin",
  version: 1,
  revision: 1,
  features: ["meta", "workflows.counts", "runs.detail", "engine"],
  limits: { runs: 100, steps: 2000 },
  now: null,
};

type Workflow = AdminWorkflows["workflows"][number];
const workflow = (slug: string, extra: Partial<Workflow> = {}): Workflow => ({
  slug,
  name: slug,
  enabled: true,
  currentVersion: 1,
  versions: [],
  runs: {},
  ...extra,
});
const lately = (runs: number, failed: number) => ({ hours: 24, since: null, runs, failed });

describe("the state of an environment that answers", () => {
  it("sums the runs by status and what happened lately over its workflows", () => {
    const state = stateOf({
      meta,
      active: true,
      workflows: [
        workflow("a", { runs: { running: 2, waiting: 1 }, counts: "active", recent: lately(5, 1) }),
        workflow("b", { runs: { running: 1 }, counts: "active", recent: lately(3, 2) }),
      ],
    });

    expect(state).toEqual({
      state: "up",
      runs: { running: 3, waiting: 1 },
      counts: "active",
      recent: { hours: 24, runs: 8, failed: 3 },
      workflows: 2,
      revision: 1,
    });
  });

  it("says nothing of lately when one workflow does not tell it", () => {
    const state = stateOf({
      meta,
      active: true,
      workflows: [
        workflow("a", { counts: "active", recent: lately(5, 1) }),
        workflow("b", { counts: "active" }),
      ],
    });

    expect(state).toMatchObject({ recent: null });
  });

  it("says all the runs are counted when the project counted them all, whatever was asked", () => {
    const answered = [workflow("a", { runs: { completed: 4 }, counts: "all" })];

    expect(stateOf({ meta, active: true, workflows: answered })).toMatchObject({ counts: "all" });
    expect(stateOf({ meta, active: false, workflows: answered })).toMatchObject({ counts: "all" });
  });

  it("is up with no workflow at all", () => {
    expect(stateOf({ meta: { ...meta, revision: 0 }, active: false, workflows: [] })).toEqual({
      state: "up",
      runs: {},
      counts: "all",
      recent: { hours: 24, runs: 0, failed: 0 },
      workflows: 0,
      revision: 0,
    });
  });
});
