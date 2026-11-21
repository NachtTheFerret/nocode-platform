import { describe, expect, it } from "vitest";

import { byGroup, filedBy } from "#src/lib/application-groups";

describe("items filed by a key", () => {
  it("puts those under none first, then each key by its name, the order they came in within each", () => {
    const rows = [
      { slug: "b", module: "orders/shipping" },
      { slug: "a", module: null },
      { slug: "c", module: "orders" },
      { slug: "d", module: "orders/shipping" },
      { slug: "e", module: null },
    ];

    expect(
      filedBy(rows, (row) => row.module).map(({ key, items }) => [
        key,
        items.map((row) => row.slug),
      ]),
    ).toEqual([
      [null, ["a", "e"]],
      ["orders", ["c"]],
      ["orders/shipping", ["b", "d"]],
    ]);
    expect(filedBy([], (row: { module: string | null }) => row.module)).toEqual([]);
  });
});

describe("the applications of a project by their group", () => {
  it("puts those on their own first, then each group by its name, in the order declared", () => {
    const apps = [
      { slug: "shipping", group: "Logistique" },
      { slug: "api", group: null },
      { slug: "pay", group: "Paiement" },
      { slug: "labels", group: "Logistique" },
      { slug: "site", group: null },
    ];

    expect(
      byGroup(apps).map(({ group, applications }) => [
        group,
        applications.map((item) => item.slug),
      ]),
    ).toEqual([
      [null, ["api", "site"]],
      ["Logistique", ["shipping", "labels"]],
      ["Paiement", ["pay"]],
    ]);
  });
});
