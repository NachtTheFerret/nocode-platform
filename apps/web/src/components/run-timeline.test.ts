import { describe, expect, it } from "vitest";

import { axisOf, stepFacets, stepRows } from "#src/components/run-timeline";
import { run } from "#src/test-fixtures";

describe("the steps of the timeline", () => {
  const NOW = Date.parse("2026-11-10T12:00:00.000Z");
  // reserve (40 ms, completed), label (1.1 s, failed), undo:reserve (40 ms, an undo), and a step
  // that has not started.
  const steps = [
    ...run.steps,
    { ...run.steps[0]!, key: "ship", status: "pending", startedAt: null, finishedAt: null },
  ];
  const none = new Set<string>();
  const all = { text: "", roles: none, statuses: none };
  const start = { by: "start", desc: false } as const;
  const keys = (rows: { key: string }[]) => rows.map((step) => step.key);

  it("counts each role and each status in the order of the steps, one chosen that is gone at 0", () => {
    const facets = stepFacets(steps, { roles: new Set(["sleep"]), statuses: none });

    expect([...facets.role]).toEqual([
      ["step", 3],
      ["undo", 1],
      ["sleep", 0],
    ]);
    expect([...facets.status]).toEqual([
      ["completed", 2],
      ["failed", 1],
      ["pending", 1],
    ]);
  });

  it("keeps the steps whose key holds the words, whatever their case, of a role and of a status", () => {
    expect(keys(stepRows(steps, { ...all, text: " RESERVE " }, start, NOW))).toEqual([
      "reserve",
      "undo:reserve",
    ]);
    expect(keys(stepRows(steps, { ...all, roles: new Set(["undo"]) }, start, NOW))).toEqual([
      "undo:reserve",
    ]);
    expect(
      keys(stepRows(steps, { ...all, statuses: new Set(["failed", "pending"]) }, start, NOW)),
    ).toEqual(["label", "ship"]);
  });

  it("sorts by start, by key or by duration, either way, a step not started the shortest", () => {
    expect(keys(stepRows(steps, all, start, NOW))).toEqual(keys(steps));
    expect(keys(stepRows(steps, all, { by: "start", desc: true }, NOW))).toEqual(
      keys(steps).toReversed(),
    );
    expect(keys(stepRows(steps, all, { by: "key", desc: false }, NOW))).toEqual([
      "label",
      "reserve",
      "ship",
      "undo:reserve",
    ]);
    expect(keys(stepRows(steps, all, { by: "duration", desc: true }, NOW))).toEqual([
      "label",
      "reserve",
      "undo:reserve",
      "ship",
    ]);
  });
});

describe("the time axis of a run", () => {
  const at = Date.parse("2026-11-10T12:00:00.000Z");
  const first = run.steps[0]!;
  // 40 ms of work, then a wait of a week, then 40 ms more.
  const waited = {
    ...run,
    finishedAt: "2026-11-17T10:00:00.140Z",
    steps: [
      first,
      {
        ...first,
        key: "delivered",
        kind: "wait",
        startedAt: "2026-11-10T10:00:00.050Z",
        finishedAt: "2026-11-17T10:00:00.050Z",
      },
      {
        ...first,
        key: "close",
        startedAt: "2026-11-17T10:00:00.100Z",
        finishedAt: "2026-11-17T10:00:00.140Z",
      },
    ],
  };
  const width = (axis: ReturnType<typeof axisOf>) =>
    axis.x(Date.parse("2026-11-10T10:00:00.040Z")) - axis.x(Date.parse("2026-11-10T10:00:00.000Z"));

  it("folds a long wait to a sliver, so that steps of milliseconds stay visible", () => {
    const axis = axisOf(waited, at, true);

    expect(axis.gaps).toHaveLength(1);
    expect(width(axis)).toBeGreaterThan(10);
    expect(axis.x(Date.parse(waited.finishedAt))).toBe(100);
  });

  it("keeps a long step at its length: only the time between steps is folded", () => {
    // A step of 30 s, 3 s of nothing, a step of 100 ms.
    const long = {
      ...run,
      createdAt: "2026-11-10T10:00:00.000Z",
      finishedAt: "2026-11-10T10:00:33.100Z",
      steps: [
        { ...first, startedAt: "2026-11-10T10:00:00.000Z", finishedAt: "2026-11-10T10:00:30.000Z" },
        {
          ...first,
          key: "b",
          startedAt: "2026-11-10T10:00:33.000Z",
          finishedAt: "2026-11-10T10:00:33.100Z",
        },
      ],
    };
    const axis = axisOf(long, at, true);
    const step =
      axis.x(Date.parse("2026-11-10T10:00:30.000Z")) -
      axis.x(Date.parse("2026-11-10T10:00:00.000Z"));
    const gap =
      axis.x(Date.parse("2026-11-10T10:00:33.000Z")) -
      axis.x(Date.parse("2026-11-10T10:00:30.000Z"));

    expect(axis.gaps).toEqual([]);
    expect(step).toBeGreaterThan(gap * 5);
  });

  it("is linear when asked: the steps are lost in the week", () => {
    const axis = axisOf(waited, at, false);

    expect(axis.gaps).toEqual([]);
    expect(width(axis)).toBeLessThan(0.01);
  });
});
