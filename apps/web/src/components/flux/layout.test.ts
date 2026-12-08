import { describe, expect, it } from "vitest";

import type { Application, Environment, EnvironmentPlan } from "#src/api/generated/api.schemas";

import { fluxGraph } from "./graph";
import { type FluxLayout, GEOMETRY, layoutFlux, type Rect } from "./layout";

type Plan = NonNullable<EnvironmentPlan["applications"][number]["plan"]>;
type Workflow = Plan["workflows"][number];

const id = (index: number) => `0198f0b2-0000-7000-8000-${String(index).padStart(12, "0")}`;

const workflow = (
  slug: string,
  trigger: Workflow["versions"][number]["trigger"],
  emits: string[] = [],
  waits: string[] = [],
): Workflow => ({
  slug,
  name: slug,
  version: 1,
  inRequest: false,
  versions: [{ version: 1, trigger, emits, waits }],
});

/** The graph of APIs deployed in Local, in the order given, each with its workflows. */
function graphOf(apis: { slug: string; workflows: Workflow[] }[]) {
  const applications: Application[] = apis.map((api, index) => ({
    id: id(index + 1),
    slug: api.slug,
    name: `Application ${api.slug}`,
    type: "api",
    group: null,
    missingSince: null,
    upcoming: false,
  }));
  const environment: Environment = {
    id: id(100),
    slug: "local",
    name: "Local",
    icon: null,
    color: null,
    branch: null,
    protected: false,
    deployedByTool: false,
    readByBrowser: false,
    createdAt: "2026-11-12T09:00:00.000Z",
    deployments: applications.map((application, index) => ({
      applicationId: application.id,
      url: `http://localhost:${3000 + index}`,
      keySetAt: null,
    })),
  };
  const plan: EnvironmentPlan = {
    applications: applications.map((application, index) => ({
      applicationId: application.id,
      source: "live",
      readAt: "2026-11-12T09:00:00.000Z",
      plan: {
        id: application.slug,
        port: 3000 + index,
        serves: { root: true, modules: [] },
        events: [],
        workflows: apis[index]!.workflows,
      },
    })),
  };
  return fluxGraph({ applications, environment, plan, workflows: undefined, health: undefined });
}

/**
 * `count` APIs in a chain: the first called over HTTP, each emitting what the next one listens
 * to, and each with a second workflow that the same API wakes (a bracket), and a scheduled one.
 */
function chain(count: number) {
  return graphOf(
    Array.from({ length: count }, (_, index) => ({
      slug: `app-${index}`,
      workflows: [
        index === 0
          ? workflow(`start-${index}`, { type: "http", method: "POST", path: "/start" }, [
              `step.${index}`,
            ])
          : workflow(`start-${index}`, { type: "event", event: `step.${index - 1}` }, [
              `step.${index}`,
            ]),
        workflow(
          `follow-${index}`,
          { type: "event", event: `step.${index}` },
          [],
          [`done.${index}`],
        ),
        workflow(`nightly-${index}`, { type: "cron" }),
      ],
    })),
  );
}

/**
 * Two APIs that start each other: `ping`, called over HTTP, emits what starts `pong`, which emits
 * what wakes another workflow of `ping`. In the order given.
 */
function pingPong(order: ("ping" | "pong")[]) {
  const apis = {
    ping: {
      slug: "ping",
      workflows: [
        workflow("serve", { type: "http", method: "POST", path: "/ping" }, ["ping.sent"]),
        workflow("answer", { type: "event", event: "pong.sent" }),
      ],
    },
    pong: {
      slug: "pong",
      workflows: [workflow("reply", { type: "event", event: "ping.sent" }, ["pong.sent"])],
    },
  };
  return graphOf(order.map((name) => apis[name]));
}

const inside = (rect: Rect, [x, y]: [number, number]) =>
  x >= rect.x - 0.5 &&
  x <= rect.x + rect.w + 0.5 &&
  y >= rect.y - 0.5 &&
  y <= rect.y + rect.h + 0.5;

const onEdge = (rect: Rect, [x, y]: [number, number]) =>
  inside(rect, [x, y]) &&
  (Math.abs(x - rect.x) < 0.5 ||
    Math.abs(x - (rect.x + rect.w)) < 0.5 ||
    Math.abs(y - rect.y) < 0.5 ||
    Math.abs(y - (rect.y + rect.h)) < 0.5);

/** Whether a segment goes through the inside of a box, not only along or up to its edge. */
const through = (rect: Rect, a: [number, number], b: [number, number]) => {
  const [x1, x2] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
  const [y1, y2] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  return (
    x1 < rect.x + rect.w - 0.5 &&
    x2 > rect.x + 0.5 &&
    y1 < rect.y + rect.h - 0.5 &&
    y2 > rect.y + 0.5
  );
};

function expectClean(layout: FluxLayout) {
  for (const leg of layout.legs) {
    for (let index = 1; index < leg.points.length; index++) {
      const [a, b] = [leg.points[index - 1]!, leg.points[index]!];
      // Orthogonal.
      expect(a[0] === b[0] || a[1] === b[1], leg.key).toBe(true);
      for (const [key, rect] of layout.boxes) {
        expect(through(rect, a, b), `${leg.key} through ${key}`).toBe(false);
      }
    }
    const end = leg.points.at(-1)!;
    const target = leg.toward === "oval" ? layout.ovals.get(leg.event)! : layout.rows.get(leg.row)!;
    expect(onEdge(target, end), `${leg.key} ends on an edge`).toBe(true);
  }
  // No two boxes on top of each other.
  const rects = [...layout.boxes.values()];
  for (const [index, a] of rects.entries()) {
    for (const b of rects.slice(index + 1)) {
      const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
      expect(apart).toBe(true);
    }
  }
}

describe("the layout of the Flux", () => {
  for (const count of [2, 3, 6, 12]) {
    it(`puts ${count} APIs in the columns of their chain, no leg through a box, each ending on an edge`, () => {
      const graph = chain(count);
      const layout = layoutFlux(graph);

      const xs = graph.boxes
        .filter((box) => box.kind === "api")
        .map((box) => layout.boxes.get(box.key)!.x);
      // Each starts from the one before: one column further each.
      expect(xs).toEqual(xs.toSorted((a, b) => a - b));
      expect(new Set(xs).size).toBe(count);
      expectClean(layout);
      // The database under the APIs, as wide as their columns.
      const database = layout.boxes.get("db")!;
      expect(database.y).toBeGreaterThan(
        Math.max(...[...layout.rows.values()].map((row) => row.y)),
      );
      // The same graph is laid out the same way.
      expect(layoutFlux(chain(count))).toEqual(layout);
    });
  }

  for (const order of [
    ["ping", "pong"],
    ["pong", "ping"],
  ] as const) {
    it(`breaks a cycle of two APIs after the one called over HTTP, declared ${order[0] === "ping" ? "first" : "second"}: it is in the first column`, () => {
      const layout = layoutFlux(pingPong([...order]));

      expect(layout.boxes.get("app:ping")!.x).toBe(GEOMETRY.margin);
      expect(layout.boxes.get("app:pong")!.x).toBe(
        GEOMETRY.margin + GEOMETRY.box + GEOMETRY.gutter,
      );
      expectClean(layout);
    });
  }

  it("breaks a cycle that nothing calls over HTTP after the API declared first", () => {
    const graph = graphOf([
      { slug: "first", workflows: [workflow("a", { type: "event", event: "b.done" }, ["a.done"])] },
      {
        slug: "second",
        workflows: [workflow("b", { type: "event", event: "a.done" }, ["b.done"])],
      },
    ]);
    const layout = layoutFlux(graph);

    expect(layout.boxes.get("app:first")!.x).toBe(GEOMETRY.margin);
    expect(layout.boxes.get("app:second")!.x).toBe(
      GEOMETRY.margin + GEOMETRY.box + GEOMETRY.gutter,
    );
  });

  it("draws a wait dashed, and keeps the boxes a viewer moved where they were left", () => {
    const graph = chain(2);
    const moved = layoutFlux(graph, undefined, { [`app:${id(2)}`]: { x: 900, y: 400 } });

    expect(moved.legs.some((leg) => leg.dashed)).toBe(true);
    expect(moved.boxes.get("app:app-1")).toMatchObject({ x: 900, y: 400 });
  });
});
