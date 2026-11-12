import "./styles.css";
import { describe, expect, it, onTestFinished } from "vitest";
import { page as browser, userEvent } from "vitest/browser";

import {
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentPlanMockHandler,
  getReadFluxLayoutMockHandler,
} from "#src/api/generated/api.msw";
import type { EnvironmentPlan, Project } from "#src/api/generated/api.schemas";
import { LOCAL, MAIN_API, project, workflows } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const SHIPPING = "0198f0b2-0000-7000-8000-0000000000c9";

/** Boutique: its API and Expéditions, both in Local. */
const boutique: Project = {
  ...project,
  applications: [
    ...project.applications,
    { id: SHIPPING, slug: "shipping", name: "Expéditions", type: "api" },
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

mockApi(
  getListProjectsMockHandler({ projects: [boutique] }),
  getReadEnvironmentPlanMockHandler(plan),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getReadFluxLayoutMockHandler({ boxes: {}, updatedAt: null }),
);

const flux = "/projects/boutique/environments/local/flux";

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
});
