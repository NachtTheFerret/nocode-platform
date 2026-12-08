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
import { SAVE_DELAY_MS } from "#src/components/flux/positions";
import { fluxLink } from "#src/lib/links";
import { POLL_MS } from "#src/lib/polling";
import { health, LOCAL, MAIN_API, project, workflows } from "#src/test-fixtures";
import { mockApi, pollingClock, renderApp } from "#src/testing";

const SHIPPING = "0198f0b2-0000-7000-8000-0000000000c9";

/** Boutique: its API and Expéditions, both in Local. */
const boutique: Project = {
  ...project,
  applications: [
    ...project.applications,
    {
      id: SHIPPING,
      slug: "shipping",
      name: "Expéditions",
      type: "api",
      group: null,
      missingSince: null,
      upcoming: false,
    },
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

const ATELIER = "0198f0b2-0000-7000-8000-0000000000d1";
const RECETTE = "0198f0b2-0000-7000-8000-0000000000d2";
const ATELIER_API = "0198f0b2-0000-7000-8000-0000000000d3";

/** Another project, Atelier: its API alone, in Recette. */
const atelier: Project = {
  ...project,
  id: ATELIER,
  slug: "atelier",
  name: "Atelier",
  applications: [
    {
      id: ATELIER_API,
      slug: "atelier",
      name: "API de l'atelier",
      type: "api",
      group: null,
      missingSince: null,
      upcoming: false,
    },
  ],
  environments: [
    {
      ...project.environments[0]!,
      id: RECETTE,
      slug: "recette",
      name: "Recette",
      deployments: [{ applicationId: ATELIER_API, url: "http://localhost:3100", keySetAt: null }],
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

/** Long enough for a move to have been saved, were it to be. */
const settle = () => new Promise((resolve) => setTimeout(resolve, SAVE_DELAY_MS + 250));

/** The items of the canvas that Tab reaches. */
const tabStops = () =>
  [...document.querySelectorAll<HTMLElement>("[data-flux-item]")].filter(
    (element) => element.tabIndex === 0,
  );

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

  it("widens the panel of a choice by its edge, and keeps that width for the next choice", async () => {
    const screen = await renderApp(`${flux}?sel=${encodeURIComponent("event:order.paid")}`);
    const width = (name: string) =>
      screen.getByRole("region", { name }).element().getBoundingClientRect().width;
    const panel = screen.getByRole("region", { name: "order.paid" });
    await expect.element(panel).toBeVisible();
    const own = width("order.paid");

    panel.getByRole("separator", { name: "Largeur du détail" }).element().focus();
    await userEvent.keyboard("{ArrowLeft}");
    // Within a pixel: the width it starts from is rounded.
    await expect.poll(() => Math.abs(width("order.paid") - own - 16)).toBeLessThanOrEqual(1);
    await screen.unmount();

    const next = await renderApp(`${flux}?sel=${encodeURIComponent("wf:shipping/ship-order")}`, {
      keepPreferences: true,
    });
    await expect.element(next.getByRole("region", { name: "ship-order" })).toBeVisible();
    const kept = next.getByRole("region", { name: "ship-order" }).element();
    expect(Math.abs(kept.getBoundingClientRect().width - own - 16)).toBeLessThanOrEqual(1);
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

  it("lets go of a choice with Escape from its panel, the focus back on what was chosen", async () => {
    const screen = await renderApp(`${flux}?sel=${encodeURIComponent("app:shipping")}`);
    const panel = screen.getByRole("region", { name: "Expéditions" });
    await expect.element(panel.getByRole("heading", { name: "Expéditions" })).toHaveFocus();

    await userEvent.keyboard("{Escape}");

    await expect.poll(() => screen.router.state.location.search).toEqual({});
    await expect.element(screen.getByRole("button", { name: shippingHeader })).toHaveFocus();
  });

  it("keeps a way in with Tab when what is chosen is no longer in the Flux", async () => {
    const screen = await renderApp(`${flux}?sel=${encodeURIComponent("wf:api/gone")}`);
    await expect.element(screen.getByText("Ce choix n'est plus dans le flux.")).toBeVisible();

    expect(tabStops()).toEqual([
      screen.getByRole("button", { name: /^API principale api : API/ }).element(),
    ]);
  });

  it("keeps the Flux when the environment could not be checked again, and says so", async () => {
    let down = false;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/health", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json(health),
      ),
    );
    const clock = pollingClock();
    const screen = await renderApp(`${flux}?sel=${encodeURIComponent("app:api")}`);
    const canvas = screen.getByRole("group", {
      name: "Le flux : applications, workflows et événements",
    });
    const panel = screen.getByRole("region", { name: "API principale" });
    await expect
      .element(canvas.getByRole("button", { name: /^API principale api : API, répond/ }))
      .toBeVisible();
    // The state, then the address of the application, in one line of the panel.
    await expect.element(panel.getByText(/^Répond/)).toBeVisible();

    down = true;
    const notice = screen
      .getByRole("status")
      .filter({ hasText: "L'état de l'environnement n'a pas pu être relu" });
    await clock.until(() => notice.query(), POLL_MS.environment);

    // Drawn as it was, its states no longer known to hold: on the canvas and in the panel.
    await expect
      .element(canvas.getByRole("button", { name: /^API principale api : API, non vérifiée/ }))
      .toBeVisible();
    await expect.element(panel.getByText(/^Non vérifiée/)).toBeVisible();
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

  it("moves the database chosen too, kept by a key of its own", async () => {
    const saved = saves();
    const screen = await renderApp(`${flux}?sel=db`);
    const header = screen.getByRole("button", { name: /^Base de données/ });
    await expect.element(header).toBeVisible();
    const before = at(header);

    await screen
      .getByRole("group", { name: "Déplacer la boîte" })
      .getByRole("button", { name: "Déplacer vers la droite" })
      .click();

    expect(at(header)).toEqual({ x: before.x + 16, y: before.y });
    await expect.poll(() => saved.at(-1)?.boxes.database, { timeout: 3000 }).toEqual(at(header));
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

  it("draws another environment of another project anew: no box moved there, its own view", async () => {
    worker.use(getListProjectsMockHandler({ projects: [boutique, atelier] }));
    const saved = saves();
    const screen = await renderApp("/projects/atelier/environments/recette/flux");
    const database = screen.getByRole("button", { name: /^Base de données/ });
    const content = () =>
      screen
        .getByRole("group", { name: "Le flux : applications, workflows et événements" })
        .element().firstElementChild as HTMLElement;
    await expect.element(screen.getByRole("button", { name: /^API de l'atelier/ })).toBeVisible();
    const recette = { database: at(database), view: content().style.transform };

    // In Boutique, the database moved and the canvas zoomed.
    await screen.router.navigate(fluxLink({ project: "boutique", environment: "local" }));
    await expect.element(screen.getByRole("button", { name: shippingHeader })).toBeVisible();
    const before = at(database);
    (database.element() as HTMLElement).focus();
    await userEvent.keyboard("{Shift>}{ArrowRight}{/Shift}");
    const moved = { x: before.x + 16, y: before.y };
    expect(at(database)).toEqual(moved);
    // Where it went is not where Recette puts it: what follows would tell nothing otherwise.
    expect(moved).not.toEqual(recette.database);
    await screen.getByRole("button", { name: "Zoomer" }).click();

    await screen.router.navigate(fluxLink({ project: "atelier", environment: "recette" }));
    await expect.element(screen.getByRole("button", { name: /^API de l'atelier/ })).toBeVisible();

    expect(at(database)).toEqual(recette.database);
    expect(content().style.transform).toBe(recette.view);
    // The move of Boutique is saved, for Boutique alone.
    await expect.poll(() => saved.length).toBe(1);
    expect(saved[0]!.boxes).toEqual({ database: moved });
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

  it("saves one layout at a time, in the order of the moves, skipping one a newer move replaced", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    onTestFinished(release);
    // Where each layout sent puts Expéditions, as it reaches the API; what the API keeps.
    const sent: number[] = [];
    let open = 0;
    let most = 0;
    let stored: FluxLayout["boxes"] = {};
    worker.use(
      http.put("*/projects/:projectId/layout", async ({ request }) => {
        const body = (await request.json()) as FluxLayout;
        sent.push(body.boxes[`app:${SHIPPING}`]!.y);
        open += 1;
        most = Math.max(most, open);
        if (sent.length === 1) {
          await held;
        }
        // The API writes what it was sent as it answers: a request held writes last.
        stored = body.boxes;
        open -= 1;
        return HttpResponse.json({ ...body, updatedAt: "2026-11-12T10:00:00.000Z" });
      }),
    );
    const screen = await renderApp(flux);
    const header = screen.getByRole("button", { name: shippingHeader });
    await expect.element(header).toBeVisible();
    const before = at(header);
    (header.element() as HTMLElement).focus();

    await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
    await expect.poll(() => sent.length, { timeout: 3000 }).toBe(1);
    // Two more moves, each due while the first save is held: the first of them is replaced.
    await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
    await settle();
    await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
    await settle();
    expect(sent).toEqual([before.y + 16]);

    release();
    await expect.poll(() => sent).toEqual([before.y + 16, before.y + 48]);
    await expect.poll(() => stored[`app:${SHIPPING}`]).toEqual({ x: before.x, y: before.y + 48 });
    expect(most).toBe(1);
    expect(at(header)).toEqual({ x: before.x, y: before.y + 48 });
  });

  it("moves no box while their layout could not be read, and reads it again on demand", async () => {
    let readable = false;
    // A read of the layout answers when the test says so, while `held` is set.
    let held: Promise<void> | undefined;
    let release = () => {};
    const hold = () => {
      held = new Promise<void>((resolve) => {
        release = resolve;
      });
    };
    onTestFinished(() => release());
    worker.use(
      http.get("*/projects/:projectId/layout", async () => {
        await held;
        if (!readable) {
          return HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 });
        }
        return HttpResponse.json({
          boxes: { [`app:${SHIPPING}`]: { x: 900, y: 600 } },
          updatedAt: "2026-11-12T09:00:00.000Z",
        });
      }),
    );
    const saved = saves();
    const screen = await renderApp(`${flux}?sel=${encodeURIComponent("app:shipping")}`);
    const header = screen.getByRole("button", { name: shippingHeader });
    await expect.element(header).toBeVisible();
    const notice = screen
      .getByRole("status")
      .filter({ hasText: "La disposition des boîtes n'a pas pu être lue" });
    await expect.element(notice).toBeVisible();
    // A move would write over the layout that could not be read: there is none to make.
    expect(screen.getByRole("group", { name: "Déplacer la boîte" }).elements()).toEqual([]);
    const before = at(header);

    (header.element() as HTMLElement).focus();
    await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
    await settle();
    expect(at(header)).toEqual(before);
    expect(saved).toEqual([]);

    const canvas = screen
      .getByRole("group", { name: "Le flux : applications, workflows et événements" })
      .element();
    const reload = notice.getByRole("button", { name: "Réessayer" }).element() as HTMLElement;
    hold();
    await userEvent.click(reload);
    // While it is read again, the canvas stays as it was, with the focus on the button, which
    // says it is on it; nothing moves yet.
    await expect.poll(() => reload.textContent).toBe("Nouvel essai…");
    expect(canvas.isConnected).toBe(true);
    expect(document.activeElement).toBe(reload);
    expect(reload).toHaveAttribute("aria-disabled", "true");
    expect(at(header)).toEqual(before);

    // Read again in vain: the same canvas, the button offered again with the focus still on it.
    release();
    await expect.poll(() => reload.textContent).toBe("Réessayer");
    expect(canvas.isConnected).toBe(true);
    expect(document.activeElement).toBe(reload);
    expect(at(header)).toEqual(before);

    readable = true;
    hold();
    await userEvent.click(reload);
    await expect.poll(() => reload.textContent).toBe("Nouvel essai…");
    release();
    await expect.poll(() => at(header)).toEqual({ x: 900, y: 600 });
    expect(canvas.isConnected).toBe(true);
    // The notice gone with its button, the focus goes to « Ajuster », beside it.
    await expect.element(screen.getByRole("button", { name: "Ajuster" })).toHaveFocus();
    await expect.element(screen.getByRole("group", { name: "Déplacer la boîte" })).toBeVisible();
    expect(saved).toEqual([]);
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
