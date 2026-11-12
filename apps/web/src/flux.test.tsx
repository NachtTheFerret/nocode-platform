import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";
import { page as browser, userEvent } from "vitest/browser";

import {
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentPlanMockHandler,
  getReadFluxLayoutMockHandler,
} from "#src/api/generated/api.msw";
import type { EnvironmentPlan, FluxLayout, Project } from "#src/api/generated/api.schemas";
import { LOCAL, MAIN_API, project, workflows } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const SHIPPING = "0198f0b2-0000-7000-8000-0000000000c9";

/** Boutique: its API and Expéditions, both in Local. */
const boutique: Project = {
  ...project,
  applications: [
    ...project.applications,
    { id: SHIPPING, slug: "shipping", name: "Expéditions", type: "api", group: null },
  ],
  environments: project.environments.map((environment) =>
    environment.id === LOCAL
      ? {
          ...environment,
          deployments: [
            ...environment.deployments,
            { applicationId: SHIPPING, url: "http://localhost:3001", keySetAt: null },
          ],
        }
      : environment,
  ),
};

/** An order paid in the API wakes ship-order in Expéditions. */
const plan: EnvironmentPlan = {
  applications: [
    {
      applicationId: MAIN_API,
      source: "live",
      readAt: "2026-11-12T09:00:00.000Z",
      plan: {
        id: "api",
        port: 3000,
        serves: { root: true, modules: ["orders"] },
        workflows: [
          {
            slug: "pay-order",
            name: "Payer une commande",
            version: 1,
            inRequest: true,
            versions: [
              {
                version: 1,
                trigger: { type: "http", method: "POST", path: "/orders/{id}/pay" },
                emits: ["order.paid"],
                waits: [],
              },
            ],
          },
        ],
        events: [{ name: "order.paid", label: "Une commande est payée" }],
      },
    },
    {
      applicationId: SHIPPING,
      source: "live",
      readAt: "2026-11-12T09:00:00.000Z",
      plan: {
        id: "shipping",
        port: 3001,
        serves: { root: false, modules: ["orders/shipping"] },
        workflows: [
          {
            slug: "ship-order",
            name: "Expédier la commande",
            version: 1,
            inRequest: false,
            versions: [
              {
                version: 1,
                trigger: { type: "event", event: "order.paid" },
                emits: [],
                waits: ["order.delivered"],
              },
            ],
          },
        ],
        events: [],
      },
    },
  ],
};

const worker = mockApi(
  getListProjectsMockHandler({ projects: [boutique] }),
  getReadEnvironmentPlanMockHandler(plan),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getReadFluxLayoutMockHandler({ boxes: {}, updatedAt: null }),
);

const flux = "/projects/boutique/environments/local/flux";

/** The layouts the page saves, and what the API answers: OK unless `refuse` says otherwise. */
function saves(refuse: () => boolean = () => false) {
  const bodies: FluxLayout[] = [];
  worker.use(
    http.put("*/projects/:projectId/layout", async ({ request }) => {
      const body = (await request.json()) as FluxLayout;
      if (refuse()) {
        return HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 });
      }
      bodies.push(body);
      return HttpResponse.json({ ...body, updatedAt: "2026-11-12T10:00:00.000Z" });
    }),
  );
  return bodies;
}

/** Where the box of a header sits on the canvas, at 100 %. */
function at(header: { element: () => Element }) {
  const box = (header.element() as HTMLElement).parentElement!;
  return { x: Number.parseFloat(box.style.left), y: Number.parseFloat(box.style.top) };
}

const shippingHeader = /^Expéditions shipping : API/;

describe("the Flux of an environment", () => {
  it("draws each API with its workflows, and the events between them", async () => {
    const screen = await renderApp(flux);
    const canvas = screen.getByRole("group", {
      name: "Le flux : applications, workflows et événements",
    });

    await expect
      .element(canvas.getByRole("button", { name: "API principale api : API, répond, 1 workflow" }))
      .toBeVisible();
    await expect
      .element(
        canvas.getByRole("button", {
          name: "pay-order Appel HTTP POST /orders/{id}/pay : lancé par appel HTTP POST /orders/{id}/pay, émet order.paid",
        }),
      )
      .toBeVisible();
    await expect
      .element(
        canvas.getByRole("button", {
          name: "order.paid : événement, émis par pay-order (API principale), écouté par ship-order (Expéditions)",
        }),
      )
      .toBeVisible();
    // ship-order waits for order.delivered, which nothing emits: its oval is drawn all the same.
    await expect
      .element(canvas.getByRole("button", { name: /^order\.delivered : événement, attendu par/ }))
      .toBeVisible();
    await expect
      .element(screen.getByText("2 applications · 2 workflows · 2 événements"))
      .toBeVisible();
  });

  it("chooses a workflow: its panel, its address, its paths lit", async () => {
    const screen = await renderApp(flux);

    await screen.getByRole("button", { name: /^ship-order/ }).click();

    await expect
      .poll(() => screen.router.state.location.search)
      .toEqual({ sel: "wf:shipping/ship-order" });
    const panel = screen.getByRole("region", { name: "ship-order" });
    await expect.element(panel.getByText(/émis par pay-order \(API principale\)/)).toBeVisible();
    await expect
      .element(panel.getByRole("link", { name: "Runs de ship-order" }))
      .toHaveAttribute("href", "/projects/boutique/environments/local/runs?workflow=ship-order");
    await expect
      .element(screen.getByRole("button", { name: /^ship-order/ }))
      .toHaveAttribute("aria-pressed", "true");
  });

  it("says what emits, starts and waits for an event", async () => {
    const screen = await renderApp(`${flux}?sel=${encodeURIComponent("event:order.paid")}`);
    const panel = screen.getByRole("region", { name: "order.paid" });

    await expect.element(panel.getByText("Une commande est payée")).toBeVisible();
    await expect.element(panel.getByText("Émis par")).toBeVisible();
    await expect.element(panel.getByText("Écouté par")).toBeVisible();
    // An empty group is left out.
    expect(panel.getByText("Attendu par").elements()).toEqual([]);
  });

  it("opens the page of an application chosen, with Enter", async () => {
    const screen = await renderApp(`${flux}?sel=${encodeURIComponent("app:shipping")}`);
    const box = screen.getByRole("button", { name: /^Expéditions shipping : API/ });
    await expect.element(box).toHaveAttribute("aria-pressed", "true");

    (box.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/boutique/environments/local/apps/shipping");
  });

  it("goes from one element to the next with the arrows, and lets go of a choice with Escape", async () => {
    const screen = await renderApp(`${flux}?sel=${encodeURIComponent("wf:api/pay-order")}`);
    const row = screen.getByRole("button", { name: /^pay-order/ });
    await expect.element(row).toBeVisible();
    (row.element() as HTMLElement).focus();

    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).not.toBe(row.element());
    await userEvent.keyboard("{Escape}");

    await expect.poll(() => screen.router.state.location.search).toEqual({});
  });

  it("reads as a list, by event, on demand and always on a phone", async () => {
    const screen = await renderApp(`${flux}?view=list`);

    const card = screen.getByRole("region", { name: "Événement order.paid" });
    await expect.element(card.getByRole("link", { name: "ship-order" })).toBeVisible();
    expect(
      screen
        .getByRole("group", { name: "Le flux : applications, workflows et événements" })
        .elements(),
    ).toEqual([]);

    await browser.viewport(390, 844);
    onTestFinished(() => browser.viewport(1280, 800));
    const phone = await renderApp(flux);
    await expect.element(phone.getByRole("region", { name: "Événement order.paid" })).toBeVisible();
  });

  it("moves a box with Shift and the arrows, and saves where it went once, after the moves", async () => {
    const saved = saves();
    const screen = await renderApp(flux);
    const header = screen.getByRole("button", { name: shippingHeader });
    await expect.element(header).toBeVisible();
    const before = at(header);

    (header.element() as HTMLElement).focus();
    await userEvent.keyboard("{Shift>}{ArrowRight}{ArrowRight}{ArrowDown}{/Shift}");

    expect(at(header)).toEqual({ x: before.x + 32, y: before.y + 16 });
    // Shift and an arrow move the box: the focus stays on it.
    expect(document.activeElement).toBe(header.element());
    await expect.poll(() => saved.length, { timeout: 3000 }).toBe(1);
    expect(saved[0]!.boxes).toEqual({
      [`app:${SHIPPING}`]: { x: before.x + 32, y: before.y + 16 },
    });
  });

  it("drags a box by its title, which chooses nothing", async () => {
    const saved = saves();
    const screen = await renderApp(flux);
    const header = screen.getByRole("button", { name: shippingHeader });
    await expect.element(header).toBeVisible();
    const before = at(header);

    await userEvent.dragAndDrop(header, screen.getByRole("button", { name: /^order\.delivered/ }));

    expect(at(header)).not.toEqual(before);
    expect(screen.router.state.location.search).toEqual({});
    await expect.poll(() => saved.length, { timeout: 3000 }).toBe(1);
    expect(saved[0]!.boxes[`app:${SHIPPING}`]).toEqual(at(header));
  });

  it("moves the box chosen with the buttons of its panel", async () => {
    const saved = saves();
    const screen = await renderApp(`${flux}?sel=${encodeURIComponent("app:shipping")}`);
    const header = screen.getByRole("button", { name: shippingHeader });
    await expect.element(header).toBeVisible();
    const before = at(header);
    const moves = screen.getByRole("group", { name: "Déplacer la boîte" });

    await moves.getByRole("button", { name: "Déplacer vers le bas" }).click();
    await moves.getByRole("button", { name: "Déplacer vers la gauche" }).click();

    expect(at(header)).toEqual({ x: before.x - 16, y: before.y + 16 });
    // Saved before the test ends: the next one would get it as the page goes.
    await expect
      .poll(() => saved.at(-1)?.boxes[`app:${SHIPPING}`], { timeout: 3000 })
      .toEqual(at(header));
    // A workflow is no box: nothing to move.
    await screen.getByRole("button", { name: /^ship-order/ }).click();
    await expect
      .element(screen.getByRole("group", { name: "Déplacer la boîte" }))
      .not.toBeInTheDocument();
  });

  it("sends a move at once when the page goes before it was saved", async () => {
    const saved = saves();
    const screen = await renderApp(flux);
    const header = screen.getByRole("button", { name: shippingHeader });
    await expect.element(header).toBeVisible();

    (header.element() as HTMLElement).focus();
    await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
    expect(saved).toEqual([]);
    await screen.router.navigate({ to: "/" });

    await expect.poll(() => saved.length).toBe(1);
  });

  it("says a layout it could not save, and saves it again on demand", async () => {
    let down = true;
    const saved = saves(() => down);
    const screen = await renderApp(flux);
    const header = screen.getByRole("button", { name: shippingHeader });
    await expect.element(header).toBeVisible();

    (header.element() as HTMLElement).focus();
    await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
    const status = screen.getByRole("status").filter({ hasText: "Disposition non enregistrée" });
    await expect.element(status, { timeout: 3000 }).toBeVisible();

    down = false;
    await status.getByRole("button", { name: "Réessayer" }).click();
    await expect.poll(() => saved.length).toBe(1);
    await expect.element(screen.getByText("Disposition non enregistrée")).not.toBeInTheDocument();
  });

  it("puts the boxes back where the Flux puts them, once asked", async () => {
    worker.use(
      getReadFluxLayoutMockHandler({
        boxes: { [`app:${SHIPPING}`]: { x: 900, y: 600 } },
        updatedAt: "2026-11-12T09:00:00.000Z",
      }),
    );
    const saved = saves();
    const screen = await renderApp(flux);
    const header = screen.getByRole("button", { name: shippingHeader });
    await expect.element(header).toBeVisible();
    expect(at(header)).toEqual({ x: 900, y: 600 });

    await screen.getByRole("button", { name: "Réorganiser" }).click();
    const dialog = screen.getByRole("alertdialog", { name: "Réorganiser le flux ?" });
    await expect.element(dialog.getByText(/Votre disposition sera remplacée/)).toBeVisible();
    await dialog.getByRole("button", { name: "Réorganiser" }).click();

    await expect.poll(() => at(header)).not.toEqual({ x: 900, y: 600 });
    await expect.poll(() => saved).toEqual([{ boxes: {} }]);
    // Nothing kept any more: nothing to put back.
    await expect
      .element(screen.getByRole("button", { name: "Réorganiser" }))
      .not.toBeInTheDocument();
    // Its button gone, the focus is on « Ajuster ».
    await expect.element(screen.getByRole("button", { name: "Ajuster" })).toHaveFocus();
  });

  it("shows the whole Flux small when it does not fit, a click there moving the view", async () => {
    const screen = await renderApp(flux);
    await expect.element(screen.getByRole("button", { name: shippingHeader })).toBeVisible();
    const minimap = () => document.querySelector<SVGSVGElement>("[data-flux-minimap]");
    // All of it in view: no minimap.
    expect(minimap()).toBeNull();

    for (let step = 0; step < 4; step++) {
      await screen.getByRole("button", { name: "Zoomer" }).click();
    }
    await expect.poll(minimap).not.toBeNull();
    const content = screen
      .getByRole("group", { name: "Le flux : applications, workflows et événements" })
      .element().firstElementChild as HTMLElement;
    const before = content.style.transform;
    expect(minimap()!.getBoundingClientRect().width).toBe(216);
    await userEvent.click(minimap()!, { position: { x: 4, y: 4 } });

    await expect.poll(() => content.style.transform).not.toBe(before);
  });
});
