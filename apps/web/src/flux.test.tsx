import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import {
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentPlanMockHandler,
} from "#src/api/generated/api.msw";
import type { EnvironmentPlan, Project } from "#src/api/generated/api.schemas";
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

type Workflow = NonNullable<EnvironmentPlan["applications"][number]["plan"]>["workflows"][number];

const workflow = (
  slug: string,
  name: string,
  trigger: Workflow["versions"][number]["trigger"],
  emits: string[] = [],
  waits: string[] = [],
): Workflow => ({
  slug,
  name,
  version: 1,
  inRequest: false,
  versions: [{ version: 1, trigger, emits, waits }],
});

/**
 * An order paid in the API wakes ship-order in Expéditions; a cancelled one, paid or not,
 * refund-order; a delivery, told from outside, invoice-order.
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
            "Payer une commande",
            { type: "http", method: "POST", path: "/orders/{id}/pay" },
            ["order.paid", "order.cancelled"],
          ),
          workflow(
            "cancel-order",
            "Annuler une commande",
            { type: "http", method: "POST", path: "/orders/{id}/cancel" },
            ["order.cancelled"],
          ),
          workflow("refund-order", "Rembourser", { type: "event", event: "order.cancelled" }),
          workflow("invoice-order", "Facturer", { type: "event", event: "order.delivered" }),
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
          workflow(
            "ship-order",
            "Expédier la commande",
            { type: "event", event: "order.paid" },
            ["order.shipped"],
            ["order.delivered"],
          ),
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
);

const flux = "/projects/boutique/environments/local/flux";
const chosen = (key: string) => `${flux}?sel=${encodeURIComponent(key)}`;

describe("the Flux of an environment", () => {
  it("draws the chains of each API, from what starts them to the last event", async () => {
    const screen = await renderApp(flux);

    await expect.element(screen.getByText("3 chaînes · 5 workflows · 4 événements")).toBeVisible();
    const main = screen.getByRole("region", { name: /^API principale/ });
    await expect
      .element(main.getByRole("button", { name: "API principale 3 chaînes" }))
      .toHaveAttribute("aria-expanded", "true");
    // The first chain: the others follow it, and its branches are lists in it.
    const pay = main.getByRole("listitem").first();
    await expect
      .element(pay.getByRole("button", { name: "Replier la chaîne POST /orders/{id}/pay" }))
      .toBeVisible();
    // The route, its workflow, the event it emits, the workflow that event starts in Expéditions.
    await expect.element(pay.getByText("/orders/{id}/pay", { exact: true })).toBeVisible();
    await expect.element(pay.getByRole("button", { name: /^pay-order/ })).toBeVisible();
    await expect.element(pay.getByText("dans Expéditions")).toBeVisible();
    await expect.element(pay.getByRole("button", { name: /^ship-order/ })).toBeVisible();
    await expect.element(pay.getByText("attend")).toBeVisible();
    // An event that nothing here emits begins a chain of its own.
    await expect
      .element(
        main.getByRole("button", { name: "Replier la chaîne order.delivered de l'extérieur" }),
      )
      .toBeVisible();
  });

  // `facture.validee` ended its chain in a dashed frame, « un événement que personne n'écoute »,
  // though facturer-un-chantier waits for it: the two chains were drawn apart, with nothing between
  // them (test of 2026-12-13, J39).
  it("says the wait an event emitted unblocks, and who emits the event a wait is for (J39)", async () => {
    worker.use(
      getReadEnvironmentPlanMockHandler({
        applications: [
          {
            ...plan.applications[0]!,
            plan: {
              ...plan.applications[0]!.plan!,
              workflows: [
                workflow(
                  "finish-site",
                  "Terminer un chantier",
                  { type: "http", method: "POST", path: "/sites/{id}/finish" },
                  ["site.finished"],
                ),
                workflow(
                  "bill-site",
                  "Facturer un chantier",
                  { type: "event", event: "site.finished" },
                  [],
                  ["invoice.validated"],
                ),
                workflow(
                  "validate-invoice",
                  "Valider une facture",
                  { type: "http", method: "POST", path: "/invoices/{id}/validate" },
                  ["invoice.validated"],
                ),
              ],
              events: [],
            },
          },
        ],
      }),
    );
    const screen = await renderApp(flux);
    const main = screen.getByRole("region", { name: /^API principale/ });
    const validate = main.getByRole("listitem").filter({ hasText: "/invoices/{id}/validate" });
    const unblocks = validate.getByText("débloque bill-site");
    await expect.element(unblocks).toBeVisible();
    // Someone waits for it: not an event nobody listens to.
    await expect.element(validate.getByText(", que personne n'écoute")).not.toBeInTheDocument();
    const finish = main.getByRole("listitem").filter({ hasText: "/sites/{id}/finish" });
    await expect.element(finish.getByText("émis par validate-invoice")).toBeVisible();
    await expect
      .element(screen.getByText("une attente, ou un événement que personne n'écoute ni n'attend"))
      .toBeVisible();

    await validate.getByRole("button", { name: /^validate-invoice/ }).click();
    const drawer = screen.getByRole("region", { name: "validate-invoice · Valider une facture" });
    await expect.element(drawer.getByText("débloque")).toBeVisible();
    await expect
      .element(drawer.getByRole("button", { name: "bill-site", exact: true }))
      .toBeVisible();
    await expect.element(drawer.getByText("personne n'écoute")).not.toBeInTheDocument();
  });

  it("says where the workflows of an API that begins no chain are", async () => {
    const screen = await renderApp(flux);
    const shipping = screen.getByRole("region", { name: /^Expéditions/ });

    await expect
      .element(shipping.getByRole("button", { name: "Expéditions aucune chaîne ne commence ici" }))
      .toBeVisible();
    await expect
      .element(shipping.getByText(/^Son workflow/))
      .toHaveTextContent(
        "Son workflow, ship-order, est dans la chaîne POST /orders/{id}/pay d'API principale.",
      );
  });

  it("says a workflow two chains start in both, and outlines its other place when pointed at", async () => {
    const screen = await renderApp(flux);
    const refunds = screen.getByRole("button", { name: /^refund-order/ });
    await expect.poll(() => refunds.elements().length).toBe(2);
    await expect
      .poll(() => screen.getByRole("button", { name: /^refund-order ×2/ }).elements().length)
      .toBe(2);

    await userEvent.hover(refunds.first());

    await expect.element(refunds.last()).toHaveAttribute("data-lit", "true");
    await userEvent.unhover(refunds.first());
    await expect.element(refunds.last()).not.toHaveAttribute("data-lit");
  });

  it("chooses a workflow: its drawer, its address", async () => {
    const screen = await renderApp(flux);

    await screen.getByRole("button", { name: /^ship-order/ }).click();

    await expect
      .poll(() => screen.router.state.location.search)
      .toEqual({ sel: "wf:shipping/ship-order" });
    const drawer = screen.getByRole("region", { name: "ship-order · Expédier la commande" });
    await expect.element(drawer.getByRole("heading")).toHaveFocus();
    await expect
      .element(screen.getByRole("button", { name: /^ship-order/ }))
      .toHaveAttribute("aria-pressed", "true");
    await expect.element(drawer.getByRole("link", { name: "Expéditions" })).toBeVisible();
    await expect.element(drawer.getByText("dans la chaîne POST /orders/{id}/pay")).toBeVisible();
    await expect.element(drawer.getByText("personne n'écoute")).toBeVisible();
    await expect.element(drawer.getByText("vient de l'extérieur")).toBeVisible();
    // Its runs, as the database of Local counts them; disabled there.
    await expect.element(drawer.getByText("5 lancés")).toBeVisible();
    await expect.element(drawer.getByText("1 en cours")).toBeVisible();
    await expect.element(drawer.getByText("0 échec")).toBeVisible();
    await expect.element(drawer.getByText("Désactivé")).toBeVisible();
    await expect
      .element(drawer.getByRole("link", { name: "Ouvrir dans l'éditeur" }))
      .toHaveAttribute("href", "/projects/boutique/editor?workflow=ship-order");
    await expect
      .element(drawer.getByRole("link", { name: "Voir les runs" }))
      .toHaveAttribute("href", "/projects/boutique/environments/local/runs?workflow=ship-order");
    await expect
      .element(drawer.getByRole("link", { name: "ship-order" }))
      .toHaveAttribute("href", "/projects/boutique/environments/local/workflows/ship-order");
  });

  it("goes from the drawer to the workflow that launches the one chosen", async () => {
    const screen = await renderApp(chosen("wf:shipping/ship-order"));
    const drawer = screen.getByRole("region", { name: "ship-order · Expédier la commande" });

    await drawer.getByRole("button", { name: "pay-order" }).click();

    await expect
      .poll(() => screen.router.state.location.search)
      .toEqual({ sel: "wf:api/pay-order" });
    await expect
      .element(screen.getByRole("region", { name: "pay-order · Payer une commande" }))
      .toBeVisible();
  });

  it("closes the drawer with Escape, the focus back on the card", async () => {
    const screen = await renderApp(flux);
    await screen.getByRole("button", { name: /^pay-order/ }).click();
    await expect
      .element(screen.getByRole("region", { name: "pay-order · Payer une commande" }))
      .toBeVisible();

    await userEvent.keyboard("{Escape}");

    await expect.poll(() => screen.router.state.location.search).toEqual({});
    await expect.element(screen.getByRole("button", { name: /^pay-order/ })).toHaveFocus();
  });

  it("widens the drawer of a workflow by its edge, and keeps that width for the next one", async () => {
    const screen = await renderApp(chosen("wf:shipping/ship-order"));
    const drawer = screen.getByRole("region", { name: /^ship-order/ });
    await expect.element(drawer).toBeVisible();
    const width = () => drawer.element().getBoundingClientRect().width;
    const own = width();

    drawer.getByRole("separator", { name: "Largeur du détail" }).element().focus();
    await userEvent.keyboard("{ArrowLeft}");
    // Within a pixel: the width it starts from is rounded.
    await expect.poll(() => Math.abs(width() - own - 16)).toBeLessThanOrEqual(1);
    await screen.unmount();

    const next = await renderApp(chosen("wf:api/pay-order"), { keepPreferences: true });
    const other = next.getByRole("region", { name: /^pay-order/ });
    await expect.element(other).toBeVisible();
    expect(Math.abs(other.element().getBoundingClientRect().width - own - 16)).toBeLessThanOrEqual(
      1,
    );
  });

  it("opens no drawer for an old link to an application, or a workflow no longer there", async () => {
    for (const key of ["app:shipping", "event:order.paid", "wf:api/gone"]) {
      const screen = await renderApp(chosen(key));
      await expect.element(screen.getByRole("button", { name: /^pay-order/ })).toBeVisible();
      expect(screen.getByRole("button", { name: "Fermer" }).elements()).toEqual([]);
      await screen.unmount();
    }
  });

  it("filters the chains by a workflow or an event, says how many are left, and shows all again", async () => {
    const screen = await renderApp(flux);
    const filter = screen.getByRole("searchbox", { name: "Filtrer les chaînes" });

    await filter.fill("refund");

    await expect
      .element(screen.getByRole("status").filter({ hasText: /sur 3/ }))
      .toHaveTextContent("2 chaînes sur 3 · refund-order est dans celles-ci. Tout afficher");
    await expect.poll(() => screen.router.state.location.search).toEqual({ q: "refund" });
    expect(
      screen.getByRole("button", { name: /^Replier la chaîne order.delivered/ }).elements(),
    ).toEqual([]);
    await expect
      .element(screen.getByRole("button", { name: "API principale 2 chaînes sur 3" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /^refund-order/ }).first())
      .toHaveAttribute("data-lit", "true");
    // Expéditions begins no chain: nothing of it is left.
    expect(screen.getByRole("region", { name: /^Expéditions/ }).elements()).toEqual([]);

    await filter.fill("delivered");
    await expect
      .element(screen.getByRole("status").filter({ hasText: /sur 3/ }))
      .toHaveTextContent("2 chaînes sur 3. Tout afficher");

    await filter.fill("nothing-here");
    await expect
      .element(screen.getByRole("status").filter({ hasText: "Aucune chaîne" }))
      .toBeVisible();

    await screen.getByRole("button", { name: "Tout afficher" }).click();
    await expect.poll(() => screen.router.state.location.search).toEqual({});
    await expect.element(filter).toHaveValue("");
    await expect
      .element(screen.getByRole("button", { name: "API principale 3 chaînes" }))
      .toBeVisible();
  });

  it("keeps the chains an application's workflows are in, chosen in its list", async () => {
    const screen = await renderApp(flux);

    await screen.getByRole("combobox", { name: "Application" }).selectOptions("Expéditions");

    await expect.poll(() => screen.router.state.location.search).toEqual({ app: "shipping" });
    await expect
      .element(screen.getByRole("button", { name: "API principale 1 chaîne sur 3" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Replier la chaîne POST /orders/{id}/pay" }))
      .toBeVisible();
    expect(
      screen
        .getByRole("button", { name: /^Replier la chaîne POST \/orders\/\{id\}\/cancel/ })
        .elements(),
    ).toEqual([]);
  });

  it("folds a chain, every chain and a group, as this browser keeps it", async () => {
    const screen = await renderApp(flux);

    await screen.getByRole("button", { name: "Replier la chaîne POST /orders/{id}/pay" }).click();

    const unfold = screen.getByRole("button", { name: "Déplier la chaîne POST /orders/{id}/pay" });
    await expect.element(unfold).toHaveAttribute("aria-expanded", "false");
    await expect
      .element(
        screen
          .getByRole("region", { name: /^API principale/ })
          .getByRole("listitem")
          .first(),
      )
      .toHaveTextContent("POST /orders/{id}/pay pay-order puis 2 workflows, 3 événements");
    await screen.unmount();

    // Kept in this browser: folded again on the next visit.
    const next = await renderApp(flux, { keepPreferences: true });
    await expect
      .element(next.getByRole("button", { name: "Déplier la chaîne POST /orders/{id}/pay" }))
      .toBeVisible();
    await expect
      .element(next.getByRole("button", { name: "Replier la chaîne POST /orders/{id}/cancel" }))
      .toBeVisible();

    await next.getByRole("button", { name: "Tout replier" }).click();
    await expect
      .poll(() => next.getByRole("button", { name: /^Déplier la chaîne/ }).elements().length)
      .toBe(3);
    await next.getByRole("button", { name: "Tout déplier" }).click();
    await expect
      .poll(() => next.getByRole("button", { name: /^Replier la chaîne/ }).elements().length)
      .toBe(3);

    const group = next.getByRole("button", { name: "API principale 3 chaînes" });
    await group.click();
    await expect.element(group).toHaveAttribute("aria-expanded", "false");
    expect(next.getByRole("button", { name: /^pay-order/ }).elements()).toEqual([]);
    // Folding every chain leaves a folded group folded.
    await next.getByRole("button", { name: "Tout replier" }).click();
    await expect.element(next.getByRole("button", { name: "Tout déplier" })).toBeVisible();
    await expect.element(group).toHaveAttribute("aria-expanded", "false");
  });

  it("says an API whose workflows do not read, and one that describes none", async () => {
    worker.use(
      getReadEnvironmentPlanMockHandler({
        applications: [
          { ...plan.applications[0]!, plan: { ...plan.applications[0]!.plan!, workflows: [] } },
          { ...plan.applications[1]!, plan: null },
        ],
      }),
    );
    const screen = await renderApp(flux);

    await expect
      .element(
        screen
          .getByRole("region", { name: /^API principale/ })
          .getByText("Elle ne décrit aucun workflow."),
      )
      .toBeVisible();
    await expect
      .element(
        screen
          .getByRole("region", { name: /^Expéditions/ })
          .getByText(/^Ses workflows ne se lisent pas/),
      )
      .toBeVisible();
    await expect.element(screen.getByText("0 chaîne · 0 workflow · 0 événement")).toBeVisible();
  });

  // An API that did not answer was said to describe no workflow: what the tool kept from an earlier
  // read was shown as it is now (first pass of the staging test of 2026-12-13).
  it("says an API that does not answer is shown as it described itself when last read", async () => {
    worker.use(
      getReadEnvironmentPlanMockHandler({
        applications: [
          {
            ...plan.applications[0]!,
            source: "kept",
            readAt: "2026-11-10T09:00:00.000Z",
            problem: "unreachable",
            plan: { ...plan.applications[0]!.plan!, workflows: [] },
          },
          plan.applications[1]!,
        ],
      }),
    );
    const screen = await renderApp(flux);
    const main = screen.getByRole("region", { name: /^API principale/ });

    await expect
      .element(main.getByText(/^Injoignable : le flux la montre telle qu'elle s'est décrite/))
      .toBeVisible();
    await expect
      .element(main.getByText("Elle ne décrivait aucun workflow à sa dernière lecture."))
      .toBeVisible();
    await expect.element(main.getByText("Elle ne décrit aucun workflow.")).not.toBeInTheDocument();
    // The other answers: nothing said of it.
    await expect
      .element(screen.getByRole("region", { name: /^Expéditions/ }).getByText(/le flux la montre/))
      .not.toBeInTheDocument();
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
    const screen = await renderApp(flux);
    await expect.element(screen.getByRole("button", { name: /^pay-order/ })).toBeVisible();

    down = true;
    const notice = screen
      .getByRole("status")
      .filter({ hasText: "L'état de l'environnement n'a pas pu être relu" });
    await clock.until(() => notice.query(), POLL_MS.environment);

    await expect.element(screen.getByRole("button", { name: /^pay-order/ })).toBeVisible();
  });
});
