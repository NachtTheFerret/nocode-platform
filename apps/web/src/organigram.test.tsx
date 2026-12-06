// The organigramme of a workflow in the editor (ADR 0019), read only: it opens by default, a click
// on a part opens its drawer, « Voir dans le code » goes to its line, and the view chosen stays.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository } from "#src/api/generated/api.schemas";
import { getPreferences, setPreferences } from "#src/lib/preferences";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};

const SHIP_ORDER = "apps/api/src/orders/ship-order.workflow.ts";
const EVENT = "apps/api/src/orders/order-created.event.ts";
/** Written as plain code (ADR 0023): steps as methods, the engine imported. */
const QUOTE = "apps/api/src/orders/workflows/quote.workflow.ts";
const DELIVERED = "apps/api/src/orders/events/order-delivered.event.ts";
/** A Si whose two branches go on, one wider than the other. */
const ROUTE = "apps/api/src/orders/workflows/route-order.workflow.ts";
const files: Record<string, string> = {
  [ROUTE]: `import { Step } from "@repo/workflow";

@Workflow({ slug: "route-order", trigger: { type: "manual" }, input: schema })
export class RouteOrderWorkflow {
  async run(input: { express: boolean }) {
    if (input.express) {
      await this.fly();
    }
    await this.notify();
  }

  @Step()
  async fly() {
    return 1;
  }

  @Step()
  async notify() {
    return 2;
  }
}
`,
  [QUOTE]: `import { group, rollback, Step, waitFor } from "@repo/workflow";

import { orderDeliveredEvent } from "#src/orders/events/order-delivered.event";

@Workflow({ slug: "quote", trigger: { type: "manual" }, input: schema })
export class QuoteWorkflow {
  async run(input: { items: string[] }) {
    try {
      await this.price(1);
    } catch {
      await rollback();
    }
    await group("pack", async () => {
      return this.price(2);
    });
    return waitFor(orderDeliveredEvent, { timeout: "1d" });
  }

  @Step({ attempts: 2 })
  async price(quantity: number) {
    return quantity * 5;
  }
}
`,
  [SHIP_ORDER]: `import { emit, group, sleep, Step } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";

import { orderCreatedEvent } from "#src/orders/order-created.event";

@Workflow({ slug: "ship-order", name: "Expédier une commande", trigger: { type: "event", event: orderCreatedEvent.name } })
export class ShipOrderWorkflow {
  async run(input: { order_id: string }) {
    await group("shipping", async () => {
      try {
        await this.label();
        await sleep("1h", { key: "cool_down" });
      } catch {
        await emit("shipping.failed", { order_id: input.order_id });
      }
    });
    if (input.order_id === "") {
      throw new WorkflowError(400, "No order");
    }
  }

  @Step({ attempts: 3 })
  async label() {
    return httpRequest({ method: "POST", url: "https://carrier.example/labels" });
  }
}
`,
  [EVENT]: `export const orderCreatedEvent = defineEvent("order.created", z.object({ order_id: z.uuid() }));\n`,
};

mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({ branch: "main", head: HEAD, drafts: [] }),
  ),
  http.get("*/projects/:projectId/repository/index", () =>
    HttpResponse.json({
      branch: "main",
      head: HEAD,
      truncated: false,
      problems: [],
      elements: [
        {
          kind: "workflow",
          path: SHIP_ORDER,
          at: { from: 0, to: 10, line: 3, endLine: 20 },
          declaredAs: "ShipOrderWorkflow",
          slug: "ship-order",
          version: 1,
          trigger: { type: "event", event: "order.created" },
          emits: ["shipping.failed"],
          waits: [],
        },
        {
          kind: "event",
          path: DELIVERED,
          at: { from: 0, to: 10, line: 1, endLine: 1 },
          declaredAs: "orderDeliveredEvent",
          name: "order.delivered",
          fields: [],
        },
      ],
    }),
  ),
  http.get("*/projects/:projectId/repository/tree", ({ request }) =>
    HttpResponse.json({
      branch: "main",
      path: new URL(request.url).searchParams.get("path") ?? "",
      entries: [],
    }),
  ),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const content = files[path]!;
    return HttpResponse.json({
      branch: "main",
      path,
      sha: "a".repeat(40),
      commit: HEAD,
      size: content.length,
      encoding: "utf-8",
      content,
    });
  }),
);

/** The editor at a file, with the preferences set before: as a reload reads them. */
const open = (path: string) =>
  renderApp(`/projects/boutique/editor?path=${path}`, { keepPreferences: true });

describe("the organigramme of a workflow", () => {
  it("opens first, from its trigger to its end, the event named by the index", async () => {
    setPreferences({ editorView: "organigram" });
    const screen = await open(SHIP_ORDER);
    const organigram = screen.getByRole("group", { name: "Organigramme de ship-order" });

    await expect.element(organigram).toBeVisible();
    // The editor fills the screen: the page keeps no gutter for a scroll bar it never shows.
    expect(getComputedStyle(document.documentElement).scrollbarGutter).toBe("auto");
    await expect.element(organigram.getByText("order.created").first()).toBeVisible();
    await expect.element(organigram.getByRole("button", { name: /shipping Groupe/ })).toBeVisible();
    await expect.element(organigram.getByRole("button", { name: /^Essayer/ })).toBeVisible();
    await expect
      .element(organigram.getByRole("button", { name: /label Appel HTTP/ }))
      .toBeVisible();
    await expect.element(organigram.getByText("https://carrier.example/labels")).toBeVisible();
    await expect
      .element(organigram.getByRole("button", { name: /cool_down Dormir/ }))
      .toBeVisible();
    await expect.element(organigram.getByText("En cas d'échec")).toBeVisible();
    await expect
      .element(organigram.getByRole("button", { name: /Émettre shipping\.failed/ }))
      .toBeVisible();
    await expect
      .element(organigram.getByRole("button", { name: /input.order_id est vide Si/ }))
      .toBeVisible();
    await expect
      .element(organigram.getByRole("button", { name: /Échouer 400 « No order »/ }))
      .toBeVisible();
    await expect
      .element(organigram.getByText("Fin · pas de réponse (lancé par un événement)"))
      .toBeVisible();
    await expect
      .element(
        screen
          .getByRole("radio", { name: "Organigramme" })
          .or(screen.getByRole("button", { name: "Organigramme" })),
      )
      .toHaveAttribute("aria-pressed", "true");
  });

  it("opens the drawer of a part, closes it with Échap, and goes to its line in the code", async () => {
    setPreferences({ editorView: "organigram" });
    const screen = await open(SHIP_ORDER);
    await screen.getByRole("button", { name: /cool_down Dormir/ }).click();

    const drawer = screen.getByRole("complementary", { name: "cool_down · Dormir" });
    await expect.element(drawer.getByText("shipping.cool_down")).toBeVisible();
    await expect.element(drawer.getByText("ligne 12")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(drawer).not.toBeInTheDocument();

    await screen.getByRole("button", { name: /cool_down Dormir/ }).click();
    await screen.getByRole("button", { name: "Voir dans le code" }).click();
    await expect
      .element(screen.getByRole("group", { name: "Organigramme de ship-order" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByText("Ln 12, Col 1")).toBeVisible();
    expect(getPreferences().editorView).toBe("code");
  });

  it("widens the drawer of a part by its edge, and opens it again at that width", async () => {
    setPreferences({ editorView: "organigram" });
    const screen = await open(SHIP_ORDER);
    await screen.getByRole("button", { name: /cool_down Dormir/ }).click();
    const drawer = screen.getByRole("complementary", { name: "cool_down · Dormir" });
    await expect.element(drawer).toBeVisible();
    const width = () => drawer.element().getBoundingClientRect().width;
    const own = width();

    drawer.getByRole("separator", { name: "Largeur du détail" }).element().focus();
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    // Within a pixel: the width it starts from is rounded.
    await expect.poll(() => Math.abs(width() - own - 32)).toBeLessThanOrEqual(1);
    await userEvent.keyboard("{Escape}");
    await expect.element(drawer).not.toBeInTheDocument();

    await screen.getByRole("button", { name: /cool_down Dormir/ }).click();
    await expect.element(drawer).toBeVisible();
    expect(Math.abs(width() - own - 32)).toBeLessThanOrEqual(1);
  });

  it("opens in the view chosen last, and keeps a new choice", async () => {
    setPreferences({ editorView: "code" });
    const screen = await open(SHIP_ORDER);

    await expect.element(screen.getByText("Ln 1, Col 1")).toBeVisible();
    expect(screen.getByRole("group", { name: "Organigramme de ship-order" }).query()).toBeNull();
    // The code takes the whole height of the pane: no ceiling, which cut it on a tall screen.
    expect(getComputedStyle(document.querySelector(".cm-editor")!).maxHeight).toBe("none");
    await screen.getByRole("button", { name: "Organigramme", exact: true }).click();
    await expect
      .element(screen.getByRole("group", { name: "Organigramme de ship-order" }))
      .toBeVisible();
    expect(getPreferences().editorView).toBe("organigram");
  });

  it("draws a workflow written as plain code: a try, a group, the event by its definition", async () => {
    setPreferences({ editorView: "organigram" });
    const screen = await open(QUOTE);
    const organigram = screen.getByRole("group", { name: "Organigramme de quote" });

    await expect
      .element(organigram.getByRole("button", { name: /^Essayer 1 étape/ }))
      .toBeVisible();
    await expect
      .element(organigram.getByRole("button", { name: /pack Groupe 1 étape/ }))
      .toBeVisible();
    await expect
      .element(organigram.getByRole("button", { name: /order\.delivered Attendre/ }))
      .toBeVisible();
    // A return in the group leaves the group; the one of run answers the workflow.
    await expect
      .element(organigram.getByRole("button", { name: "Sortir du groupe avec this.price(2)" }))
      .toBeVisible();
    await expect.element(organigram.getByRole("button", { name: /^Rendre waitFor/ })).toBeVisible();

    // A step written as a method opens on its method, not where run calls it.
    await organigram
      .getByRole("button", { name: /price Étape de code/ })
      .first()
      .click();
    const drawer = screen.getByRole("complementary", { name: "price · Étape de code" });
    await expect.element(drawer.getByText("Sa méthode")).toBeVisible();
    await screen.getByRole("button", { name: "Voir dans le code" }).click();
    await expect.element(screen.getByText("Ln 19, Col 1")).toBeVisible();
  });

  it("joins the middles of a Si's branches that go on, the same bar once its steps are shown again", async () => {
    setPreferences({ editorView: "organigram" });
    const screen = await open(ROUTE);
    const branches = screen.getByRole("group", { name: /^Branches de/ });
    await expect.element(branches).toBeVisible();
    const bar = () => branches.element().querySelector<HTMLElement>(":scope > span");
    const middle = (side: "left" | "right") => {
      const column = branches.element().querySelector(`[data-branch="${side}"]`)!;
      const { left, width } = column.getBoundingClientRect();
      return left + width / 2;
    };
    // « Alors » is wider than « Sinon : rien »: the bar is measured, not halves of the Si.
    await expect.poll(() => bar()?.style.left).toMatch(/%$/);
    expect(bar()!.style.right).toMatch(/%$/);
    const { left, right } = bar()!.getBoundingClientRect();
    expect(left).toBeCloseTo(middle("left"), 0);
    expect(right).toBeCloseTo(middle("right"), 0);
    const drawn = bar()!.getAttribute("style");

    await screen.getByRole("tab", { name: "Réglages" }).click();
    await screen.getByRole("tab", { name: "Étapes" }).click();
    await expect.element(branches).toBeVisible();
    expect(bar()!.getAttribute("style")).toBe(drawn);
  });

  it("lays the settings of a workflow in a column in the middle of the pane", async () => {
    setPreferences({ editorView: "organigram" });
    const screen = await open(SHIP_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const panel = screen.getByRole("tabpanel", { name: "Réglages" });
    await expect.element(panel.getByRole("region").first()).toBeVisible();

    const pane = panel.element().getBoundingClientRect();
    const column = panel.element().firstElementChild!.getBoundingClientRect();
    expect(column.width).toBeLessThan(pane.width);
    expect(Math.abs(column.left - pane.left - (pane.right - column.right))).toBeLessThanOrEqual(1);
  });

  it("has no organigramme for a file that is not a workflow", async () => {
    setPreferences({ editorView: "organigram" });
    const screen = await open(EVENT);

    await expect.element(screen.getByText("Ln 1, Col 1")).toBeVisible();
    expect(screen.getByRole("button", { name: "Organigramme" }).query()).toBeNull();
  });
});
