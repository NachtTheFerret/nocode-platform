import "./styles.css";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it } from "vitest";

import {
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentPlanMockHandler,
  getReadEnvironmentRunMockHandler,
  getReadEnvironmentStepMockHandler,
} from "#src/api/generated/api.msw";
import type { AdminRun, EnvironmentHealth, Project } from "#src/api/generated/api.schemas";
import { actionFailure, actionsOf, confirmationOf, stillStopping } from "#src/lib/run-actions";
import {
  health,
  MAIN_API,
  OTHER_RUN,
  PRODUCTION,
  project,
  RUN,
  run,
  runs,
  step,
  workflows,
} from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

/** Boutique, whose Production is protected. */
const boutique: Project = {
  ...project,
  environments: project.environments.map((environment) =>
    environment.id === PRODUCTION ? { ...environment, protected: true } : environment,
  ),
};

/** Its API serves the actions: revision 10. */
const served: EnvironmentHealth = {
  ...health,
  applications: health.applications.map((application) => ({ ...application, revision: 10 })),
};

const described = (slug: string, inRequest = false) => ({
  slug,
  name: slug,
  version: 1,
  inRequest,
  versions: [
    {
      version: 1,
      trigger: inRequest
        ? { type: "http" as const, method: "POST", path: "/orders" }
        : { type: "event" as const, event: "order.created" },
      emits: [],
      waits: [],
    },
  ],
});

/** What the actions sent to the tool: the method and the path under the application. */
let sent: { method: string; path: string; body?: unknown }[] = [];
/** What the tool answers an action, by its last segment; 200 with the run paused otherwise. */
let answers: Record<string, { status: number; body: unknown }> = {};

const worker = mockApi(
  getListProjectsMockHandler({ projects: [boutique] }),
  getReadEnvironmentRunMockHandler(run),
  getReadEnvironmentStepMockHandler(step),
  getListEnvironmentRunsMockHandler(runs),
  getListEnvironmentWorkflowsMockHandler(workflows),
  http.get("*/projects/:projectId/environments/:environmentId/health", () =>
    HttpResponse.json(served),
  ),
  getReadEnvironmentPlanMockHandler({
    applications: [
      {
        applicationId: MAIN_API,
        source: "live",
        readAt: "2026-11-12T09:00:00.000Z",
        plan: {
          id: "api",
          port: 3000,
          serves: { root: true, modules: [] },
          workflows: [described("fulfill-order"), described("ship-order")],
          events: [],
        },
      },
    ],
  }),
  http.all(
    "*/projects/:projectId/environments/:environmentId/applications/:applicationId/:kind/:id/:action",
    async ({ request, params }) => {
      const path = new URL(request.url).pathname.replace(/^.*\/applications\/[^/]+/, "");
      const body = request.method === "PUT" ? await request.json() : undefined;
      sent.push({ method: request.method, path, ...(body !== undefined && { body }) });
      const answer = answers[params.action as string];
      if (answer) {
        // 0: no answer at all, as when the network drops.
        if (answer.status === 0) return HttpResponse.error();
        return HttpResponse.json(answer.body as object, { status: answer.status });
      }
      if (params.action === "relaunch") {
        return HttpResponse.json({ id: OTHER_RUN }, { status: 201 });
      }
      if (params.action === "enabled") {
        return HttpResponse.json({ slug: params.id, ...(body as object) });
      }
      return HttpResponse.json({ id: RUN, status: "paused", stopping: false });
    },
  ),
);

const runPage = (environment: string, id = RUN) =>
  `/projects/boutique/environments/${environment}/runs/${id}`;

/** The run of the fixtures, as `status` says, a worker holding it until `leaseUntil`. */
function runAs(status: AdminRun["status"], lease?: { leaseUntil: string }) {
  worker.use(
    getReadEnvironmentRunMockHandler({
      ...run,
      status,
      finishedAt: status === "failed" ? run.finishedAt : null,
      ...(lease && { leaseOwner: "worker-1", leaseUntil: lease.leaseUntil }),
    }),
  );
}

beforeEach(() => {
  sent = [];
  answers = {};
});

describe("the actions on a run", () => {
  it("pauses a running run of Local at once, sent to the API that runs its workflow", async () => {
    runAs("running");
    const screen = await renderApp(runPage("local"));

    await screen.getByRole("button", { name: "Mettre en pause" }).click();

    await expect.poll(() => sent).toEqual([{ method: "POST", path: `/runs/${RUN}/pause` }]);
    expect(screen.getByRole("dialog").query()).toBeNull();
    await expect
      .element(screen.getByRole("status").filter({ hasText: "Run mis en pause" }))
      .toBeInTheDocument();
  });

  it("asks before cancelling on Local, and sends nothing when the operator goes back", async () => {
    runAs("sleeping");
    const screen = await renderApp(runPage("local"));

    await screen.getByRole("button", { name: "Annuler le run" }).click();
    const dialog = screen.getByRole("alertdialog");
    await expect.element(dialog.getByText("Annuler ce run dans Local ?")).toBeVisible();
    await expect.element(dialog.getByText(/Rien n'est défait/)).toBeVisible();
    await dialog.getByRole("button", { name: "Retour" }).click();
    expect(sent).toEqual([]);

    await screen.getByRole("button", { name: "Annuler le run" }).click();
    await screen.getByRole("alertdialog").getByRole("button", { name: "Annuler le run" }).click();
    await expect.poll(() => sent).toEqual([{ method: "POST", path: `/runs/${RUN}/cancel` }]);
  });

  it("asks the name of a protected environment before any action, the button off until it is typed", async () => {
    runAs("failed");
    const screen = await renderApp(runPage("production"));

    await screen.getByRole("button", { name: "Réessayer" }).click();
    const dialog = screen.getByRole("dialog");
    const confirm = dialog.getByRole("button", { name: "Réessayer" });
    await expect.element(confirm).toBeDisabled();
    await dialog.getByRole("textbox").fill("production");
    await expect.element(confirm).toBeDisabled();
    expect(sent).toEqual([]);

    await dialog.getByRole("textbox").fill("Production");
    await confirm.click();
    await expect.poll(() => sent).toEqual([{ method: "POST", path: `/runs/${RUN}/retry` }]);
  });

  // Sent again, it would be refused again (test of 2026-12-16): only a relaunch gets past it.
  it("says in French why the project refused a retry, and offers to relaunch the run", async () => {
    runAs("failed");
    answers = {
      retry: {
        status: 409,
        body: {
          statusCode: 409,
          message:
            "The run handled its failure (a catch, a finally or a compensation ran): relaunch it",
        },
      },
    };
    const screen = await renderApp(runPage("local"));

    await screen.getByRole("button", { name: "Réessayer" }).click();

    const dialog = screen.getByRole("dialog");
    await expect.element(dialog.getByRole("alert")).toMatchTextContent(/a déjà traité son échec/);
    await expect
      .element(dialog.getByRole("button", { name: "Réessayer de nouveau" }))
      .not.toBeInTheDocument();
    await dialog.getByRole("button", { name: "Relancer avec la même entrée" }).click();
    // It does again what the run did: asked before it is sent.
    await expect
      .element(screen.getByText(/^Relancer ce run avec la même entrée dans/))
      .toBeVisible();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
    expect(sent).toHaveLength(1);
  });

  // « Annuler le run » while a retry ran: its last try failed with the dialog open, which then
  // said the run no longer cancels, and offered « Annuler le run de nouveau » (test of 2026-12-13,
  // J30).
  it("offers nothing to send again when the run is no longer in a state for it, only to close (J30)", async () => {
    runAs("running");
    answers = {
      cancel: {
        status: 409,
        body: { statusCode: 409, message: "The run is failed: it cannot be cancelled" },
      },
    };
    const screen = await renderApp(runPage("local"));

    await screen.getByRole("button", { name: "Annuler le run" }).click();
    const dialog = screen.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "Annuler le run" }).click();

    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("Ce run est « Échoué » : il ne s'annule plus.");
    expect(dialog.getByRole("button", { name: /Annuler le run/ }).query()).toBeNull();
    expect(dialog.getByRole("button", { name: "Retour" }).query()).toBeNull();
    await dialog.getByRole("button", { name: "Fermer" }).click();
    await expect.element(screen.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(sent).toEqual([{ method: "POST", path: `/runs/${RUN}/cancel` }]);
  });

  // A relaunch went at once, though it does again what the run did (test of 2026-12-13, J38).
  it("asks before a relaunch, then goes to its new run (J38)", async () => {
    runAs("completed");
    const screen = await renderApp(runPage("local"));

    await expect.element(screen.getByRole("button", { name: "Réessayer" })).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Relancer avec la même entrée" }).click();
    const dialog = screen.getByRole("dialog");
    await expect
      .element(dialog.getByText("Relancer ce run avec la même entrée dans Local ?"))
      .toBeVisible();
    await expect.element(dialog.getByText(/ses étapes refont ce qu'elles font/)).toBeVisible();
    expect(sent).toEqual([]);
    await screen
      .getByRole("dialog")
      .getByRole("button", { name: "Relancer avec la même entrée" })
      .click();

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe(runPage("local", OTHER_RUN));
    expect(sent).toEqual([{ method: "POST", path: `/runs/${RUN}/relaunch` }]);
  });

  it("says that a paused run still finishes its step while its worker holds it", async () => {
    runAs("paused", { leaseUntil: "2999-01-01T00:00:00.000Z" });
    const screen = await renderApp(runPage("local"));

    await expect.element(screen.getByText(/Son étape en cours finit d'abord/)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Reprendre" })).toBeVisible();
  });

  it("offers no action, and says to regenerate, where the API is older than revision 10", async () => {
    runAs("running");
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/health", () =>
        HttpResponse.json(health),
      ),
    );
    const screen = await renderApp(runPage("local"));

    await expect
      .element(screen.getByText(/API principale n'a pas encore les actions sur les runs/))
      .toBeVisible();
    expect(screen.getByRole("button", { name: "Mettre en pause" }).query()).toBeNull();
  });

  it("offers the actions of each run in the menu of its row, by its status", async () => {
    const screen = await renderApp("/projects/boutique/environments/local/runs");

    await screen.getByRole("button", { name: `Actions sur le run ${OTHER_RUN}` }).click();
    const menu = screen.getByRole("menu");
    await expect.element(menu.getByRole("menuitem", { name: "Mettre en pause" })).toBeVisible();
    expect(menu.getByRole("menuitem", { name: "Réessayer" }).query()).toBeNull();
    await menu.getByRole("menuitem", { name: "Mettre en pause" }).click();

    await expect.poll(() => sent).toEqual([{ method: "POST", path: `/runs/${OTHER_RUN}/pause` }]);
  });

  it("keeps the refusal of an action in sight when the list it came from is read again empty", async () => {
    answers = {
      cancel: {
        status: 409,
        body: { statusCode: 409, message: "The run is completed: it cannot be cancelled" },
      },
    };
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/runs", () =>
        HttpResponse.json(sent.length > 0 ? { runs: [], next: null } : runs),
      ),
    );
    const screen = await renderApp("/projects/boutique/environments/local/runs");

    await screen.getByRole("button", { name: `Actions sur le run ${OTHER_RUN}` }).click();
    await screen.getByRole("menu").getByRole("menuitem", { name: "Annuler le run" }).click();
    await screen.getByRole("alertdialog").getByRole("button", { name: "Annuler le run" }).click();

    await expect.poll(() => sent).toHaveLength(1);
    // The list read again after the action, empty now.
    await expect.element(screen.getByText(/Aucun run pour l'instant/)).toBeVisible();
    await expect
      .element(screen.getByRole("alertdialog").getByRole("alert"))
      .toHaveTextContent("Ce run est « Terminé » : il ne s'annule plus.");
  });

  it("never offers again a relaunch that got no answer: it may have made its run", async () => {
    runAs("completed");
    answers = {
      relaunch: { status: 424, body: { problem: "unreachable", message: "No answer" } },
    };
    const screen = await renderApp(runPage("local"));

    await screen.getByRole("button", { name: "Relancer avec la même entrée" }).click();
    await screen
      .getByRole("dialog")
      .getByRole("button", { name: "Relancer avec la même entrée" })
      .click();

    const dialog = screen.getByRole("dialog");
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        "API principale n'a pas répondu : le nouveau run a peut-être été créé. Regardez la liste des runs avant de relancer.",
      );
    expect(dialog.getByRole("button", { name: /de nouveau/ }).query()).toBeNull();
    expect(sent).toHaveLength(1);
  });

  // The app may have made the run before what went wrong: an answer it could not read, a failure
  // after it, or no answer from the tool at all.
  it.each([
    ["an answer the tool could not read", 424, { problem: "incompatible", message: "Unreadable" }],
    ["a failure after it acted", 424, { problem: "failed", message: "Bad gateway" }],
    ["no answer from the tool", 0, {}],
  ])("never offers again a relaunch after %s", async (_name, status, body) => {
    runAs("completed");
    answers = { relaunch: { status, body } };
    const screen = await renderApp(runPage("local"));

    await screen.getByRole("button", { name: "Relancer avec la même entrée" }).click();
    await screen
      .getByRole("dialog")
      .getByRole("button", { name: "Relancer avec la même entrée" })
      .click();

    const dialog = screen.getByRole("dialog");
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        "API principale n'a pas confirmé la relance : le nouveau run a peut-être été créé. Regardez la liste des runs avant de relancer.",
      );
    expect(dialog.getByRole("button", { name: /de nouveau/ }).query()).toBeNull();
  });

  it("offers again a relaunch refused before it was made: a key refused", async () => {
    runAs("completed");
    answers = { relaunch: { status: 424, body: { problem: "refused", message: "Refused" } } };
    const screen = await renderApp(runPage("local"));

    await screen.getByRole("button", { name: "Relancer avec la même entrée" }).click();
    await screen
      .getByRole("dialog")
      .getByRole("button", { name: "Relancer avec la même entrée" })
      .click();

    await expect
      .element(screen.getByRole("dialog").getByRole("button", { name: /de nouveau/ }))
      .toBeVisible();
  });
});

describe("cutting a workflow", () => {
  it("asks before cutting on Local, then sends it; a cut one is re-enabled at once", async () => {
    const workflow = (slug: string) => `/projects/boutique/environments/local/workflows/${slug}`;
    const screen = await renderApp(workflow("fulfill-order"));

    await screen.getByRole("button", { name: "Couper" }).click();
    const dialog = screen.getByRole("alertdialog");
    await expect.element(dialog.getByText(/ne seront pas rattrapées/)).toBeVisible();
    await dialog.getByRole("button", { name: "Couper" }).click();
    await expect
      .poll(() => sent)
      .toEqual([
        { method: "PUT", path: "/workflows/fulfill-order/enabled", body: { enabled: false } },
      ]);

    sent = [];
    const other = await renderApp(workflow("ship-order"));
    await other.getByRole("button", { name: "Réactiver" }).click();
    await expect
      .poll(() => sent)
      .toEqual([{ method: "PUT", path: "/workflows/ship-order/enabled", body: { enabled: true } }]);
  });
});

describe("the rules of the actions", () => {
  it("offers by status what applies to it", () => {
    expect(actionsOf("running")).toEqual(["pause", "cancel"]);
    expect(actionsOf("paused")).toEqual(["resume", "cancel"]);
    expect(actionsOf("failed")).toEqual(["retry", "relaunch"]);
    expect(actionsOf("cancelled")).toEqual(["relaunch"]);
  });

  it("offers to cancel a blocked run, which nothing else moves (ADR 0022)", () => {
    expect(actionsOf("blocked")).toEqual(["cancel"]);
  });

  it("asks before a relaunch too, which does again what the run did (J38)", () => {
    expect(confirmationOf("relaunch", { protected: false })).toBe("simple");
    expect(confirmationOf("retry", { protected: false })).toBe("none");
  });

  it("asks the name of a protected environment for any action, elsewhere before what stops", () => {
    expect(confirmationOf("resume", { protected: true })).toBe("named");
    expect(confirmationOf("cancel", { protected: false })).toBe("simple");
    expect(confirmationOf("cut", { protected: false })).toBe("simple");
    expect(confirmationOf("enable", { protected: false })).toBe("none");
  });

  it("tells a run that still holds its lease from one whose lease is over", () => {
    const paused = { status: "paused", leaseOwner: "w", leaseUntil: "2026-12-12T10:00:30.000Z" };
    expect(stillStopping(paused, Date.parse("2026-12-12T10:00:00.000Z"))).toBe(true);
    expect(stillStopping(paused, Date.parse("2026-12-12T10:01:00.000Z"))).toBe(false);
    expect(stillStopping({ ...paused, status: "running" }, 0)).toBe(false);
  });

  it.each([
    [
      "The run is completed: it cannot be paused",
      "Ce run est « Terminé » : il ne se met plus en pause.",
    ],
    [
      "The run is sleeping, not paused",
      "Ce run est « En sommeil », pas en pause : il n'y a rien à reprendre.",
    ],
    [
      "This app no longer has the code of version 1 of fulfill-order: relaunch the run",
      "API principale n'a plus le code de la version 1 de fulfill-order : relancez le run avec la même entrée.",
    ],
    [
      "The workflow fulfill-order is disabled",
      "fulfill-order est coupé : réactivez-le avant de le relancer.",
    ],
    ["No run of a workflow of this app with this id", "API principale n'a pas ce run."],
  ])("says « %s » in French", (message, said) => {
    const error = Object.assign(new Error(message), {
      status: message.startsWith("No run") ? 404 : 409,
      info: { message },
    });
    expect(
      actionFailure(error, { name: "API principale" }, { name: "Local", readByBrowser: false }),
    ).toBe(said);
  });

  it("says a key refused on Local as the test mode does: link the local project again", () => {
    const error = Object.assign(new Error("refused"), {
      status: 424,
      info: { problem: "refused" },
    });
    expect(
      actionFailure(error, { name: "API principale" }, { name: "Local", readByBrowser: true }),
    ).toBe("API principale refuse la clé de ce navigateur : reliez votre projet local de nouveau.");
  });
});
