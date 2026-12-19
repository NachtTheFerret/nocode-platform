import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";
import { page as browser } from "vitest/browser";

import { getReadDevQueryKey } from "#src/api/generated/api";
import {
  getListProjectsMockHandler,
  getReadEnvironmentPlanMockHandler,
} from "#src/api/generated/api.msw";
import type {
  DevState,
  EnvironmentPlan,
  EnvironmentPlanApplicationsItemPlanWorkflowsItem,
  EnvironmentPlanApplicationsItemPlanWorkflowsItemVersionsItemTrigger,
  Project,
} from "#src/api/generated/api.schemas";
import { LOCAL, MAIN_API, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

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

/** A workflow of a description, at its version 1. */
const workflow = (
  slug: string,
  trigger: EnvironmentPlanApplicationsItemPlanWorkflowsItemVersionsItemTrigger,
  emits: string[],
  waits: string[],
): EnvironmentPlanApplicationsItemPlanWorkflowsItem => ({
  slug,
  name: slug,
  version: 1,
  inRequest: trigger.type === "http",
  versions: [{ version: 1, trigger, emits, waits }],
});

/**
 * An order paid in the API starts ship-order in Expéditions, which waits for its delivery;
 * order.refunded is declared, and nothing uses it yet.
 */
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
          workflow(
            "pay-order",
            { type: "http", method: "POST", path: "/orders/{id}/pay" },
            ["order.paid"],
            [],
          ),
        ],
        events: [
          { name: "order.paid", label: "Une commande est payée" },
          { name: "order.refunded", label: null },
        ],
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
          workflow("ship-order", { type: "event", event: "order.paid" }, [], ["order.delivered"]),
        ],
        events: [],
      },
    },
  ],
};

const worker = mockApi(
  getListProjectsMockHandler({ projects: [boutique] }),
  getReadEnvironmentPlanMockHandler(plan),
);

const events = "/projects/boutique/environments/local/events";

describe("the events of an environment", () => {
  it("gives each event a row: what emits it, what it starts, what waits for it", async () => {
    const screen = await renderApp(events);
    const table = screen.getByRole("table", { name: "Événements" });

    await expect.element(screen.getByText("3 événements")).toBeVisible();
    const rows = table.getByRole("row");
    // The header, then the events by name.
    await expect.poll(() => rows.elements().length).toBe(4);
    expect(rows.elements().map((row) => row.textContent)).toEqual([
      "ÉvénementÉmis parLanceAttendu par",
      "order.delivered—Aucun workflow ne l'émet—Ne lance aucun workflowship-orderExpéditions",
      "order.paidUne commande est payéepay-orderAPI principaleship-orderExpéditions—Aucun workflow ne l'attend",
      "order.refunded—Aucun workflow ne l'émet—Ne lance aucun workflow—Aucun workflow ne l'attend",
    ]);
    // Each workflow leads to its page.
    await expect
      .element(table.getByRole("link", { name: "pay-order" }))
      .toHaveAttribute("href", "/projects/boutique/environments/local/workflows/pay-order");
  });

  it("names no application when one API alone is deployed", async () => {
    worker.use(getListProjectsMockHandler({ projects: [project] }));
    worker.use(getReadEnvironmentPlanMockHandler({ applications: [plan.applications[0]!] }));
    const screen = await renderApp(events);
    const table = screen.getByRole("table", { name: "Événements" });

    await expect.element(table.getByRole("link", { name: "pay-order" })).toBeVisible();
    await expect.element(table.getByText("API principale")).not.toBeInTheDocument();
  });

  it("says which API could not describe itself, its events missing", async () => {
    worker.use(
      getReadEnvironmentPlanMockHandler({
        applications: [
          plan.applications[0]!,
          {
            applicationId: SHIPPING,
            source: "none",
            readAt: null,
            plan: null,
            problem: "unreachable",
          },
        ],
      }),
    );
    const screen = await renderApp(events);

    await expect
      .element(
        screen.getByText(
          "La description de Expéditions n'a pas pu se lire : ses événements manquent.",
        ),
      )
      .toBeVisible();
    await expect.element(screen.getByText("2 événements")).toBeVisible();
  });

  it("says when there is no event, and when no API is deployed", async () => {
    worker.use(
      getReadEnvironmentPlanMockHandler({
        applications: [
          {
            ...plan.applications[0]!,
            plan: { ...plan.applications[0]!.plan!, workflows: [], events: [] },
          },
        ],
      }),
    );
    let screen = await renderApp(events);
    await expect
      .element(
        screen.getByText(
          "Aucun événement : les workflows de Local n'en émettent ni n'en attendent, et aucune API n'en déclare.",
        ),
      )
      .toBeVisible();
    await screen.unmount();

    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            environments: project.environments.map((environment) => ({
              ...environment,
              deployments: [],
            })),
          },
        ],
      }),
    );
    screen = await renderApp(events);
    await expect.element(screen.getByText("Aucune API n'est déployée dans Local.")).toBeVisible();
  });

  it("says when the descriptions cannot be read, and reads them again on demand", async () => {
    let down = true;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/plan", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json(plan),
      ),
    );
    const screen = await renderApp(events);

    await expect
      .element(screen.getByText("Les descriptions des API n'ont pas pu se lire."))
      .toBeVisible();
    down = false;
    await screen.getByRole("button", { name: "Réessayer" }).click();
    await expect.element(screen.getByRole("table", { name: "Événements" })).toBeVisible();
  });

  // The page kept the events of before a deploy until it was reloaded (#456).
  it("reads the events of Dev again as soon as Dev runs another commit", async () => {
    const DEV = "0198f0b2-0000-7000-8000-0000000000d1";
    const withDev: Project = {
      ...boutique,
      environments: [
        ...boutique.environments,
        {
          ...boutique.environments.find((environment) => environment.id === LOCAL)!,
          id: DEV,
          slug: "dev",
          name: "Dev",
          branch: "dev",
          deployedByTool: true,
        },
      ],
    };
    const devState = (commit: string): DevState => ({
      branch: "dev",
      head: commit,
      commit,
      deployedAt: "2026-11-15T09:00:00.000Z",
      job: null,
      applications: [],
    });
    let deployed = false;
    const [api, shipping] = plan.applications;
    worker.use(
      getListProjectsMockHandler({ projects: [withDev] }),
      http.get("*/projects/:projectId/environments/:environmentId/dev", () =>
        HttpResponse.json(devState((deployed ? "b" : "a").repeat(40))),
      ),
      http.get("*/projects/:projectId/environments/:environmentId/plan", () =>
        HttpResponse.json(
          deployed
            ? {
                applications: [
                  {
                    ...api!,
                    plan: {
                      ...api!.plan!,
                      events: [...api!.plan!.events, { name: "order.cancelled", label: null }],
                    },
                  },
                  shipping!,
                ],
              }
            : plan,
        ),
      ),
    );
    const screen = await renderApp("/projects/boutique/environments/dev/events");
    const table = screen.getByRole("table", { name: "Événements" });
    await expect.element(table.getByText("order.refunded")).toBeVisible();
    expect(table.getByText("order.cancelled").elements()).toEqual([]);

    // Dev deploys another commit: its next read, as it comes every few seconds, finds it.
    deployed = true;
    await screen.queryClient.invalidateQueries({ queryKey: getReadDevQueryKey(withDev.id, DEV) });
    await expect.element(table.getByText("order.cancelled")).toBeVisible();
  });

  it("shows a card per event on a phone", async () => {
    await browser.viewport(390, 844);
    onTestFinished(() => browser.viewport(1280, 800));
    const screen = await renderApp(events);
    const cards = screen.getByRole("list", { name: "Événements" });

    await expect
      .element(cards.getByRole("listitem", { name: "order.paid" }))
      .toMatchTextContent(
        /order\.paid.*Une commande est payée.*Émis par.*pay-order.*Lance.*ship-order.*Attendu par/,
      );
    await expect.element(screen.getByRole("table", { name: "Événements" })).not.toBeInTheDocument();
  });
});
