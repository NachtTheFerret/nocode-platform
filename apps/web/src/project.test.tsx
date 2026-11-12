import "./styles.css";
import { focusManager } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { page as browser } from "vitest/browser";

import { getListProjectsQueryKey } from "#src/api/generated/api";
import {
  getCheckEnvironmentMockHandler,
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentEngineMockHandler,
} from "#src/api/generated/api.msw";
import { setPreferences } from "#src/lib/preferences";
import { engine, LOCAL, project, runs, up, workflows } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getCheckEnvironmentMockHandler(({ params }) =>
    params.environmentId === LOCAL
      ? up
      : { state: "refused", message: "The admin API refuses this key" },
  ),
  // The overview of an environment just added, which the page opens.
  getReadEnvironmentEngineMockHandler(engine),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getListEnvironmentRunsMockHandler(runs),
);

const page = `/projects/boutique`;

describe("the page of a project", () => {
  afterEach(() => {
    focusManager.setFocused(undefined);
  });

  it("shows each environment, its address, its state and the revision it serves", async () => {
    const screen = await renderApp(page);
    const main = screen.getByRole("main");

    await expect.element(main.getByRole("heading", { name: "Boutique", level: 1 })).toBeVisible();
    await expect.element(main.getByRole("heading", { name: "Local", level: 2 })).toBeVisible();
    await expect.element(main.getByText("http://localhost:3000")).toBeVisible();
    await expect.element(main.getByText("révision 1")).toBeVisible();
    await expect
      .element(main.getByText("Clé refusée : vérifiez la clé ADMIN_API_KEY"))
      .toBeVisible();
  });

  it("names the environment each action of a card acts on", async () => {
    const screen = await renderApp(page);
    const main = screen.getByRole("main");
    await expect.element(main.getByRole("heading", { name: "Production", level: 2 })).toBeVisible();

    await expect
      .element(main.getByRole("button", { name: "Vue d'ensemble de Production" }))
      .toBeVisible();
    await expect
      .element(main.getByRole("button", { name: "Les runs de Production" }))
      .toBeVisible();
    await expect.element(main.getByRole("button", { name: "Réglages de Local" })).toBeVisible();
  });

  it("says when an environment can no longer be checked, without what it served before, its card as tall", async () => {
    let down = false;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/state", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json(up),
      ),
    );
    const screen = await renderApp(page);
    const main = screen.getByRole("main");
    await expect.element(main.getByText("révision 1").first()).toBeVisible();

    down = true;
    // Back to the tab: each environment is checked again.
    focusManager.setFocused(true);

    await expect
      .poll(() => main.getByText("L'outil n'a pas pu vérifier cet environnement").elements().length)
      .toBe(2);
    expect(main.getByText("révision 1").elements()).toEqual([]);
    // Its rows stay, with « — »: the card keeps its height.
    for (const label of ["Workflows", "API d'administration"]) {
      const values = main
        .getByText(label, { exact: true })
        .elements()
        .map((term) => term.nextElementSibling?.textContent);
      expect(values, label).toEqual(["—", "—"]);
    }
  });

  for (const dates of ["relative", "absolute"] as const) {
    it(`keeps a long date inside its card on the smallest phone, read ${dates}`, async () => {
      await browser.viewport(320, 640);
      onTestFinished(() => browser.viewport(1280, 800));
      // Added 20 hours ago: « il y a 20 heures », as wide as a relative date gets.
      const createdAt = new Date(Date.now() - 20 * 3_600_000).toISOString();
      worker.use(
        getListProjectsMockHandler({
          projects: [
            {
              ...project,
              environments: project.environments.map((environment) => ({
                ...environment,
                createdAt,
              })),
            },
          ],
        }),
      );
      const screen = await renderApp(page);
      setPreferences({ dates });
      const main = screen.getByRole("main");
      await expect.element(main.getByRole("heading", { name: "Local", level: 2 })).toBeVisible();
      await expect
        .poll(() => main.element().querySelector("li time")?.textContent)
        .toMatch(dates === "relative" ? /^il y a 20 heures$/ : /2026|\d{2}:\d{2}/);

      const lines = (element: Element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
      };
      for (const time of main.element().querySelectorAll("li time")) {
        const card = time.closest("li")!;
        // A relative date still on one line; the labels too.
        if (dates === "relative") {
          expect(lines(time), time.textContent ?? "").toBe(1);
        }
        for (const label of card.querySelectorAll("dt")) {
          expect(lines(label), label.textContent ?? "").toBe(1);
        }
        const inner =
          card.getBoundingClientRect().right - parseFloat(getComputedStyle(card).paddingRight);
        expect(time.getBoundingClientRect().right, time.textContent ?? "").toBeLessThanOrEqual(
          inner + 0.5,
        );
      }
    });
  }

  it("leads to the settings of each environment, and to a new one", async () => {
    const screen = await renderApp(page);
    const main = screen.getByRole("main");

    await screen.getByRole("link", { name: "Nouvel environnement" }).click();
    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/boutique/environments/new");
    await screen.router.navigate({ to: "/projects/$project", params: { project: "boutique" } });
    await main.getByRole("button", { name: "Réglages de Production" }).click();

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/boutique/environments/production/settings");
  });

  it("asks for a first environment on its own page", async () => {
    worker.use(getListProjectsMockHandler({ projects: [{ ...project, environments: [] }] }));
    const screen = await renderApp(page);

    await screen.getByRole("link", { name: "Ajoutez celui où il tourne" }).click();

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/boutique/environments/new");
  });

  it("keeps the page when the projects fail to load again, and says so", async () => {
    let down = false;
    worker.use(
      http.get("*/projects", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json({ projects: [project] }),
      ),
    );
    const screen = await renderApp(page);
    const main = screen.getByRole("main");
    await expect.element(main.getByRole("heading", { name: "Local", level: 2 })).toBeVisible();

    down = true;
    // Back to the tab: what is shown is read again.
    focusManager.setFocused(true);

    await expect
      .poll(() => screen.queryClient.getQueryState(getListProjectsQueryKey())?.status)
      .toBe("error");
    await expect.element(main.getByRole("heading", { name: "Local", level: 2 })).toBeVisible();
    // The re-read that failed is said, for a reason of the tool, not of an environment.
    const notice = main.getByText(/Le projet n'a pas pu être relu/);
    await expect.element(notice).toBeVisible();
    expect(notice.element().closest('[role="status"]')?.textContent).toBe(
      "Le projet n'a pas pu être relu : il est montré tel qu'il était. Le serveur de l'outil a renvoyé une erreur, ou n'a pas répondu.",
    );
  });

  it("says a project that does not exist", async () => {
    const screen = await renderApp(`/projects/${LOCAL}`);

    await expect.element(screen.getByRole("heading", { name: "Projet introuvable" })).toBeVisible();
  });
});
