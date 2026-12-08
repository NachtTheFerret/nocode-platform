import { describe, expect, it } from "vitest";

import type { Application, Environment, EnvironmentPlan } from "#src/api/generated/api.schemas";

import { type Chain, type ChainNode, fluxChains, matchOf, startText } from "./chains";
import { type FluxGraph, fluxGraph } from "./graph";

type Plan = NonNullable<EnvironmentPlan["applications"][number]["plan"]>;
type Workflow = Plan["workflows"][number];
type Trigger = Workflow["versions"][number]["trigger"];

const id = (index: number) => `0198f0b2-0000-7000-8000-${String(index).padStart(12, "0")}`;

const application = (index: number, slug: string, name: string, type = "api"): Application => ({
  id: id(index),
  slug,
  name,
  type: type as Application["type"],
  group: null,
  missingSince: null,
  upcoming: false,
});
const api = application(1, "api", "API principale");
const shipping = application(2, "shipping", "Expéditions");
const site = application(3, "site", "Vitrine", "web");

const workflow = (
  slug: string,
  trigger: Trigger,
  {
    emits = [],
    waits = [],
    name = slug,
  }: { emits?: string[]; waits?: string[]; name?: string } = {},
): Workflow => ({
  slug,
  name,
  version: 1,
  inRequest: false,
  versions: [{ version: 1, trigger, emits, waits }],
});
const http = (method: string, path: string): Trigger => ({ type: "http", method, path });
const on = (event: string): Trigger => ({ type: "event", event });

/** A graph of the applications given, deployed in Local, each with the workflows it describes. */
function graphOf(applications: Application[], described: Record<string, Workflow[]>): FluxGraph {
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
    deployments: applications.map((item, index) => ({
      applicationId: item.id,
      url: `http://localhost:${3000 + index}`,
      keySetAt: null,
    })),
  };
  const plan: EnvironmentPlan = {
    applications: applications
      .filter((item) => item.type === "api")
      .map((item, index) => ({
        applicationId: item.id,
        source: "live",
        readAt: "2026-11-12T09:00:00.000Z",
        plan: {
          id: item.slug,
          port: 3000 + index,
          serves: { root: true, modules: [] },
          events: [],
          workflows: described[item.slug] ?? [],
        },
      })),
  };
  return fluxGraph({ applications, environment, plan, workflows: undefined, health: undefined });
}

/** The shop of the mockup: five chains in the API, none in Expéditions, whose workflows are in one. */
const shop = graphOf([api, shipping, site], {
  api: [
    workflow("create-order", http("POST", "/orders"), { emits: ["order.created"] }),
    workflow("fulfill-order", on("order.created")),
    workflow("pay-order", http("POST", "/orders/{id}/pay"), {
      emits: ["order.paid", "order.cancelled"],
    }),
    workflow("cancel-order", http("POST", "/orders/{id}/cancel"), { emits: ["order.cancelled"] }),
    workflow("refund-order", on("order.cancelled")),
    workflow("invoice-order", on("order.delivered")),
    workflow("nightly-report", { type: "cron" }),
  ],
  shipping: [
    workflow("ship-order", on("order.paid"), {
      name: "Expédier une commande",
      emits: ["shipping.failed", "shipment.requested"],
      waits: ["order.delivered"],
    }),
    workflow("label-order", on("shipment.requested"), { emits: ["order.labelled"] }),
  ],
});

/** A chain as its lines read: each workflow, the event after it, and what that event starts. */
function shape(node: ChainNode): unknown {
  return {
    [node.row.slug + (node.repeat ? ` (${node.repeat})` : "")]: node.links.map((link) => ({
      [`${link.kind} ${link.event.name}`]: link.next.map(shape),
    })),
  };
}
const chainOf = (chains: Chain[], start: string) =>
  chains.find((chain) => startText(chain.start) === start)!;

describe("the chains of the Flux", () => {
  const { groups, chains, counts } = fluxChains(shop);

  it("begins a chain at each trigger and at each event that comes from outside", () => {
    expect(chains.map((chain) => startText(chain.start))).toEqual([
      "POST /orders",
      "POST /orders/{id}/pay",
      "POST /orders/{id}/cancel",
      "Planifié",
      "order.delivered de l'extérieur",
    ]);
    expect(chainOf(chains, "order.delivered de l'extérieur").nodes.map((n) => n.row.slug)).toEqual([
      "invoice-order",
    ]);
  });

  it("follows each event to the workflows it starts, the one that starts something first", () => {
    const pay = chainOf(chains, "POST /orders/{id}/pay");
    expect(pay.nodes.map(shape)).toEqual([
      {
        "pay-order": [
          {
            "emits order.paid": [
              {
                "ship-order": [
                  {
                    "emits shipment.requested": [
                      { "label-order": [{ "emits order.labelled": [] }] },
                    ],
                  },
                  { "emits shipping.failed": [] },
                  { "waits order.delivered": [] },
                ],
              },
            ],
          },
          { "emits order.cancelled": [{ "refund-order": [] }] },
        ],
      },
    ]);
    expect(pay.rows.map((row) => row.slug)).toEqual([
      "pay-order",
      "ship-order",
      "label-order",
      "refund-order",
    ]);
    expect(pay.emitted.map((event) => event.name)).toEqual([
      "order.paid",
      "shipment.requested",
      "order.labelled",
      "shipping.failed",
      "order.cancelled",
    ]);
    expect(pay.waited.map((event) => event.name)).toEqual(["order.delivered"]);
  });

  it("counts a workflow two chains reach in both", () => {
    expect(counts.get("wf:api/refund-order")).toBe(2);
    expect(counts.get("wf:shipping/ship-order")).toBe(1);
    expect(chainOf(chains, "POST /orders/{id}/cancel").rows.map((row) => row.slug)).toEqual([
      "cancel-order",
      "refund-order",
    ]);
  });

  it("groups the chains by the API they begin in, and says where the others' workflows are", () => {
    expect(groups.map((group) => [group.application.name, group.chains.length])).toEqual([
      ["API principale", 5],
      ["Expéditions", 0],
    ]);
    expect(groups[1]!.holders.map((chain) => startText(chain.start))).toEqual([
      "POST /orders/{id}/pay",
    ]);
    expect(groups[0]!.holders).toEqual([]);
  });

  it("says the trigger of a workflow no route describes, as the list of workflows does", () => {
    const graph = graphOf([api], {
      api: [
        workflow("hook", { type: "http" }),
        workflow("on-row", { type: "table" }),
        workflow("listen", on("tick")),
      ],
    });
    expect(fluxChains(graph).chains.map((chain) => startText(chain.start))).toEqual([
      "Appel HTTP",
      "Changement de table",
      "tick de l'extérieur",
    ]);
  });

  it("begins a chain where only a loop of events reaches, and cuts the loop", () => {
    const graph = graphOf([api], {
      api: [
        workflow("ping", on("pong.sent"), { emits: ["ping.sent"] }),
        workflow("pong", on("ping.sent"), { emits: ["pong.sent"] }),
      ],
    });
    const { chains: loops, counts: seen } = fluxChains(graph);
    expect(loops).toHaveLength(1);
    expect(startText(loops[0]!.start)).toBe("pong.sent");
    expect(loops[0]!.nodes.map(shape)).toEqual([
      {
        ping: [{ "emits ping.sent": [{ pong: [{ "emits pong.sent": [{ "ping (loop)": [] }] }] }] }],
      },
    ]);
    expect([...seen.values()]).toEqual([1, 1]);
  });

  it("draws once what follows a workflow two paths of a chain reach", () => {
    const graph = graphOf([api], {
      api: [
        workflow("split", http("POST", "/split"), { emits: ["left", "right"] }),
        workflow("go-left", on("left"), { emits: ["joined"] }),
        workflow("go-right", on("right"), { emits: ["joined"] }),
        workflow("join", on("joined"), { emits: ["done"] }),
      ],
    });
    const [chain] = fluxChains(graph).chains;
    expect(chain!.nodes.map(shape)).toEqual([
      {
        split: [
          {
            "emits left": [{ "go-left": [{ "emits joined": [{ join: [{ "emits done": [] }] }] }] }],
          },
          { "emits right": [{ "go-right": [{ "emits joined": [{ "join (again)": [] }] }] }] },
        ],
      },
    ]);
  });

  it("leaves an API without workflows, or not described, with no chain", () => {
    const graph = graphOf([api, shipping], { api: [] });
    expect(fluxChains(graph).groups).toMatchObject([
      { application: api, chains: [], holders: [] },
      { application: shipping, chains: [], holders: [] },
    ]);
  });
});

describe("the filter of the Flux", () => {
  const { chains } = fluxChains(shop);
  const pay = chainOf(chains, "POST /orders/{id}/pay");

  it("finds the workflows and the events of a chain the words name", () => {
    expect(matchOf(pay, "label")).toEqual({
      rows: new Set(["wf:shipping/label-order"]),
      events: new Set(["order.labelled"]),
    });
    expect(matchOf(pay, " delivered ")).toEqual({
      rows: new Set(),
      events: new Set(["order.delivered"]),
    });
  });

  it("finds a workflow by its name, accents and case aside", () => {
    expect(matchOf(pay, "EXPEDIER")?.rows).toEqual(new Set(["wf:shipping/ship-order"]));
  });

  it("finds an event that starts a chain from outside", () => {
    expect(matchOf(chainOf(chains, "order.delivered de l'extérieur"), "delivered")?.events).toEqual(
      new Set(["order.delivered"]),
    );
  });

  it("finds nothing where the words name nothing, and filters nothing without words", () => {
    expect(matchOf(pay, "nightly")).toBeUndefined();
    expect(matchOf(pay, "   ")).toBeUndefined();
  });
});
