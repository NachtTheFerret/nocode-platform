import "./styles.css";
import { focusManager } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, it } from "vitest";

import {
  getListProjectsMockHandler,
  getReadEnvironmentEngineMockHandler,
  getReadEnvironmentHealthMockHandler,
} from "#src/api/generated/api.msw";
import { engine, health, healthFrom, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getReadEnvironmentEngineMockHandler(engine),
);

const page = "/projects/boutique/environments/local/database";

describe("the database of an environment", () => {
  afterEach(() => {
    focusManager.setFocused(undefined);
  });

  it("names the APIs that use it, each a link to its page", async () => {
    const screen = await renderApp(page);
    const usedBy = screen.getByRole("region", { name: "Utilisée par" });

    await expect
      .element(usedBy.getByRole("link", { name: "API principale : Répond" }))
      .toHaveAttribute("href", "/projects/boutique/environments/local/apps/api");
  });

  it("shows how its engine is doing", async () => {
    const screen = await renderApp(page);

    await expect
      .element(screen.getByRole("region", { name: "Moteur" }).getByText("worker-1"))
      .toBeVisible();
  });

  it("says how far its clock is from this browser's, which the dates are read by, past 5 s", async () => {
    worker.use(
      getReadEnvironmentEngineMockHandler({
        ...engine,
        now: new Date(Date.now() + 12_000).toISOString(),
      }),
    );
    const screen = await renderApp(page);

    await expect
      .element(
        screen.getByText(/^L'horloge de la base avance de 1\d(,\d)? s sur celle de ce navigateur/),
      )
      .toBeVisible();
  });

  it("says nothing of a clock within 5 s of this browser's", async () => {
    worker.use(getReadEnvironmentEngineMockHandler({ ...engine, now: new Date().toISOString() }));
    const screen = await renderApp(page);

    await expect
      .element(screen.getByRole("region", { name: "Moteur" }).getByText("worker-1"))
      .toBeVisible();
    expect(screen.getByText(/^L'horloge de la base/).elements()).toEqual([]);
  });

  it("keeps its engine when a later check of the environment fails, and says so", async () => {
    let down = false;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/health", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json(health),
      ),
    );
    const screen = await renderApp(page);
    const panel = screen.getByRole("region", { name: "Moteur" });
    await expect.element(panel.getByText("worker-1")).toBeVisible();

    down = true;
    // Back to the tab: the environment is checked again.
    focusManager.setFocused(true);

    await expect
      .element(
        screen.getByText(/^L'état de l'environnement n'a pas pu être relu : la page le montre/),
      )
      .toBeVisible();
    await expect.element(panel.getByText("worker-1")).toBeVisible();
    expect(screen.getByRole("alert").elements()).toEqual([]);
  });

  it("says it cannot be read when no API answers", async () => {
    worker.use(
      getReadEnvironmentHealthMockHandler(
        healthFrom({ state: "unreachable", message: "no answer within 5 s" }),
      ),
    );
    const screen = await renderApp(page);

    await expect
      .element(
        screen.getByText("Aucune API ne répond dans Local : la base ne se lit pas par elles."),
      )
      .toBeVisible();
    expect(screen.getByRole("region", { name: "Moteur" }).elements()).toEqual([]);
  });
});
