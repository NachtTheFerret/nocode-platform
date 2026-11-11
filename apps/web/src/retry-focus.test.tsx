// A block of a page that failed to load, then loads on « Réessayer »: the button goes away with
// the error, and the focus goes to the heading of the block, never to the document.
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import {
  getCheckEnvironmentMockHandler,
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentEngineMockHandler,
  getReadEnvironmentRunMockHandler,
  getReadEnvironmentStepMockHandler,
} from "#src/api/generated/api.msw";
import {
  engine,
  LOCAL,
  PROJECT,
  project,
  RUN,
  run,
  runs,
  step,
  up,
  workflows,
} from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getCheckEnvironmentMockHandler(up),
  getReadEnvironmentEngineMockHandler(engine),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getListEnvironmentRunsMockHandler(runs),
  getReadEnvironmentRunMockHandler(run),
  getReadEnvironmentStepMockHandler(step),
);

const environment = `/projects/${PROJECT}/environments/${LOCAL}`;
const unreachable = () =>
  HttpResponse.json(
    { statusCode: 502, problem: "unreachable", message: "did not answer" },
    { status: 502 },
  );

/** `path` answers 502 once, then `data`. */
function failsOnce(path: string, data: object) {
  let asked = 0;
  worker.use(
    http.get(path, () => {
      asked += 1;
      return asked === 1 ? unreachable() : HttpResponse.json(data);
    }),
  );
}

/** Presses « Réessayer » in `region` from the keyboard, then says what has the focus. */
async function retryIn(region: ReturnType<Awaited<ReturnType<typeof renderApp>>["getByRole"]>) {
  const retry = region.getByRole("button", { name: "Réessayer" });
  await expect.element(retry).toBeVisible();
  retry.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(retry).not.toBeInTheDocument();
}

describe("a block that loads on a retry", () => {
  for (const [name, path, data, loaded] of [
    ["Moteur", "*/projects/:projectId/environments/:environmentId/engine", engine, "worker-1"],
    [
      "Workflows",
      "*/projects/:projectId/environments/:environmentId/workflows",
      workflows,
      "Préparer la commande",
    ],
    [
      "Derniers échecs",
      "*/projects/:projectId/environments/:environmentId/runs",
      runs,
      "ship-order",
    ],
  ] as const) {
    it(`gives the focus to the heading « ${name} » of the overview`, async () => {
      failsOnce(path, data);
      const screen = await renderApp(environment);
      const region = screen.getByRole("region", { name });

      await retryIn(region);

      await expect.element(region.getByText(loaded).first()).toBeVisible();
      await expect
        .poll(() => document.activeElement)
        .toBe(region.getByRole("heading", { name, level: 2 }).element());
    });
  }

  it("gives the focus to the heading of the step of a run", async () => {
    failsOnce("*/projects/:projectId/environments/:environmentId/runs/:runId/steps/:key", step);
    const screen = await renderApp(`${environment}/runs/${RUN}?step=label`);
    const region = screen.getByRole("region", { name: "label" });

    await retryIn(region);

    await expect.element(region.getByText("Son erreur")).toBeVisible();
    await expect
      .poll(() => document.activeElement)
      .toBe(region.getByRole("heading", { name: "label", level: 2 }).element());
  });
});
