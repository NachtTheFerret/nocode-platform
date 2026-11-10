import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";

import {
  getReadEnvironmentRunMockHandler,
  getReadEnvironmentStepMockHandler,
} from "#src/api/generated/api.msw";
import { LOCAL, PROJECT, RUN, run, step } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const worker = mockApi(
  getReadEnvironmentRunMockHandler(run),
  getReadEnvironmentStepMockHandler(step),
);

const page = `/projects/${PROJECT}/environments/${LOCAL}/runs/${RUN}`;

describe("the page of a run", () => {
  it("shows the run, how it failed, and its steps", async () => {
    const screen = await renderApp(page);

    await expect.element(screen.getByRole("heading", { name: "fulfill-order · v1" })).toBeVisible();
    await expect
      .element(screen.getByText("POST https://carrier.example/labels answered 500"))
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: /^reserve/ }))
      .toMatchTextContent(/1 essai/);
    await expect
      .element(screen.getByRole("link", { name: /^label/ }))
      .toMatchTextContent(/3 essais/);
  });

  it("opens a step, with what it worked on and how it failed", async () => {
    const screen = await renderApp(page);

    await screen.getByRole("link", { name: /^label/ }).click();

    await expect.element(screen.getByRole("heading", { name: "label", level: 2 })).toBeVisible();
    await expect.element(screen.getByText("Ce sur quoi elle a travaillé")).toBeVisible();
    await expect.element(screen.getByText(/carrier\.example\/labels"/)).toBeVisible();
    await expect.element(screen.getByText("answered 500", { exact: true })).toBeVisible();
  });

  it("says when the journal kept nothing of a step", async () => {
    worker.use(
      getReadEnvironmentStepMockHandler({ ...step, input: null, output: null, error: null }),
    );
    const screen = await renderApp(`${page}?step=label`);

    await expect
      .element(screen.getByText("Le journal n'a rien gardé d'autre de cette étape."))
      .toBeVisible();
  });

  it("reads a run again while it is not finished", async () => {
    let reads = 0;
    worker.use(
      getReadEnvironmentRunMockHandler(() => {
        reads += 1;
        return reads === 1
          ? { ...run, status: "running", finishedAt: null, error: null }
          : { ...run, status: "completed", error: null };
      }),
    );
    const screen = await renderApp(page);

    await expect.element(screen.getByText("En cours", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByText("Terminé", { exact: true }), { timeout: 5000 })
      .toBeVisible();
  });

  it("keeps the run when reading it again fails, says so, and reads it again", async () => {
    let reads = 0;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/runs/:runId", () => {
        reads += 1;
        if (reads === 1) {
          return HttpResponse.json({ ...run, status: "running", finishedAt: null, error: null });
        }
        if (reads === 2) {
          return HttpResponse.json(
            { statusCode: 502, problem: "unreachable", message: "did not answer" },
            { status: 502 },
          );
        }
        return HttpResponse.json({ ...run, status: "completed", error: null });
      }),
    );
    const screen = await renderApp(page);
    await expect.element(screen.getByText("En cours", { exact: true })).toBeVisible();

    const notice = screen.getByRole("status");
    await expect.element(notice, { timeout: 5000 }).toMatchTextContent(/Injoignable/);
    await expect.element(screen.getByRole("heading", { name: "fulfill-order · v1" })).toBeVisible();
    await expect
      .element(screen.getByText("Terminé", { exact: true }), { timeout: 5000 })
      .toBeVisible();
    await expect.element(notice).not.toBeInTheDocument();
  });

  it("says a run the environment does not have", async () => {
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/runs/:runId", () =>
        HttpResponse.json({ statusCode: 404, message: "Nothing" }, { status: 404 }),
      ),
    );
    const screen = await renderApp(page);

    await expect.element(screen.getByRole("heading", { name: "Run introuvable" })).toBeVisible();
  });

  it("says what is wrong with an environment that does not answer", async () => {
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/runs/:runId", () =>
        HttpResponse.json(
          { statusCode: 502, problem: "unreachable", message: "did not answer" },
          { status: 502 },
        ),
      ),
    );
    const screen = await renderApp(page);

    await expect.element(screen.getByRole("alert")).toMatchTextContent(/Injoignable/);
  });
});
