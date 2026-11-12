import "./styles.css";
import { describe, expect, it } from "vitest";

import {
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentHealthMockHandler,
  getReadEnvironmentPlanMockHandler,
} from "#src/api/generated/api.msw";
import type { AdminWorkflows, EnvironmentPlan } from "#src/api/generated/api.schemas";
import { health, MAIN_API, project, workflows } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

/** What the API of Boutique says of its workflows: one called over HTTP, which wakes the other. */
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
            slug: "fulfill-order",
            name: "Préparer la commande",
            version: 2,
            inRequest: false,
            versions: [
              {
                version: 1,
                trigger: { type: "event", event: "order.created" },
                emits: [],
                waits: [],
              },
              {
                version: 2,
                trigger: { type: "event", event: "order.created" },
                emits: [],
                waits: [],
              },
            ],
          },
          {
            slug: "create-order",
            name: "Créer une commande",
            version: 1,
            inRequest: true,
            versions: [
              {
                version: 1,
                trigger: { type: "http", method: "POST", path: "/orders" },
                emits: ["order.created"],
                waits: [],
              },
            ],
          },
        ],
        events: [{ name: "order.created", label: null }],
      },
    },
  ],
};

/** What the database says: fulfill-order failed lately, a workflow no description claims. */
const read: AdminWorkflows = {
  workflows: [
    {
      ...workflows.workflows[0]!,
      slug: "fulfill-order",
      recent: { hours: 24, since: null, runs: 767, failed: 192 },
      lastFailedAt: "2026-11-10T09:00:00.000Z",
    },
    {
      ...workflows.workflows[0]!,
      slug: "old-sync",
      name: "Ancienne synchro",
      enabled: false,
      recent: { hours: 24, since: null, runs: 0, failed: 0 },
    },
  ],
};

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getReadEnvironmentPlanMockHandler(plan),
  getListEnvironmentWorkflowsMockHandler(read),
);

const page = "/projects/boutique/environments/local/workflows";

describe("the workflows of an environment", () => {
  it("groups them by application, in the order of the chain, each trigger in words", async () => {
    const screen = await renderApp(page);
    const table = screen.getByRole("table", { name: "Workflows" });

    await expect.element(table.getByText("Appel HTTP POST /orders")).toBeVisible();
    const rows = table
      .getByRole("rowheader")
      .elements()
      .map((cell) => cell.textContent);
    expect(rows).toEqual([
      "create-orderCréer une commande",
      "fulfill-orderPréparer la commande",
      "old-syncAncienne synchro",
    ]);
    await expect.element(table.getByText("Événement order.created")).toBeVisible();
    await expect.element(table.getByText("Hors des applications déclarées")).toBeVisible();
    // A workflow run in the request it answers has no runs of its own to count.
    await expect.element(table.getByText("dans la requête")).toBeVisible();
  });

  it("files the workflows of an application by module, each under its path, the root first", async () => {
    worker.use(
      getReadEnvironmentPlanMockHandler({
        applications: plan.applications.map((application) => ({
          ...application,
          plan: application.plan && {
            ...application.plan,
            workflows: application.plan.workflows.map((workflow) =>
              workflow.slug === "fulfill-order"
                ? { ...workflow, module: "orders/shipping" }
                : workflow,
            ),
          },
        })),
      }),
    );
    const screen = await renderApp(page);
    const table = screen.getByRole("table", { name: "Workflows" });

    await expect.element(table.getByText("orders/shipping", { exact: true })).toBeVisible();
    // Under the head of its application, a line of the name of each module.
    const order = [...table.element().querySelectorAll("th[scope=colgroup]")]
      .map((cell) => cell.textContent)
      .filter((text) => text === "racine" || text === "orders/shipping");
    expect(order).toEqual(["racine", "orders/shipping"]);
  });

  it("leads from its counts to its runs, all or failed", async () => {
    const screen = await renderApp(page);

    await expect
      .element(screen.getByRole("link", { name: "767 runs de fulfill-order en 24 h" }))
      .toHaveAttribute("href", "/projects/boutique/environments/local/runs?workflow=fulfill-order");
    await expect
      .element(screen.getByRole("link", { name: "192 échecs de fulfill-order en 24 h" }))
      .toHaveAttribute(
        "href",
        "/projects/boutique/environments/local/runs?workflow=fulfill-order&status=failed",
      );
  });

  it("counts each filter on the whole list, and keeps what it asks for", async () => {
    const screen = await renderApp(page);
    const filters = screen.getByRole("group", { name: "Quels workflows" });

    await expect.element(filters.getByRole("button", { name: "Tous 3" })).toBeVisible();
    await expect.element(filters.getByRole("button", { name: "Avec des échecs 1" })).toBeVisible();
    await expect.element(filters.getByRole("button", { name: "Désactivés 1" })).toBeVisible();
    await filters.getByRole("button", { name: "Avec des échecs 1" }).click();

    await expect.poll(() => screen.router.state.location.search).toEqual({ show: "failing" });
    const table = screen.getByRole("table", { name: "Workflows" });
    expect(
      table
        .getByRole("rowheader")
        .elements()
        .map((cell) => cell.textContent),
    ).toEqual(["fulfill-orderPréparer la commande"]);
  });

  it("finds a workflow by its words", async () => {
    const screen = await renderApp(`${page}?q=synchro`);

    const table = screen.getByRole("table", { name: "Workflows" });
    await expect.element(table.getByText("old-sync")).toBeVisible();
    expect(table.getByRole("rowheader").elements()).toHaveLength(1);
  });

  it("says a workflow late, and since when it should have resumed", async () => {
    worker.use(
      getReadEnvironmentHealthMockHandler({
        ...health,
        environment: {
          ...(health.environment as Extract<typeof health.environment, { state: "up" }>),
          overdue: {
            runs: 1,
            oldest: "2026-11-10T08:00:00.000Z",
            workflows: [{ slug: "fulfill-order", runs: 1, oldest: "2026-11-10T08:00:00.000Z" }],
          },
        },
      }),
    );
    const screen = await renderApp(`${page}?show=late`);
    const table = screen.getByRole("table", { name: "Workflows" });

    await expect.element(table.getByText("En retard")).toBeVisible();
    await expect.element(table.getByText(/^aurait dû reprendre/)).toBeVisible();
    expect(table.getByRole("rowheader").elements()).toHaveLength(1);
  });

  it("lists the workflows of the database in one group where no API describes them", async () => {
    worker.use(getReadEnvironmentPlanMockHandler({ applications: [] }));
    const screen = await renderApp(page);

    await expect.element(screen.getByText(/ne décrivent pas leurs workflows/)).toBeVisible();
    const table = screen.getByRole("table", { name: "Workflows" });
    await expect.element(table.getByText("fulfill-order")).toBeVisible();
    expect(table.getByText("Hors des applications déclarées").elements()).toEqual([]);
  });
});
