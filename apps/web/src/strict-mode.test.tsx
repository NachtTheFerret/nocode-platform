// The pages as `pnpm dev` runs them, in StrictMode: React mounts every effect twice, and the first
// read of each query is cancelled and asked again. A focus, a subscription or a timer that does
// not clean up after itself shows here, not in the other tests, which render as a build does.
import "./styles.css";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page as browser, userEvent } from "vitest/browser";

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
  OTHER_RUN,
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

mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getCheckEnvironmentMockHandler(up),
  getReadEnvironmentEngineMockHandler(engine),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getListEnvironmentRunsMockHandler(runs),
  // Each run as itself: its id, and the workflow of its row.
  getReadEnvironmentRunMockHandler(({ params }) => ({
    ...run,
    id: String(params.runId),
    workflow: params.runId === OTHER_RUN ? "ship-order" : run.workflow,
  })),
  getReadEnvironmentStepMockHandler(step),
);

const environment = `/projects/${PROJECT}/environments/${LOCAL}`;
const key = (name: string, init: KeyboardEventInit = {}) =>
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, ...init }));

let errors: unknown[][] = [];
beforeEach(() => {
  errors = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("in StrictMode", () => {
  it("shows each page, and says nothing wrong to the console", async () => {
    for (const [path, heading] of [
      ["/", "Projets"],
      ["/settings", "Réglages"],
      [`/projects/${PROJECT}`, "Boutique"],
      [environment, "Local"],
      [`${environment}/runs`, "Runs"],
      [`${environment}/runs/${RUN}?step=label`, /fulfill-order/],
    ] as const) {
      const screen = await renderApp(path, { strict: true });
      await expect.element(screen.getByRole("heading", { name: heading, level: 1 })).toBeVisible();
      await screen.unmount();
    }
    expect(errors).toEqual([]);
  });

  it("moves through the runs with the pane, and gives the focus back to the row on Escape", async () => {
    const screen = await renderApp(`${environment}/runs`, { strict: true });
    const table = screen.getByRole("table", { name: "Runs" });
    await table.getByRole("row").nth(1).click();
    const pane = screen.getByRole("complementary", { name: "Le run choisi" });
    await expect.element(pane).toBeVisible();
    key("j");
    // Drawn with its new run, as a viewer sees it before the next key.
    await expect.element(pane.getByRole("heading", { name: "ship-order" })).toBeVisible();
    await expect.poll(() => document.activeElement?.getAttribute("data-run")).toBe(OTHER_RUN);
    key("Escape");
    await expect.element(pane).not.toBeInTheDocument();
    await expect.poll(() => document.activeElement?.getAttribute("data-run")).toBe(OTHER_RUN);
    expect(errors).toEqual([]);
  });

  it("opens the palette and the drawer, and gives the focus back as each goes", async () => {
    await browser.viewport(390, 844);
    try {
      const screen = await renderApp("/", { strict: true });
      await expect
        .element(screen.getByRole("heading", { name: "Projets", level: 1 }))
        .toBeVisible();
      const button = screen.getByRole("button", { name: "Ouvrir la navigation" });
      await button.click();
      const drawer = screen.getByRole("dialog", { name: "Navigation" });
      await expect.element(drawer).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(drawer).not.toBeInTheDocument();
      await expect.element(button).toHaveFocus();

      key("k", { ctrlKey: true });
      await expect.element(screen.getByRole("combobox")).toHaveFocus();
      await userEvent.keyboard("{Escape}");
      await expect.element(screen.getByRole("combobox")).not.toBeInTheDocument();
      await expect.element(button).toHaveFocus();
      expect(errors).toEqual([]);
    } finally {
      await browser.viewport(1280, 800);
    }
  });
});
