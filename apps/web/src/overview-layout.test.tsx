// The overview of an environment at every width: its tiles, its engine and its last failures laid
// out by the room the page has (the sidebar takes some), never wider than the screen, never a
// scroll bar that comes and goes with the data; and still while its blocks load.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";
import { page as browser } from "vitest/browser";

import {
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentEngineMockHandler,
  getReadEnvironmentErrorStatsMockHandler,
  getReadEnvironmentHealthMockHandler,
  getReadEnvironmentRunMockHandler,
} from "#src/api/generated/api.msw";
import type { AdminWorkflows } from "#src/api/generated/api.schemas";
import { setPreferences } from "#src/lib/preferences";
import { engine, healthFrom, manyRuns, project, run, up, workflows } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

/** Five workflows, one of them with three kinds of active runs: as wide as a table gets. */
const five: AdminWorkflows = {
  workflows: [
    { ...workflows.workflows[0]!, runs: { pending: 1, running: 1, waiting: 5 } },
    ...["ship-order", "send-invoice", "nightly-report", "refund-order"].map((slug, index) => ({
      ...workflows.workflows[1]!,
      slug,
      name: `Le workflow ${slug}`,
      enabled: index !== 3,
      lastRunAt: "2026-11-10T08:00:00.000Z",
    })),
  ],
};

/** The failed runs: as many as the health counts in its last hours. */
const failures = manyRuns(9);

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getReadEnvironmentHealthMockHandler(
    healthFrom({
      ...up,
      workflows: 5,
      recent: { hours: 24, runs: 30, failed: 9 },
    }),
  ),
  getReadEnvironmentEngineMockHandler(engine),
  getListEnvironmentWorkflowsMockHandler(five),
  getListEnvironmentRunsMockHandler(failures),
  // Each failure reads its run, for the step it failed at.
  getReadEnvironmentRunMockHandler(run),
);

const page = `/projects/boutique/environments/local`;

/** The screen of the test, `width` by `height`, until the test ends. */
async function screenOf(width: number, height = 900) {
  await browser.viewport(width, height);
  onTestFinished(() => browser.viewport(1280, 800));
}

type Screen = Awaited<ReturnType<typeof renderApp>>;

/**
 * Until every block shows its data: what the blocks draw invisible while they load (their shape)
 * has text too, never this.
 */
async function loaded(screen: Screen) {
  await expect
    .element(screen.getByRole("region", { name: "Derniers échecs" }).getByRole("link").nth(7))
    .toBeVisible();
  return screen;
}

/** The page, its blocks loaded, the text at `textSize` (renderApp resets it). */
async function overview(textSize?: "large") {
  const screen = await renderApp(page);
  if (textSize) {
    setPreferences({ textSize });
    await expect.poll(() => document.documentElement.dataset.textSize).toBe(textSize);
  }
  return loaded(screen);
}

const box = (element: Element) => element.getBoundingClientRect();
/** Where the text of `element` is drawn: inside its padding. */
const textBox = (element: Element) => {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range.getBoundingClientRect();
};
/** How many columns the children of `grid` take: their distinct left edges. */
const columnsOf = (grid: Element) =>
  new Set([...grid.children].map((child) => Math.round(box(child).left))).size;
const region = (screen: Screen, name: string) => screen.getByRole("region", { name }).element();
/** The tile of `label`, and the grid of the tiles. */
const tile = (screen: Screen, label: string) =>
  screen.getByRole("main").getByText(label, { exact: true }).first().element().closest("div")!;

describe("the tiles of the overview", () => {
  for (const [width, columns] of [
    [360, 2],
    [768, 3],
    [1024, 3],
    [1280, 3],
    [1440, 6],
  ] as const) {
    it(`take ${columns} columns at ${width} px, every row as tall`, async () => {
      await screenOf(width);
      const screen = await overview();
      const grid = tile(screen, "En cours").parentElement!;

      expect(columnsOf(grid)).toBe(columns);
      const heights = new Set([...grid.children].map((child) => Math.round(box(child).height)));
      expect([...heights]).toHaveLength(1);
    });
  }
});

/** The page of the database, its engine loaded, the text at `textSize`. */
async function database(textSize?: "large") {
  const screen = await renderApp(`${page}/database?tab=engine`);
  if (textSize) {
    setPreferences({ textSize });
    await expect.poll(() => document.documentElement.dataset.textSize).toBe(textSize);
  }
  await expect.element(screen.getByText("worker-1")).toBeVisible();
  return screen;
}

describe("the engine of the database page", () => {
  for (const [width, columns] of [
    [390, 2],
    [768, 3],
    [1280, 5],
  ] as const) {
    it(`takes ${columns} columns at ${width} px, the values of a row level whatever their labels`, async () => {
      await screenOf(width);
      const screen = await database();
      const grid = region(screen, "Moteur").querySelector("dl")!;
      const values = [...grid.querySelectorAll("dd")];

      expect(columnsOf(grid)).toBe(columns);
      // The values of the first row start at one height, though « Réveils en retard (plus de
      // 5 s) » may take two lines where « Baux » takes one.
      const firstRow = values.slice(0, columns === 5 ? 5 : columns);
      expect(new Set(firstRow.map((value) => Math.round(box(value).top))).size).toBe(1);
    });
  }

  it("writes its hints in the text font, on lines of their own, with icons at their size", async () => {
    const screen = await database("large");
    const engineRegion = screen.getByRole("region", { name: "Moteur" });
    const oldest = engineRegion.getByText(/^la plus vieille/).element();
    const late = engineRegion.getByText(/^dû /).element();

    for (const hint of [oldest, late]) {
      expect(getComputedStyle(hint).fontFamily).not.toMatch(/mono/i);
      expect(getComputedStyle(hint).display).toBe("block");
    }
    for (const icon of region(screen, "Moteur").querySelectorAll("dt svg")) {
      expect(box(icon).width).toBeCloseTo(box(icon).height, 0);
      expect(box(icon).width).toBeGreaterThanOrEqual(13);
    }
  });
});

describe("the last failures of the overview", () => {
  it("take the width of the page, a failure a line", async () => {
    await screenOf(1440);
    const screen = await overview();
    const failures = region(screen, "Derniers échecs");

    expect(Math.round(box(failures).width)).toBe(
      Math.round(box(screen.getByRole("region", { name: "Santé" }).element()).width),
    );
    expect(columnsOf(failures.querySelector("ul")!)).toBe(1);
  });

  for (const [width, lines] of [
    [390, 2],
    [1440, 1],
  ] as const) {
    it(`take ${lines} line${lines > 1 ? "s" : ""} each at ${width} px: the workflow, its step, its error cut to its room, when`, async () => {
      await screenOf(width);
      const screen = await overview();
      const link = screen
        .getByRole("region", { name: "Derniers échecs" })
        .getByRole("link")
        .first();
      await expect.element(link.getByTitle("answered 500")).toBeVisible();
      const slug = link.getByText("fulfill-order").element();
      const error = link.getByTitle("answered 500").element();
      const when = link.element().querySelector("time")!;

      // When it failed, at the end of the workflow's line.
      expect(Math.abs(box(when).top - box(slug).top)).toBeLessThan(6);
      expect(box(when).right).toBeGreaterThan(box(slug).right);
      if (lines === 2) {
        expect(box(error).top).toBeGreaterThanOrEqual(box(slug).bottom);
        // Under the workflow, not under its icon.
        expect(Math.round(textBox(error).left)).toBe(Math.round(box(slug).left));
      } else {
        expect(Math.abs(box(error).top - box(slug).top)).toBeLessThan(6);
        expect(box(error).left).toBeGreaterThan(box(slug).right);
        expect(box(error).right).toBeLessThanOrEqual(box(when).left);
      }
      // One line, whatever its length: the whole of it on hover.
      expect(getComputedStyle(error).whiteSpace).toBe("nowrap");
    });
  }
});

describe("the overview on a phone", () => {
  for (const width of [360, 390]) {
    it(`is never wider than a phone of ${width} px, in large text too`, async () => {
      await screenOf(width, 800);
      await overview("large");

      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    });
  }
});

/**
 * The header of a column kept for a screen reader is placed on the page, not in the table that
 * scrolls, unless that one holds it: the page was 934 px wide on a phone (test of 2026-12-16, N4).
 */
describe("the grouped errors on a phone (N4)", () => {
  it("scroll in their own box, the page no wider than the screen", async () => {
    const width = 375;
    worker.use(
      getReadEnvironmentHealthMockHandler(healthFrom({ ...up, revision: 8 })),
      getReadEnvironmentErrorStatsMockHandler({
        from: "2026-11-09T13:00:00.000Z",
        to: "2026-11-10T13:00:00.000Z",
        bucket: "1h",
        buckets: ["2026-11-10T12:00:00.000Z"],
        failed: 7,
        groups: 1,
        errors: [
          {
            workflow: "fulfill-order",
            step: "reserve",
            name: "Error",
            message: "Stock insuffisant pour la commande",
            runs: 7,
            first: "2026-11-10T12:10:00.000Z",
            last: "2026-11-10T12:29:09.000Z",
            series: [7],
          },
        ],
      }),
    );
    await screenOf(width);
    const screen = await renderApp(page);
    const header = screen.getByRole("columnheader", { name: "Runs", exact: true }).last();
    await expect.element(screen.getByText("Stock insuffisant pour la commande")).toBeVisible();

    const table = header.element().closest("table")!;
    expect(table.parentElement!.scrollWidth).toBeGreaterThan(width);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
  });
});

describe("the overview as it loads", () => {
  for (const width of [390, 1280]) {
    it(`keeps its blocks where they are as their data comes, at ${width} px`, async () => {
      await screenOf(width);
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const after =
        <T,>(data: T) =>
        async () => {
          await held;
          return HttpResponse.json(data as object);
        };
      worker.use(
        http.get("*/projects/:projectId/environments/:environmentId/engine", after(engine)),
        http.get("*/projects/:projectId/environments/:environmentId/runs", after(failures)),
      );
      const screen = await renderApp(page);
      const heading = (name: string) => screen.getByRole("heading", { name, level: 2 }).element();
      // Each block is there with its heading while it loads.
      await expect.element(screen.getByRole("heading", { name: "Derniers échecs" })).toBeVisible();
      const before = ["Derniers échecs", "Applications"].map((name) => box(heading(name)).top);

      release();
      await loaded(screen);

      // At most a line of text: what the band of the health writes as the workflows come.
      const now = ["Derniers échecs", "Applications"].map((name) => box(heading(name)).top);
      for (const [index, top] of now.entries()) {
        expect(Math.abs(top - before[index]!)).toBeLessThanOrEqual(20);
      }
    });

    it(`keeps each failure as tall as its error comes, at ${width} px`, async () => {
      await screenOf(width);
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      onTestFinished(() => release());
      worker.use(
        http.get("*/projects/:projectId/environments/:environmentId/runs/:runId", async () => {
          await held;
          return HttpResponse.json(run);
        }),
      );
      const screen = await overview();
      const failures = region(screen, "Derniers échecs");
      const height = Math.round(box(failures).height);

      release();
      // Every failure with its step and its error.
      await expect
        .poll(() => failures.querySelectorAll('[title="answered 500"]').length)
        .toBe(failures.querySelectorAll("li").length);

      expect(Math.round(box(failures).height)).toBe(height);
    });
  }
});

describe("the motion of the overview", () => {
  it("leaves nothing moving once loaded, though runs are running", async () => {
    const screen = await renderApp(page);
    delete document.documentElement.dataset.motionOff;
    await loaded(screen);

    // What appeared has done so in a moment; nothing loops.
    await expect
      .poll(() => document.getAnimations().filter((animation) => animation.playState === "running"))
      .toEqual([]);
  });

  it("fades a block in once its loading line showed, never one read at once or before", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    onTestFinished(() => release());
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/runs", async () => {
        await held;
        return HttpResponse.json(failures);
      }),
    );
    /** The blocks whose data fades in now, by their heading: their loading lines left out. */
    const fading = () =>
      document
        .getAnimations()
        .filter(
          (animation): animation is CSSAnimation =>
            animation instanceof CSSAnimation && animation.animationName === "appear",
        )
        .map((animation) => (animation.effect as KeyframeEffect).target as Element)
        .filter((target) => target.getAttribute("role") !== "status")
        .map((target) => target.closest("section")?.querySelector("h2")?.textContent);
    const screen = await renderApp(page);
    delete document.documentElement.dataset.motionOff;
    await expect.element(screen.getByText("Chargement des échecs…")).toBeVisible();
    // Past the wait of a loading line: the viewer saw it.
    await expect
      .poll(() =>
        Number(getComputedStyle(screen.getByText("Chargement des échecs…").element()).opacity),
      )
      .toBe(1);
    expect(fading()).toEqual([]);

    release();

    await expect.poll(fading).toEqual(["Derniers échecs"]);
    await loaded(screen);
    await expect.poll(fading).toEqual([]);

    // Back on the page, read before: its blocks are there at once.
    await screen.router.navigate({ to: "/" });
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();
    screen.router.history.back();
    await expect
      .element(screen.getByRole("heading", { name: "Tableau de bord", level: 1 }))
      .toBeVisible();
    expect(fading()).toEqual([]);
    await loaded(screen);
    expect(fading()).toEqual([]);
  });
});
