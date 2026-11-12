import "./styles.css";
import { describe, expect, it } from "vitest";

import {
  getListProjectsMockHandler,
  getReadEnvironmentEngineMockHandler,
  getReadEnvironmentHealthMockHandler,
} from "#src/api/generated/api.msw";
import { engine, healthFrom, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getReadEnvironmentEngineMockHandler(engine),
);

const page = "/projects/boutique/environments/local/database";

describe("the database of an environment", () => {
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

  it("says how far its clock is from the tool's, past 5 s", async () => {
    worker.use(
      getReadEnvironmentEngineMockHandler({
        ...engine,
        now: new Date(Date.now() + 12_000).toISOString(),
      }),
    );
    const screen = await renderApp(page);

    await expect
      .element(screen.getByText(/^L'horloge de la base avance de 1\d(,\d)? s sur celle de l'outil/))
      .toBeVisible();
  });

  it("says nothing of a clock within 5 s of the tool's", async () => {
    worker.use(getReadEnvironmentEngineMockHandler({ ...engine, now: new Date().toISOString() }));
    const screen = await renderApp(page);

    await expect
      .element(screen.getByRole("region", { name: "Moteur" }).getByText("worker-1"))
      .toBeVisible();
    expect(screen.getByText(/^L'horloge de la base/).elements()).toEqual([]);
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
