import { describe, expect, it } from "vitest";

import { byGroup } from "#src/lib/application-groups";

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
