import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import {
  getReadApplicationRoutesMockHandler,
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentPlanMockHandler,
  getReadFluxLayoutMockHandler,
} from "#src/api/generated/api.msw";
import type { EnvironmentPlan, Project } from "#src/api/generated/api.schemas";
import { apiRoutes, LOCAL, MAIN_API, project, runs, workflows } from "#src/test-fixtures";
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
            description: "# Payer\n\nEncaisse le **paiement**, puis émet `order.paid`.",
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
  getListEnvironmentRunsMockHandler(runs),
  getReadFluxLayoutMockHandler({ boxes: {}, updatedAt: null }),
);

const local = "/projects/boutique/environments/local";

describe("the page of a workflow", () => {
  it("says what starts it and what it waits for, what it did, its versions and its last runs", async () => {
    let asked: URLSearchParams | undefined;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/runs", ({ request }) => {
        asked = new URL(request.url).searchParams;
        return HttpResponse.json(runs);
      }),
    );
    const screen = await renderApp(`${local}/workflows/ship-order`);

    await expect
      .element(screen.getByRole("heading", { level: 1, name: "ship-order" }))
      .toBeVisible();
    const does = screen.getByRole("region", { name: "Ce qu'il fait" });
    await expect.element(does.getByText(/^Événement order\.paid, émis par/)).toBeVisible();
    await expect
      .element(does.getByRole("link", { name: "pay-order" }))
      .toHaveAttribute("href", `${local}/workflows/pay-order`);
    await expect.element(does.getByText(/qu'aucun workflow décrit n'émet/)).toBeVisible();
    await expect.element(screen.getByText("Désactivé")).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Expéditions" }))
      .toHaveAttribute("href", `${local}/apps/shipping`);

    const activity = screen.getByRole("region", { name: "Activité" });
    await expect.element(activity.getByText("Lancés en 24 h")).toBeVisible();
    await expect.element(activity.getByText("5", { exact: true })).toBeVisible();

    await screen.getByRole("tab", { name: /^Versions/ }).click();
    const versions = screen.getByRole("region", { name: "Versions" });
    await expect.element(versions.getByRole("cell", { name: /^v1/ })).toBeVisible();

    await screen.getByRole("tab", { name: "Derniers runs" }).click();
    await expect.poll(() => screen.router.state.location.search).toEqual({ tab: "runs" });
    const last = screen.getByRole("region", { name: "Derniers runs" });
    await expect
      .element(last.getByRole("link", { name: "Tous ses runs" }))
      .toHaveAttribute("href", `${local}/runs?workflow=ship-order`);
    await expect.element(last.getByRole("link").nth(1)).toBeVisible();
    expect(asked?.get("workflow")).toBe("ship-order");
    expect(asked?.get("limit")).toBe("10");
  });

  it("says what a workflow in the request emits and who hears it, and keeps no runs", async () => {
    const screen = await renderApp(`${local}/workflows/pay-order`);

    const does = screen.getByRole("region", { name: "Ce qu'il fait" });
    await expect.element(does.getByText("Appel HTTP POST /orders/{id}/pay")).toBeVisible();
    await expect.element(does.getByText(/, qui lance/)).toBeVisible();
    await expect
      .element(does.getByRole("link", { name: "ship-order" }))
      .toHaveAttribute("href", `${local}/workflows/ship-order`);
    await expect.element(screen.getByText("Dans la requête qui l'appelle")).toBeVisible();
    expect(screen.getByRole("region", { name: "Activité" }).elements()).toEqual([]);
    expect(screen.getByRole("tab", { name: "Derniers runs" }).elements()).toEqual([]);
  });

  it("shows the documentation of the definition, and how to call its route", async () => {
    worker.use(getReadApplicationRoutesMockHandler(apiRoutes));
    const screen = await renderApp(`${local}/workflows/pay-order?tab=documentation`);
    const doc = screen.getByRole("region", { name: "Documentation" });

    await expect.element(doc.getByRole("heading", { level: 3, name: "Payer" })).toBeVisible();
    await expect.element(doc.getByText("paiement", { exact: true })).toBeVisible();
    await expect.element(doc.getByText("order.paid", { exact: true })).toBeVisible();
    await expect
      .element(doc.getByRole("region", { name: "Corps de POST /orders/{id}/pay" }))
      .toBeVisible();
    const curl = doc.getByLabelText("Appel de POST /orders/{id}/pay avec curl");
    await expect.element(curl).toBeVisible();
    expect(curl.element().textContent).toMatch(/^curl -X POST 'http:\/\/localhost:3000\/orders\//);
  });

  it("says a workflow has no documentation written", async () => {
    const screen = await renderApp(`${local}/workflows/ship-order?tab=documentation`);

    await expect
      .element(
        screen
          .getByRole("region", { name: "Documentation" })
          .getByText(/^Pas de documentation écrite/),
      )
      .toBeVisible();
  });

  it("says when no API describes it and the database does not know it", async () => {
    const screen = await renderApp(`${local}/workflows/nothing-here`);

    await expect
      .element(
        screen.getByText(
          "Aucune API de Local ne décrit ce workflow, et la base ne le connaît pas.",
        ),
      )
      .toBeVisible();
  });

  it("opens from the list of the workflows, and with Enter on a workflow chosen in the Flux", async () => {
    const list = await renderApp(`${local}/workflows`);
    await expect
      .element(list.getByRole("link", { name: "pay-order" }).first())
      .toHaveAttribute("href", `${local}/workflows/pay-order`);

    const flux = await renderApp(
      `${local}/flux?sel=${encodeURIComponent("wf:shipping/ship-order")}`,
    );
    const row = flux.getByRole("button", { name: /^ship-order/ });
    await expect.element(row).toHaveAttribute("aria-pressed", "true");
    (row.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");

    await expect
      .poll(() => flux.router.state.location.pathname)
      .toBe(`${local}/workflows/ship-order`);
  });
});
