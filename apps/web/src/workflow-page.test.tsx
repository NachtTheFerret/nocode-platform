import { said } from "@repo/element-index/say";

import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";

import { getReadApplicationRoutesQueryKey } from "#src/api/generated/api";
import {
  getReadApplicationRoutesMockHandler,
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentHealthMockHandler,
  getReadEnvironmentPlanMockHandler,
} from "#src/api/generated/api.msw";
import type { EnvironmentPlan, Project } from "#src/api/generated/api.schemas";
import { POLL_MS } from "#src/lib/polling";
import {
  apiRoutes,
  health,
  LOCAL,
  localRepository,
  MAIN_API,
  PROJECT,
  project,
  runs,
  workflows,
} from "#src/test-fixtures";
import { mockApi, pollingClock, renderApp } from "#src/testing";

const SHIPPING = "0198f0b2-0000-7000-8000-0000000000c9";
const healthPath = "*/projects/:projectId/environments/:environmentId/health";
const routesPath =
  "*/projects/:projectId/environments/:environmentId/applications/:applicationId/routes";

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

  it("says the state of each version and its runs not finished, from revision 14 (ADR 0022)", async () => {
    const ship = workflows.workflows.find((workflow) => workflow.slug === "ship-order")!;
    worker.use(
      getListEnvironmentWorkflowsMockHandler({
        ...workflows,
        workflows: [
          {
            ...ship,
            currentVersion: 3,
            versions: [
              { version: 1, status: "retired", trigger: "event", createdAt: null, unfinished: 0 },
              { version: 2, status: "draining", trigger: "event", createdAt: null, unfinished: 2 },
              { version: 3, status: "active", trigger: "event", createdAt: null, unfinished: 1 },
            ],
          },
        ],
      }),
    );
    const screen = await renderApp(`${local}/workflows/ship-order?tab=versions`);

    const table = screen.getByRole("region", { name: "Ses versions" });
    await expect.element(table.getByRole("cell", { name: "v3" })).toBeVisible();
    const rows = [...table.element().querySelectorAll("tbody tr")].map((row) =>
      [...row.querySelectorAll("td")].slice(0, 3).map((cell) => cell.textContent),
    );
    expect(rows).toEqual([
      ["v3", "courante", "1"],
      ["v2", "en vidage", "2"],
      ["v1", "retirée", "0"],
    ]);
  });

  // « v1 · retirée · 4 pas finis », without a colour nor a word of what it means (test of
  // 2026-12-15, K22).
  it("warns of the runs whose version has no code any more, and offers it back (K22)", async () => {
    const ship = workflows.workflows.find((workflow) => workflow.slug === "ship-order")!;
    worker.use(
      getListEnvironmentWorkflowsMockHandler({
        ...workflows,
        workflows: [
          {
            ...ship,
            currentVersion: 3,
            versions: [
              { version: 1, status: "retired", trigger: "event", createdAt: null, unfinished: 4 },
              { version: 2, status: "retired", trigger: "event", createdAt: null, unfinished: 0 },
              { version: 3, status: "active", trigger: "event", createdAt: null, unfinished: 1 },
            ],
          },
        ],
      }),
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(localRepository)),
      http.get("*/projects/:projectId/repository/version-source", () =>
        HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 }),
      ),
    );
    const screen = await renderApp(`${local}/workflows/ship-order?tab=versions`);
    await expect
      .element(
        screen.getByText(
          "Le code de la v1 n'est plus dans Local : 4 runs pas finis ne peuvent plus avancer.",
        ),
      )
      .toBeVisible();
    expect(screen.getByText(/^Le code de la v[23] n'est plus/).elements()).toEqual([]);
    await screen.getByRole("button", { name: "Restaurer le code de la v1" }).click();
    await expect
      .element(screen.getByRole("alert").filter({ hasText: "Aucun commit" }))
      .toHaveTextContent(
        "Aucun commit de main ne garde la version 1 de ship-order : annulez les runs.",
      );
  });

  it("says the commit that created each version and why, from the history of its branch (ADR 0022)", async () => {
    const ship = workflows.workflows.find((workflow) => workflow.slug === "ship-order")!;
    let asked: URLSearchParams | undefined;
    worker.use(
      getListEnvironmentWorkflowsMockHandler({
        ...workflows,
        workflows: [
          {
            ...ship,
            currentVersion: 2,
            versions: [
              { version: 1, status: "draining", trigger: "event", createdAt: null, unfinished: 1 },
              { version: 2, status: "active", trigger: "event", createdAt: null, unfinished: 0 },
            ],
          },
        ],
      }),
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(localRepository)),
      http.get("*/projects/:projectId/repository/version-history", ({ request }) => {
        asked = new URL(request.url).searchParams;
        return HttpResponse.json({
          branch: "main",
          head: "f".repeat(40),
          path: "apps/api/src/orders/ship-order.workflow.ts",
          versions: [
            {
              version: 2,
              commit: "abc1234".padEnd(40, "0"),
              at: "2026-12-14T10:00:00.000Z",
              reasons: [
                said("change.step.removed", { name: "label" }),
                said("change.step.removed", { name: "notify" }),
              ],
            },
            {
              version: 1,
              commit: "9f8e7d6".padEnd(40, "0"),
              at: "2026-12-10T10:00:00.000Z",
              reasons: null,
            },
          ],
          complete: true,
        });
      }),
    );
    const screen = await renderApp(`${local}/workflows/ship-order?tab=versions`);

    await expect
      .element(screen.getByTitle("Version courante, et le commit qui l'a créée"))
      .toHaveTextContent("v2 · abc1234");
    const table = screen.getByRole("region", { name: "Ses versions" });
    await expect.element(table.getByText("abc1234")).toBeVisible();
    const rows = [...table.element().querySelectorAll("tbody tr")].map((row) =>
      [...row.querySelectorAll("td")].slice(3, 5).map((cell) => cell.textContent),
    );
    expect(rows).toEqual([
      ["Étape label supprimée, étape notify supprimée", expect.stringMatching(/^abc1234 · /)],
      ["Première version", expect.stringMatching(/^9f8e7d6 · /)],
    ]);
    await expect
      .element(screen.getByRole("link", { name: "Comment marchent les versions" }))
      .toHaveAttribute("href", "/help/versions");
    // The branch the environment deploys: Local names none, so the default branch.
    expect(Object.fromEntries(asked!)).toEqual({ branch: "main", slug: "ship-order" });
  });

  it("keeps the number alone where the history of its branch cannot be read", async () => {
    let asked = 0;
    worker.use(
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(localRepository)),
      http.get("*/projects/:projectId/repository/version-history", () => {
        asked += 1;
        return HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 });
      }),
    );
    const screen = await renderApp(`${local}/workflows/ship-order?tab=versions`);
    const version = screen.getByTitle("Version courante, et le commit qui l'a créée");

    await expect.poll(() => asked).toBeGreaterThan(0);
    await expect.element(version).toBeVisible();
    await expect.poll(() => version.element().textContent).toMatch(/^v\d+$/);
    await expect.element(screen.getByRole("region", { name: "Ses versions" })).toBeVisible();
  });

  // Dev › Workflows › saisir-des-heures said what starts it, not its steps, and nothing led to its
  // test but the editor's « Tester » (test of 2026-12-13, J19).
  describe("its steps and its test (J19)", () => {
    const SHIP_ORDER = "apps/shipping/src/ship-order.workflow.ts";
    const code = `import { Step } from "@repo/workflow";

import { Workflow } from "#src/workflows/workflow.decorator";

@Workflow({ slug: "ship-order", trigger: { type: "event", event: "order.paid" } })
export class ShipOrderWorkflow {
  async run() {
    await this.label();
    await this.notify();
  }

  @Step()
  async label() {
    return "label";
  }

  @Step()
  async notify() {
    return "sent";
  }
}
`;
    /** Boutique, its Local on `main`; deployed by the tool, as Dev is, or as Staging is. */
    const withLocal = (local: Partial<Project["environments"][number]>): Project => ({
      ...boutique,
      environments: boutique.environments.map((environment) =>
        environment.slug === "local" ? { ...environment, branch: "main", ...local } : environment,
      ),
    });
    const branches: string[] = [];
    const serve = (served: Project) =>
      worker.use(
        getListProjectsMockHandler({ projects: [served] }),
        http.get("*/projects/:projectId/repository", () => HttpResponse.json(localRepository)),
        http.get("*/projects/:projectId/repository/index", ({ request }) => {
          const branch = new URL(request.url).searchParams.get("branch")!;
          branches.push(branch);
          return HttpResponse.json({
            branch,
            head: "a".repeat(40),
            truncated: false,
            problems: [],
            elements: [
              {
                kind: "workflow",
                path: SHIP_ORDER,
                at: { from: 0, to: 0, line: 5, endLine: 21 },
                declaredAs: "ShipOrderWorkflow",
                slug: "ship-order",
                name: "Expédier la commande",
                version: 1,
                trigger: { type: "event", event: "order.paid" },
                emits: [],
                waits: [],
              },
            ],
          });
        }),
        http.get("*/projects/:projectId/repository/file", ({ request }) =>
          HttpResponse.json({
            branch: new URL(request.url).searchParams.get("branch"),
            path: SHIP_ORDER,
            sha: "b".repeat(40),
            commit: "a".repeat(40),
            size: code.length,
            encoding: "utf-8",
            content: code,
          }),
        ),
      );

    it("shows its organigramme as the branch of the environment has it, read only, each step opening the editor at its line (ADR 0020)", async () => {
      branches.length = 0;
      serve(withLocal({}));
      const screen = await renderApp(`${local}/workflows/ship-order`);

      const does = screen.getByRole("region", { name: "Ce qu'il fait" });
      const chart = does.getByRole("group", { name: "Organigramme de ship-order" });
      await expect.element(chart.getByRole("button", { name: /^label/ })).toBeVisible();
      await expect.element(does.getByText("Lecture seule : code déployé.")).toBeVisible();
      // Read only: no « + » to add a part.
      expect(chart.getByRole("button", { name: /^Ajouter une partie/ }).elements()).toEqual([]);

      await chart.getByRole("button", { name: /^notify/ }).click();
      await expect
        .poll(() => screen.router.state.location.pathname)
        .toBe("/projects/boutique/editor");
      expect(screen.router.state.location.search).toEqual({
        branch: "main",
        path: SHIP_ORDER,
        line: 9,
      });
    });

    it("lists its steps as a pile when asked, each opening the editor at its line", async () => {
      branches.length = 0;
      serve(withLocal({}));
      const screen = await renderApp(`${local}/workflows/ship-order`);

      const does = screen.getByRole("region", { name: "Ce qu'il fait" });
      await does.getByRole("button", { name: "Pile", exact: true }).click();
      const steps = does.getByRole("list", { name: "Étapes de ship-order" });
      await expect.element(steps.getByRole("button", { name: /^label/ })).toBeVisible();
      await expect.element(steps.getByRole("button", { name: /^notify/ })).toBeVisible();
      expect(branches.every((branch) => branch === "main")).toBe(true);

      await steps.getByRole("button", { name: /^notify/ }).click();
      await expect
        .poll(() => screen.router.state.location.pathname)
        .toBe("/projects/boutique/editor");
      expect(screen.router.state.location.search).toEqual({
        branch: "main",
        path: SHIP_ORDER,
        line: 9,
      });
    });

    it("leads to its test in the editor where the environment has a test mode, and not elsewhere", async () => {
      serve(withLocal({ deployedByTool: true }));
      const screen = await renderApp(`${local}/workflows/ship-order`);
      await expect
        .element(screen.getByRole("link", { name: "Essayer en mode test" }))
        .toHaveAttribute(
          "href",
          "/projects/boutique/editor?branch=main&workflow=ship-order&test=true",
        );
      await screen.unmount();

      // As Staging: deployed by the developer, it has no test mode.
      serve(withLocal({ deployedByTool: false, protected: true }));
      const staging = await renderApp(`${local}/workflows/ship-order`);
      await expect
        .element(staging.getByRole("link", { name: "Ouvrir dans l'éditeur" }))
        .toBeVisible();
      expect(staging.getByRole("link", { name: "Essayer en mode test" }).elements()).toEqual([]);
    });
  });

  it("hides it from the statistics of the project, and shows it again, as the tool answers (ADR 0022)", async () => {
    const hidden = new Set<string>();
    const writes: string[] = [];
    worker.use(
      http.get("*/projects/:projectId/hidden-stats", () =>
        HttpResponse.json({ workflows: [...hidden].toSorted() }),
      ),
      http.put("*/projects/:projectId/hidden-stats/:workflow", ({ params }) => {
        writes.push(`PUT ${params.workflow as string}`);
        hidden.add(params.workflow as string);
        return HttpResponse.json({ workflows: [...hidden].toSorted() });
      }),
      http.delete("*/projects/:projectId/hidden-stats/:workflow", ({ params }) => {
        writes.push(`DELETE ${params.workflow as string}`);
        hidden.delete(params.workflow as string);
        return HttpResponse.json({ workflows: [...hidden].toSorted() });
      }),
    );
    const screen = await renderApp(`${local}/workflows/ship-order`);
    const setting = screen.getByRole("region", { name: "Statistiques" });
    const toggle = setting.getByRole("switch", { name: "Masquer des statistiques" });
    await expect.element(toggle).not.toBeChecked();
    await expect.element(toggle).toHaveAccessibleDescription(/^Ses runs ne comptent plus/);

    await toggle.click();
    await expect.element(toggle).toBeChecked();
    await toggle.click();
    await expect.element(toggle).not.toBeChecked();
    expect(writes).toEqual(["PUT ship-order", "DELETE ship-order"]);
  });

  it("says a setting of the statistics that could not be saved, and keeps it as it was", async () => {
    worker.use(
      http.put("*/projects/:projectId/hidden-stats/:workflow", () =>
        HttpResponse.json({ message: "down" }, { status: 503 }),
      ),
    );
    const screen = await renderApp(`${local}/workflows/ship-order`);
    const setting = screen.getByRole("region", { name: "Statistiques" });
    const toggle = setting.getByRole("switch", { name: "Masquer des statistiques" });
    await expect.element(toggle).toBeEnabled();

    await toggle.click();
    await expect
      .element(setting.getByRole("alert"))
      .toHaveTextContent("Le réglage n'a pas pu s'enregistrer : réessayez.");
    await expect.element(toggle).not.toBeChecked();
  });

  it("opens the workflow in the editor from its main button, on the branch of the environment", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...boutique,
            environments: boutique.environments.map((environment) =>
              environment.slug === "local" ? { ...environment, branch: "release" } : environment,
            ),
          },
        ],
      }),
    );
    const screen = await renderApp(`${local}/workflows/ship-order`);

    const editor = screen.getByRole("link", { name: "Ouvrir dans l'éditeur" });
    await expect
      .element(editor)
      .toHaveAttribute("href", "/projects/boutique/editor?branch=release&workflow=ship-order");
    // The main action of the page: in the colour of a primary button, beside the heading.
    expect(getComputedStyle(editor.element()).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    const heading = screen.getByRole("heading", { level: 1, name: "ship-order" }).element();
    expect(
      Math.abs(editor.element().getBoundingClientRect().top - heading.getBoundingClientRect().top),
    ).toBeLessThan(8);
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

  it("says its route could not be read, not that the API does not document it, and reads it again on a retry", async () => {
    let failing = true;
    worker.use(
      http.get(routesPath, () =>
        failing
          ? HttpResponse.json({ statusCode: 500, message: "Internal" }, { status: 500 })
          : HttpResponse.json(apiRoutes),
      ),
    );
    const screen = await renderApp(`${local}/workflows/pay-order?tab=documentation`);
    const doc = screen.getByRole("region", { name: "Documentation" });
    const alert = doc.getByRole("alert");

    await expect.element(alert).toMatchTextContent(/Sa route n'a pas pu se lire/);
    await expect.element(doc.getByRole("heading", { level: 3, name: "Payer" })).toBeVisible();
    expect(doc.getByText(/L'API ne documente pas la route/).elements()).toEqual([]);

    failing = false;
    await alert.getByRole("button", { name: "Réessayer" }).click();
    await expect
      .element(doc.getByLabelText("Appel de POST /orders/{id}/pay avec curl"))
      .toBeVisible();
  });

  it("says the API does not document its route when the API is older than the routes", async () => {
    worker.use(
      http.get(routesPath, () =>
        HttpResponse.json(
          { statusCode: 424, problem: "outdated", message: "No routes" },
          { status: 424 },
        ),
      ),
    );
    const screen = await renderApp(`${local}/workflows/pay-order?tab=documentation`);
    const doc = screen.getByRole("region", { name: "Documentation" });

    await expect
      .element(doc.getByText(/^L'API ne documente pas la route POST \/orders\/\{id\}\/pay/))
      .toBeVisible();
    expect(doc.getByRole("alert").elements()).toEqual([]);
  });

  it("keeps its route when it cannot be read again, and says so", async () => {
    let failing = false;
    worker.use(
      http.get(routesPath, () =>
        failing
          ? HttpResponse.json(
              { statusCode: 424, problem: "unreachable", message: "did not answer" },
              { status: 424 },
            )
          : HttpResponse.json(apiRoutes),
      ),
    );
    const screen = await renderApp(`${local}/workflows/pay-order?tab=documentation`);
    const doc = screen.getByRole("region", { name: "Documentation" });
    const curl = doc.getByLabelText("Appel de POST /orders/{id}/pay avec curl");
    await expect.element(curl).toBeVisible();

    failing = true;
    await screen.queryClient.refetchQueries({
      queryKey: getReadApplicationRoutesQueryKey(PROJECT, LOCAL, MAIN_API),
    });

    await expect.element(doc.getByText(/^Sa route n'a pas pu être relue/)).toBeVisible();
    await expect.element(curl).toBeVisible();
    expect(doc.getByRole("alert").elements()).toEqual([]);
    expect(doc.getByText(/L'API ne documente pas la route/).elements()).toEqual([]);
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

  it("says the tool could not check the environment, and reads it again on a retry", async () => {
    let failing = true;
    worker.use(
      http.get(healthPath, () =>
        failing
          ? HttpResponse.json({ statusCode: 500, message: "Internal" }, { status: 500 })
          : HttpResponse.json(health),
      ),
    );
    const screen = await renderApp(`${local}/workflows/fulfill-order`);
    const alert = screen.getByRole("main").getByRole("alert");

    await expect.element(alert).toMatchTextContent(/L'outil n'a pas pu vérifier cet environnement/);
    expect(screen.getByText(/la base ne le connaît pas/).elements()).toEqual([]);

    failing = false;
    await alert.getByRole("button", { name: "Réessayer" }).click();
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "fulfill-order" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("region", { name: "Activité" }).getByText("Lancés en 24 h"))
      .toBeVisible();
  });

  it("says the check failed in the activity of a workflow its description gives", async () => {
    worker.use(
      http.get(healthPath, () =>
        HttpResponse.json({ statusCode: 500, message: "Internal" }, { status: 500 }),
      ),
    );
    const screen = await renderApp(`${local}/workflows/ship-order`);
    const activity = screen.getByRole("region", { name: "Activité" });

    await expect
      .element(activity.getByRole("alert"))
      .toMatchTextContent(/L'outil n'a pas pu vérifier cet environnement/);
    expect(activity.getByText(/Aucune API ne répond/).elements()).toEqual([]);
  });

  it("says the database could not be read where no API answers and no description was kept", async () => {
    worker.use(
      getReadEnvironmentHealthMockHandler({
        ...health,
        applications: [
          { ...health.applications[0]!, state: "unreachable", figures: null },
          { ...health.applications[0]!, applicationId: SHIPPING, state: "unreachable" },
        ],
        environment: { state: "unread", message: "No API answers" },
      }),
      getReadEnvironmentPlanMockHandler({
        applications: [MAIN_API, SHIPPING].map((applicationId) => ({
          applicationId,
          source: "none" as const,
          readAt: null,
          plan: null,
          problem: "unreachable" as const,
        })),
      }),
    );
    const screen = await renderApp(`${local}/workflows/ship-order`);

    await expect
      .element(screen.getByRole("main").getByRole("alert"))
      .toMatchTextContent(/Aucune API ne répond dans Local : sa base ne se lit pas/);
    expect(screen.getByText(/la base ne le connaît pas/).elements()).toEqual([]);
  });

  it("says the workflows of the database could not be read, not that it knows none", async () => {
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/workflows", () =>
        HttpResponse.json({ statusCode: 500, message: "Internal" }, { status: 500 }),
      ),
    );
    const screen = await renderApp(`${local}/workflows/fulfill-order`);

    await expect
      .element(screen.getByRole("main").getByRole("alert"))
      .toMatchTextContent(/Les workflows de la base n'ont pas pu se lire/);
    expect(screen.getByText(/la base ne le connaît pas/).elements()).toEqual([]);
  });

  it("says the descriptions could not be read for a workflow the database knows, and no « no documentation »", async () => {
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/plan", () =>
        HttpResponse.json({ statusCode: 500, message: "Internal" }, { status: 500 }),
      ),
    );
    const screen = await renderApp(`${local}/workflows/fulfill-order`);

    await expect
      .element(screen.getByRole("heading", { level: 1, name: "fulfill-order" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("region", { name: "Ce qu'il fait" }).getByRole("alert"))
      .toMatchTextContent(/Les descriptions des API n'ont pas pu se lire/);

    await screen.getByRole("tab", { name: "Documentation" }).click();
    const doc = screen.getByRole("region", { name: "Documentation" });
    await expect.element(doc.getByRole("alert")).toMatchTextContent(/n'a pas pu se lire/);
    expect(doc.getByText(/^Pas de documentation écrite/).elements()).toEqual([]);
  });

  it("says a durable workflow its description gives that the database does not know", async () => {
    worker.use(
      getListEnvironmentWorkflowsMockHandler({
        workflows: workflows.workflows.filter((item) => item.slug !== "ship-order"),
      }),
    );
    const screen = await renderApp(`${local}/workflows/ship-order`);

    await expect
      .element(
        screen
          .getByRole("region", { name: "Activité" })
          .getByText("La base de Local ne le connaît pas : aucun run ne s'y lit."),
      )
      .toBeVisible();
  });

  it("reads its last runs only once their tab is shown", async () => {
    let asked = 0;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/runs", () => {
        asked += 1;
        return HttpResponse.json(runs);
      }),
    );
    const screen = await renderApp(`${local}/workflows/ship-order`);
    await expect
      .element(screen.getByRole("region", { name: "Activité" }).getByText("Lancés en 24 h"))
      .toBeVisible();
    expect(asked).toBe(0);

    await screen.getByRole("tab", { name: "Derniers runs" }).click();

    await expect
      .element(screen.getByRole("region", { name: "Derniers runs" }).getByRole("link").nth(1))
      .toBeVisible();
    expect(asked).toBe(1);
  });

  it("keeps its activity when a later check of the environment fails, and says so", async () => {
    let checks = 0;
    worker.use(
      http.get(healthPath, () => {
        checks += 1;
        return checks === 1
          ? HttpResponse.json(health)
          : HttpResponse.json({ statusCode: 500, message: "Internal" }, { status: 500 });
      }),
    );
    const clock = pollingClock();
    const screen = await renderApp(`${local}/workflows/ship-order`);
    const activity = screen.getByRole("region", { name: "Activité" });
    await expect.element(activity.getByText("Lancés en 24 h")).toBeVisible();

    clock.advance(POLL_MS.environment);

    await expect
      .element(screen.getByText(/^L'état de l'environnement n'a pas pu être relu/))
      .toBeVisible();
    await expect.element(activity.getByText("Lancés en 24 h")).toBeVisible();
    expect(activity.getByText(/Aucune API ne répond/).elements()).toEqual([]);
  });

  it("opens from the list of the workflows, and from the drawer of a workflow chosen in the Flux", async () => {
    const list = await renderApp(`${local}/workflows`);
    await expect
      .element(list.getByRole("link", { name: "pay-order" }).first())
      .toHaveAttribute("href", `${local}/workflows/pay-order`);

    const flux = await renderApp(
      `${local}/flux?sel=${encodeURIComponent("wf:shipping/ship-order")}`,
    );
    await expect
      .element(flux.getByRole("button", { name: /^ship-order/ }))
      .toHaveAttribute("aria-pressed", "true");
    await flux
      .getByRole("region", { name: /^ship-order/ })
      .getByRole("link", { name: "ship-order" })
      .click();

    await expect
      .poll(() => flux.router.state.location.pathname)
      .toBe(`${local}/workflows/ship-order`);
  });
});
