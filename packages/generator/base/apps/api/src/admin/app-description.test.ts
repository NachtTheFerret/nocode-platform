import { defineEvent, defineWorkflow, type WorkflowDefinition } from "@repo/workflow";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { describeApp, type Identity } from "#src/admin/app-description";
import type { DescribedWorkflow } from "#src/workflows/workflow.decorator";

const IDENTITY: Identity = {
  id: "shipping",
  port: 3001,
  serves: { root: false, modules: ["orders/shipping"] },
};

const workflow = (slug: string, version: number, trigger: WorkflowDefinition["trigger"]) =>
  defineWorkflow({ slug, version, trigger, input: z.object({}), run: async () => undefined });

/** The app with these workflows, and no event. */
function described(entries: [WorkflowDefinition, DescribedWorkflow][]) {
  return describeApp(IDENTITY, { descriptions: new Map(entries), events: [] });
}

describe("the description of an app", () => {
  it("says which app it is: its id, its port, what it serves", () => {
    expect(described([])).toEqual({
      id: "shipping",
      port: 3001,
      serves: { root: false, modules: ["orders/shipping"] },
      workflows: [],
      events: [],
    });
  });

  it("gives each workflow once, its current version last, with the versions kept for its runs", () => {
    const old = workflow("ship-order", 1, { type: "event", event: "order.created" });
    const current = workflow("ship-order", 2, { type: "http" });

    const { workflows } = described([
      [current, { route: { method: "POST", path: "/ship" }, emits: ["shipping.failed"] }],
      [old, { waits: ["order.delivered"] }],
    ]);

    expect(workflows).toEqual([
      {
        slug: "ship-order",
        name: "ship-order",
        version: 2,
        description: null,
        module: null,
        // The current version runs in the request; the one kept runs durably.
        inRequest: true,
        versions: [
          {
            version: 1,
            trigger: { type: "event", event: "order.created" },
            emits: [],
            waits: ["order.delivered"],
          },
          {
            version: 2,
            trigger: { type: "http", method: "POST", path: "/ship" },
            emits: ["shipping.failed"],
            waits: [],
          },
        ],
      },
    ]);
  });

  it("gives the documentation of the current version", () => {
    const { workflows } = described([
      [workflow("ship-order", 1, { type: "cron" }), { description: "Ancienne." }],
      [
        workflow("ship-order", 2, { type: "cron" }),
        { description: "# Expédier\n\nLa *commande*." },
      ],
    ]);

    expect(workflows[0]?.description).toBe("# Expédier\n\nLa *commande*.");
  });

  it("gives the module that declares its current version", () => {
    const { workflows } = described([
      [workflow("ship-order", 1, { type: "cron" }), { module: "OrdersModule" }],
      [workflow("ship-order", 2, { type: "cron" }), { module: "OrdersShippingModule" }],
      [workflow("nightly", 1, { type: "cron" }), {}],
    ]);

    expect(workflows.map((item) => [item.slug, item.module])).toEqual([
      ["nightly", null],
      ["ship-order", "OrdersShippingModule"],
    ]);
  });

  it("writes a trigger it has no route for by its type alone", () => {
    const { workflows } = described([
      [workflow("by-hand", 1, { type: "http" }), {}],
      [workflow("nightly", 1, { type: "cron" }), {}],
    ]);

    expect(workflows.map((item) => item.versions[0]?.trigger)).toEqual([
      { type: "http" },
      { type: "cron" },
    ]);
  });

  it("lists workflows, emissions, waits and events once each, in the order of their names", () => {
    const { workflows, events } = describeApp(IDENTITY, {
      descriptions: new Map([
        [workflow("b-flow", 1, { type: "cron" }), { emits: ["z.one", "a.two", "z.one"] }],
        [workflow("a-flow", 1, { type: "cron" }), { waits: ["b.x", "a.y"] }],
      ]),
      events: [
        defineEvent("z.one", z.object({}), { description: "Zed" }),
        defineEvent("a.two", z.object({})),
      ],
    });

    expect(workflows.map((item) => item.slug)).toEqual(["a-flow", "b-flow"]);
    expect(workflows[1]?.versions[0]?.emits).toEqual(["a.two", "z.one"]);
    expect(workflows[0]?.versions[0]?.waits).toEqual(["a.y", "b.x"]);
    expect(events).toEqual([
      { name: "a.two", label: null },
      { name: "z.one", label: "Zed" },
    ]);
  });
});
