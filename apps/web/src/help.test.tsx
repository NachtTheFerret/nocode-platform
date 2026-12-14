import "./styles.css";
import { describe, expect, it } from "vitest";

import { mockApi, renderApp } from "#src/testing";

mockApi();

describe("the help on versions", () => {
  it("says how the versions of a workflow work (ADR 0022)", async () => {
    const screen = await renderApp("/help/versions");

    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toHaveTextContent("Comment marchent les versions");
    await expect.element(screen.getByRole("heading", { level: 2 }).first()).toBeVisible();
    const sections = screen
      .getByRole("heading", { level: 2 })
      .elements()
      .map((heading) => heading.textContent);
    expect(sections).toEqual([
      "Un run garde sa version",
      "Quand un changement demande une nouvelle version",
      "Ce que fait l'outil",
      "Les états d'une version",
      "Un run bloqué",
    ]);
    expect(document.title).toBe("Comment marchent les versions · Aide");
  });
});
