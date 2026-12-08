import { describe, expect, it } from "vitest";

import type { Application, Environment, EnvironmentPlan } from "#src/api/generated/api.schemas";

import { choiceOf, DATABASE, type FluxGraph, fluxGraph, relatedTo } from "./graph";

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

const api: Application = {
  id: id(1),
  slug: "api",
  name: "API",
  type: "api",
  group: null,
  missingSince: null,
  upcoming: false,
};
const shipping: Application = {
  id: id(2),
  slug: "shipping",
  name: "Expéditions",
  type: "api",
  group: null,
  missingSince: null,
  upcoming: false,
};
const site: Application = {
  id: id(3),
  slug: "site",
  name: "Vitrine",
  type: "web",
  group: null,
  missingSince: null,
  upcoming: false,
};

/** The applications given, deployed in Local: an order paid in the API wakes ship-order. */
function graphOf(applications: Application[]): FluxGraph {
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
  const workflows: Record<string, Workflow[]> = {
    api: [
      workflow("pay-order", { type: "http", method: "POST", path: "/orders/{id}/pay" }, [
        "order.paid",
      ]),
      workflow("nightly", { type: "cron" }),
    ],
    shipping: [workflow("ship-order", { type: "event", event: "order.paid" }, [], ["delivered"])],
  };
  const plan: EnvironmentPlan = {
    applications: applications
      .filter((application) => application.type === "api")
      .map((application, index) => ({
        applicationId: application.id,
        source: "live",
        readAt: "2026-11-12T09:00:00.000Z",
        plan: {
          id: application.slug,
          port: 3000 + index,
          serves: { root: true, modules: [] },
          events: [],
          workflows: workflows[application.slug] ?? [],
        },
      })),
  };
  return fluxGraph({ applications, environment, plan, workflows: undefined, health: undefined });
}

const graph = graphOf([api, shipping, site]);
const box = (key: string) => graph.boxes.find((candidate) => candidate.key === key)!;
const sets = (rows: string[], boxes: string[], events: string[]) => ({
  rows: new Set(rows),
  boxes: new Set(boxes),
  events: new Set(events),
});

describe("what is chosen in the Flux", () => {
  it("finds what `?sel` names: a workflow, an application, the database, an event", () => {
    expect(choiceOf(graph, "wf:shipping/ship-order")).toEqual({
      kind: "workflow",
      key: "wf:shipping/ship-order",
      row: graph.rows.get("wf:shipping/ship-order"),
    });
    expect(choiceOf(graph, "app:shipping")).toEqual({
      kind: "application",
      key: "app:shipping",
      box: box("app:shipping"),
      application: shipping,
    });
    expect(choiceOf(graph, "app:site")).toMatchObject({ kind: "application", application: site });
    expect(choiceOf(graph, DATABASE)).toEqual({
      kind: "database",
      key: DATABASE,
      box: box(DATABASE),
    });
    expect(choiceOf(graph, "event:order.paid")).toEqual({
      kind: "event",
      key: "event:order.paid",
      event: graph.events.find((event) => event.name === "order.paid"),
    });
  });

  it("finds nothing for no choice, or one no longer in the Flux", () => {
    for (const key of [
      undefined,
      "",
      "wf:api/gone",
      "wf:shipping/pay-order",
      "app:gone",
      "event:gone",
      "nonsense",
    ]) {
      expect(choiceOf(graph, key), String(key)).toBeUndefined();
    }
    // No API deployed: no database drawn.
    expect(choiceOf(graphOf([site]), DATABASE)).toBeUndefined();
  });

  it("lights a workflow, the events at its ends and the workflows at their other ends", () => {
    expect(relatedTo(graph, choiceOf(graph, "wf:api/pay-order"))).toEqual(
      sets(
        ["wf:api/pay-order", "wf:shipping/ship-order"],
        ["app:api", "app:shipping"],
        ["order.paid"],
      ),
    );
    expect(relatedTo(graph, choiceOf(graph, "wf:shipping/ship-order"))).toEqual(
      sets(
        ["wf:shipping/ship-order", "wf:api/pay-order"],
        ["app:shipping", "app:api"],
        ["order.paid", "delivered"],
      ),
    );
  });

  it("lights an application with its workflows and theirs, an event with its ends", () => {
    expect(relatedTo(graph, choiceOf(graph, "app:api"))).toEqual(
      sets(
        ["wf:api/pay-order", "wf:shipping/ship-order", "wf:api/nightly"],
        ["app:api", "app:shipping"],
        ["order.paid"],
      ),
    );
    expect(relatedTo(graph, choiceOf(graph, "app:site"))).toEqual(sets([], ["app:site"], []));
    expect(relatedTo(graph, choiceOf(graph, "event:delivered"))).toEqual(
      sets(["wf:shipping/ship-order"], ["app:shipping"], ["delivered"]),
    );
  });

  it("lights the database with the APIs that use it, not the web apps", () => {
    expect(relatedTo(graph, choiceOf(graph, DATABASE))).toEqual(
      sets([], [DATABASE, "app:api", "app:shipping"], []),
    );
  });

  it("lights nothing, and dims nothing, with no choice", () => {
    expect(relatedTo(graph, undefined)).toBeUndefined();
    expect(relatedTo(graph, choiceOf(graph, "wf:api/gone"))).toBeUndefined();
  });
});
