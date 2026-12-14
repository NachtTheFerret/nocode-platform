import type { AdminWorkflows } from "@repo/schemas";
import { describe, expect, it } from "vitest";

import { type ApplicationReading, healthOf, type RunsReading } from "./health";

const A = "0198f0b2-0000-7000-8000-00000000000a";
const B = "0198f0b2-0000-7000-8000-00000000000b";
const AT = new Date("2026-11-11T10:00:00.000Z");

const meta = {
  api: "admin" as const,
  version: 1 as const,
  revision: 2,
  features: ["meta", "workflows.counts", "engine", "app", "workflows.lastFailedAt"],
  limits: { runs: 100, steps: 2000 },
  now: null,
};

function workflow(
  slug: string,
  runs: AdminWorkflows["workflows"][number]["runs"],
  failed = 0,
  lastFailedAt: string | null = null,
): AdminWorkflows["workflows"][number] {
  return {
    slug,
    name: slug,
    enabled: true,
    currentVersion: 1,
    versions: [],
    runs,
    counts: "active",
    recent: { hours: 24, since: null, runs: 1, failed },
    lastRunAt: null,
    lastFailedAt,
  };
}

const app = (
  applicationId: string,
  durable: string[],
  inRequest: string[] = [],
): ApplicationReading => ({
  applicationId,
  state: "up",
  self: null,
  revision: 2,
  http: null,
  claims: { durable, inRequest },
});

const read = (
  workflows: AdminWorkflows["workflows"],
  overdue?: { slug: string; runs: number }[],
): RunsReading => ({
  state: "up",
  applicationId: A,
  meta,
  active: true,
  workflows,
  engine: {
    now: null,
    outbox: { pending: 0, oldest: null },
    overdue: {
      seconds: 5,
      runs: (overdue ?? []).reduce((sum, item) => sum + item.runs, 0),
      oldest: null,
      ...(overdue ? { workflows: overdue.map((item) => ({ ...item, oldest: null })) } : {}),
    },
    leases: { running: 0, expired: 0 },
    workers: [],
    openWaits: 0,
  },
});

describe("the health of an environment, from its applications", () => {
  it("splits the runs exactly: each workflow once, to the first application that claims it", () => {
    const health = healthOf(
      AT,
      [app(A, ["fulfill", "both"]), app(B, ["ship", "both"])],
      read(
        [
          workflow("fulfill", { running: 2, completed: 9 }, 1, "2026-11-10T08:30:00.000Z"),
          workflow("ship", { waiting: 1 }, 0),
          // Later in its text, earlier in time: 08:00 UTC.
          workflow("both", { pending: 3 }, 2, "2026-11-10T09:00:00+01:00"),
          workflow("gone", { sleeping: 4 }, 1),
        ],
        [
          { slug: "ship", runs: 1 },
          { slug: "both", runs: 2 },
        ],
      ),
    );

    expect(health.applications.map((item) => item.figures)).toEqual([
      // fulfill + both: 2 + 3 active, the later of two failures (by its instant, not its text).
      {
        active: 5,
        recent: { hours: 24, runs: 2, failed: 3 },
        lastFailedAt: "2026-11-10T08:30:00.000Z",
        overdue: 2,
      },
      { active: 1, recent: { hours: 24, runs: 1, failed: 0 }, lastFailedAt: null, overdue: 1 },
    ]);
    expect(health.notices).toEqual([{ kind: "claimedTwice", slug: "both", applications: [A, B] }]);
    expect(health.environment).toMatchObject({
      state: "up",
      runs: { running: 2, completed: 9, waiting: 1, pending: 3, sleeping: 4 },
      recent: { runs: 4, failed: 4 },
      overdue: { runs: 3 },
      unattributed: { workflows: ["gone"], recent: { runs: 1, failed: 1 } },
    });
  });

  it("tells no figures for an application with no description, or one that reads another database", () => {
    const health = healthOf(
      AT,
      [{ ...app(A, []), claims: null }, app(B, ["elsewhere"])],
      read([workflow("fulfill", { running: 1 })]),
    );

    expect(health.applications.map((item) => item.figures)).toEqual([null, null]);
    expect(health.notices).toEqual([{ kind: "notInDatabase", applicationId: B }]);
  });

  it("gives the commit an API runs, where it says it (revision 11), and nothing for one that does not", () => {
    const health = healthOf(AT, [{ ...app(A, []), commit: "4e1f0c2a9b8d" }, app(B, [])], read([]));

    expect(health.applications.map((item) => item.commit)).toEqual(["4e1f0c2a9b8d", undefined]);
    expect(Object.keys(health.applications[1] ?? {})).not.toContain("commit");
  });

  it("counts a workflow run in a request for its application, though the database has no row of it", () => {
    const health = healthOf(AT, [app(A, [], ["create"])], read([], []));

    expect(health.notices).toEqual([]);
    expect(health.applications[0]?.figures).toMatchObject({ active: 0, overdue: 0 });
  });

  it("says no overdue figure before revision 2, and the state of an environment it could not read", () => {
    const before = healthOf(AT, [app(A, ["fulfill"])], read([workflow("fulfill", {})]));
    const unread = healthOf(AT, [app(A, ["fulfill"])], { state: "unread", message: "down" });

    expect(before.applications[0]?.figures?.overdue).toBeNull();
    expect(unread.environment).toEqual({ state: "unread", message: "down" });
    expect(unread.applications[0]?.figures).toBeNull();
  });
});
