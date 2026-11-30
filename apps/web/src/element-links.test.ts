import { describe, expect, it } from "vitest";

import { elementHref, elementOf, linkTargets } from "#src/components/element-links";

// The links of a documentation to the elements of a project: what the menu « Lien » offers, and
// the address it writes, which the Markdown of the console reads back.

const at = { from: 0, to: 10, line: 1, endLine: 1 };
const checkout = (version: number, name: string) => ({
  kind: "workflow" as const,
  path: `apps/api/src/orders/workflows/checkout.v${version}.workflow.ts`,
  at,
  slug: "checkout",
  name,
  version,
  trigger: { type: "http" as const, method: "POST", path: "/checkout" },
});

describe("the links to the elements of a project", () => {
  it("offers each workflow, route and event once, as its newest version says it", () => {
    // As the index of a branch gives them.
    const elements = [
      checkout(2, "Payer"),
      {
        kind: "event",
        path: "apps/api/src/orders/events/order-paid.event.ts",
        at,
        name: "order.paid",
        fields: [],
      },
      checkout(1, "Payer (ancien)"),
      {
        kind: "event",
        path: "apps/shipping/src/orders/events/order-paid.event.ts",
        at,
        name: "order.paid",
        fields: [],
      },
      {
        kind: "workflow",
        path: "apps/api/src/orders/workflows/archive.workflow.ts",
        at,
        slug: "archive",
        version: 1,
        trigger: { type: "manual" },
      },
      {
        kind: "event",
        path: "apps/api/src/orders/events/order-created.event.ts",
        at,
        name: "order.created",
        fields: [],
      },
    ];
    expect(linkTargets(elements)).toEqual([
      {
        kind: "workflow",
        items: [{ name: "archive" }, { name: "checkout", hint: "Payer" }],
      },
      { kind: "route", items: [{ name: "POST /checkout", hint: "checkout" }] },
      { kind: "event", items: [{ name: "order.created" }, { name: "order.paid" }] },
    ]);
  });

  it("leaves out a kind the project has none of", () => {
    expect(linkTargets([])).toEqual([]);
  });

  it("writes the address of an element as the Markdown reads it back", () => {
    for (const [kind, name] of [
      ["workflow", "create-order"],
      ["route", "GET /orders/:id"],
      ["event", "order.paid"],
    ] as const) {
      const href = elementHref(kind, name);
      expect(elementOf(href)).toMatchObject({ kind, name });
    }
    expect(elementHref("route", "GET /orders/:id")).toBe("route:GET:/orders/:id");
    expect(elementOf("https://exemple.fr")).toBeUndefined();
    expect(elementOf("workflow:")).toBeUndefined();
  });
});
