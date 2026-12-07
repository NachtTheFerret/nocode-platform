import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";
import { page as browser, userEvent } from "vitest/browser";

import {
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentHealthMockHandler,
  getReadEnvironmentPlanMockHandler,
} from "#src/api/generated/api.msw";
import type { AdminWorkflows, EnvironmentPlan } from "#src/api/generated/api.schemas";
import { POLL_MS } from "#src/lib/polling";
import { health, MAIN_API, project, workflows } from "#src/test-fixtures";
import { mockApi, pollingClock, renderApp } from "#src/testing";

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

  it("shows what each did in 24 h as two pills of their colours, and when it last failed", async () => {
    const screen = await renderApp(page);
    const table = screen.getByRole("table", { name: "Workflows" });
    const runs = table.getByRole("link", { name: "767 runs de fulfill-order en 24 h" });
    const failed = table.getByRole("link", { name: "192 échecs de fulfill-order en 24 h" });

    await expect.element(runs).toHaveTextContent("767 runs");
    await expect.element(failed).toHaveTextContent("192 échecs");
    const background = (pill: Element) => getComputedStyle(pill).backgroundColor;
    expect(background(runs.element())).not.toBe("rgba(0, 0, 0, 0)");
    expect(background(failed.element())).not.toBe("rgba(0, 0, 0, 0)");
    expect(background(failed.element())).not.toBe(background(runs.element()));
    const cell = failed.element().closest("td")!;
    expect(cell.textContent).toMatch(/dernier /);
    // No chart: the statistics of the admin API do not count them hour by hour yet.
    expect(cell.querySelector("svg, canvas")).toBeNull();
    // A workflow that did not fail says so, with no link to no runs.
    await expect.element(table.getByText("0 échec", { exact: true })).toBeVisible();
    expect(table.getByRole("link", { name: /échecs? de old-sync/ }).elements()).toEqual([]);
  });

  it("names the other versions of a workflow under its +1", async () => {
    const screen = await renderApp(page);
    const more = screen
      .getByRole("row")
      .filter({ hasText: "fulfill-order" })
      .getByTitle("Autres versions : v1");

    await expect.element(more).toBeVisible();
    // The sign for the eye, the versions for a screen reader.
    expect(more.element().textContent).toBe("+1 (autres versions : v1)");
  });

  it("opens each workflow in the editor, on the branch its environment runs", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            environments: project.environments.map((environment) =>
              environment.slug === "local" ? { ...environment, branch: "release" } : environment,
            ),
          },
        ],
      }),
    );
    const screen = await renderApp(page);

    await expect
      .element(screen.getByRole("link", { name: "Ouvrir fulfill-order dans l'éditeur" }))
      .toHaveAttribute("href", "/projects/boutique/editor?branch=release&workflow=fulfill-order");
  });

  it("gives a phone a card a workflow, its pills and its editor in it", async () => {
    await browser.viewport(390, 844);
    onTestFinished(() => browser.viewport(1280, 800));
    const screen = await renderApp(page);
    const card = screen.getByRole("listitem").filter({ hasText: "fulfill-order" });

    await expect
      .element(card.getByRole("link", { name: "192 échecs de fulfill-order en 24 h" }))
      .toBeVisible();
    await expect
      .element(card.getByRole("link", { name: "Ouvrir fulfill-order dans l'éditeur" }))
      .toHaveAttribute("href", "/projects/boutique/editor?workflow=fulfill-order");
    expect(screen.getByRole("table", { name: "Workflows" }).elements()).toEqual([]);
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

  it("heads the page as the runs do: the heading and the bar on a line, nothing under the heading", async () => {
    const screen = await renderApp(page);
    const heading = screen.getByRole("heading", { name: "Workflows", level: 1 });
    await expect.element(screen.getByRole("table", { name: "Workflows" })).toBeVisible();
    const field = screen
      .getByRole("combobox", { name: "Chercher un workflow" })
      .element()
      .closest("[data-slot=query-field]")!;

    expect(
      Math.abs(heading.element().getBoundingClientRect().top - field.getBoundingClientRect().top),
    ).toBeLessThan(8);
    expect(screen.getByText(/ · lu /).elements()).toEqual([]);
    // The menus of the conditions under them, on a line of their own, as tall as each other.
    const filters = screen.getByRole("group", { name: "Quels workflows" }).element();
    const select = screen.getByRole("combobox", { name: "Application" }).element();
    expect(filters.getBoundingClientRect().top).toBeGreaterThan(
      field.getBoundingClientRect().bottom,
    );
    expect(filters.getBoundingClientRect().height).toBeCloseTo(
      select.getBoundingClientRect().height,
      0,
    );
    expect(filters.getBoundingClientRect().top).toBeCloseTo(select.getBoundingClientRect().top, 0);
  });

  it("shows the application and the state of the address as chips of the bar, as its menus do", async () => {
    const screen = await renderApp(`${page}?app=api&show=failing&q=commande`);
    const bar = screen.getByRole("combobox", { name: "Chercher un workflow" });

    await expect.element(bar).toHaveValue("commande");
    const chips = screen.getByRole("list", { name: "Conditions" }).getByRole("listitem");
    await expect.element(chips.nth(0)).toHaveTextContent("application:api");
    await expect.element(chips.nth(1)).toHaveTextContent("état:avec-échecs");
    await expect.element(screen.getByRole("combobox", { name: "Application" })).toHaveValue("api");
    await expect
      .element(screen.getByRole("button", { name: /^Avec des échecs/ }))
      .toHaveAttribute("aria-pressed", "true");
  });

  it("applies a state chosen in the bar at once, and its filter follows", async () => {
    const screen = await renderApp(page);
    const bar = screen.getByRole("combobox", { name: "Chercher un workflow" });

    await bar.fill("état:dés");
    await screen.getByRole("option", { name: "désactivé" }).click();

    await expect.poll(() => screen.router.state.location.search).toEqual({ show: "disabled" });
    await expect
      .element(screen.getByRole("list", { name: "Conditions" }))
      .toHaveTextContent("état:désactivé");
    await expect
      .element(screen.getByRole("button", { name: /^Désactivés/ }))
      .toHaveAttribute("aria-pressed", "true");
    await expect.element(bar).toHaveValue("");
  });

  it("proposes the applications that have workflows after application:, by their identifier", async () => {
    const screen = await renderApp(page);

    await screen.getByRole("combobox", { name: "Chercher un workflow" }).fill("application:");

    const propositions = screen.getByRole("listbox", { name: "Propositions" });
    await expect.element(propositions.getByRole("option", { name: "api" })).toBeVisible();
    expect(propositions.getByRole("option").elements()).toHaveLength(1);
  });

  it("takes a condition away with the × of its chip, its menu with it", async () => {
    const screen = await renderApp(`${page}?app=api&show=disabled`);

    await screen.getByRole("button", { name: "Retirer application:api" }).click();

    await expect.poll(() => screen.router.state.location.search).toEqual({ show: "disabled" });
    await expect.element(screen.getByRole("combobox", { name: "Application" })).toHaveValue("");
  });

  it("says a state it does not know, on Enter, and keeps the rest", async () => {
    const screen = await renderApp(page);

    await screen
      .getByRole("combobox", { name: "Chercher un workflow" })
      .fill("état:vert application:api");
    await userEvent.keyboard("{Enter}");

    await expect
      .element(screen.getByRole("alert").getByText(/« vert » : un état parmi avec-échecs/))
      .toBeVisible();
    await expect.poll(() => screen.router.state.location.search).toEqual({ app: "api" });
  });

  it("names each workflow by a link in the blue of a chosen row, underlined under the pointer", async () => {
    const screen = await renderApp(page);
    const link = screen
      .getByRole("table", { name: "Workflows" })
      .getByRole("link", { name: "fulfill-order" });
    await expect.element(link).toBeVisible();
    const probe = document.createElement("span");
    probe.style.color = "var(--selected-border)";
    document.body.append(probe);
    const blue = getComputedStyle(probe).color;
    probe.remove();

    expect(getComputedStyle(link.element()).color).toBe(blue);
    expect(getComputedStyle(link.element()).textDecorationLine).toBe("none");
    await link.hover();
    expect(getComputedStyle(link.element()).textDecorationLine).toContain("underline");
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

  it("keeps the caret where the words are typed", async () => {
    const screen = await renderApp(`${page}?q=sync`);
    const field = screen.getByRole("combobox", { name: "Chercher un workflow" });
    await expect.element(field).toHaveValue("sync");

    const input = field.element() as HTMLInputElement;
    input.focus();
    input.setSelectionRange(0, 0);
    await userEvent.keyboard("old-");

    await expect.element(field).toHaveValue("old-sync");
    expect(input.selectionStart).toBe(4);
    await expect.poll(() => screen.router.state.location.search).toEqual({ q: "old-sync" });
    const table = screen.getByRole("table", { name: "Workflows" });
    await expect.element(table.getByText("old-sync")).toBeVisible();
  });

  it("says the words of the address when they change outside the field", async () => {
    const screen = await renderApp(`${page}?q=sync`);
    const field = screen.getByRole("combobox", { name: "Chercher un workflow" });
    await expect.element(field).toHaveValue("sync");

    await screen.router.navigate({
      to: "/projects/$project/environments/$environment/workflows",
      params: { project: "boutique", environment: "local" },
      search: { q: "fulfill" },
    });

    await expect.element(field).toHaveValue("fulfill");
    const table = screen.getByRole("table", { name: "Workflows" });
    await expect.element(table.getByText("fulfill-order")).toBeVisible();
  });

  it("shows an application of the address that none holds, and lets it go", async () => {
    const screen = await renderApp(`${page}?app=nowhere`);
    const select = screen.getByRole("combobox", { name: "Application" });

    await expect.element(select).toHaveValue("nowhere");
    await expect.element(select.getByRole("option", { name: /^nowhere/ })).toBeInTheDocument();
    await expect.element(screen.getByText("Aucun workflow ne répond à ces filtres.")).toBeVisible();
    await select.selectOptions("Toutes les applications");

    await expect.poll(() => screen.router.state.location.search).toEqual({});
    const table = screen.getByRole("table", { name: "Workflows" });
    await expect.element(table.getByText("fulfill-order")).toBeVisible();
  });

  it("lets an application of the address go where no API describes its workflows", async () => {
    worker.use(getReadEnvironmentPlanMockHandler({ applications: [] }));
    const screen = await renderApp(`${page}?app=api`);
    const select = screen.getByRole("combobox", { name: "Application" });

    await expect.element(select).toHaveValue("api");
    await select.selectOptions("Toutes les applications");

    await expect.poll(() => screen.router.state.location.search).toEqual({});
    await expect
      .element(screen.getByRole("table", { name: "Workflows" }).getByText("fulfill-order"))
      .toBeVisible();
  });

  it("says the descriptions of the APIs could not be read, and lists the workflows of the database", async () => {
    let failing = true;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/plan", () =>
        failing
          ? HttpResponse.json({ statusCode: 500, message: "Internal" }, { status: 500 })
          : HttpResponse.json(plan),
      ),
    );
    const screen = await renderApp(page);
    const alert = screen.getByRole("main").getByRole("alert");

    await expect.element(alert).toMatchTextContent(/descriptions des API n'ont pas pu se lire/);
    expect(screen.getByText(/régénérez le projet/).elements()).toEqual([]);
    const table = screen.getByRole("table", { name: "Workflows" });
    await expect.element(table.getByText("old-sync")).toBeVisible();
    // What the database says of their trigger is shown, without the detail a description gives.
    await expect.element(alert).toMatchTextContent(/et leur déclencheur sans son détail/);
    await expect
      .element(
        table.getByRole("row", { name: /fulfill-order/ }).getByText("Événement", { exact: true }),
      )
      .toBeVisible();

    failing = false;
    await alert.getByRole("button", { name: "Réessayer" }).click();
    await expect.element(table.getByText("Appel HTTP POST /orders")).toBeVisible();
    await expect.element(alert).not.toBeInTheDocument();
  });

  it("keeps its workflows when a later check of the environment fails, and says so", async () => {
    let checks = 0;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/health", () => {
        checks += 1;
        return checks === 1
          ? HttpResponse.json(health)
          : HttpResponse.json({ statusCode: 500, message: "Internal" }, { status: 500 });
      }),
    );
    const clock = pollingClock();
    const screen = await renderApp(page);
    const table = screen.getByRole("table", { name: "Workflows" });
    await expect.element(table.getByText("fulfill-order")).toBeVisible();

    clock.advance(POLL_MS.environment);

    await expect
      .element(screen.getByText(/^L'état de l'environnement n'a pas pu être relu/))
      .toBeVisible();
    await expect.element(table.getByText("fulfill-order")).toBeVisible();
    expect(screen.getByRole("main").getByRole("alert").elements()).toEqual([]);
  });
});
