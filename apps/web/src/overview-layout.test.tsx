// The overview of an environment at every width: its tiles, its engine, its workflows and its last
// failures laid out by the room the page has (the sidebar takes some), never wider than the
// screen, never a scroll bar that comes and goes with the data; and still while its blocks load.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";
import { page as browser } from "vitest/browser";

import {
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentEngineMockHandler,
  getReadEnvironmentHealthMockHandler,
} from "#src/api/generated/api.msw";
import type { AdminWorkflows } from "#src/api/generated/api.schemas";
import { setPreferences } from "#src/lib/preferences";
import { engine, healthFrom, manyRuns, project, up, workflows } from "#src/test-fixtures";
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
  getListEnvironmentRunsMockHandler(manyRuns(8)),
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
  await expect.element(screen.getByText("worker-1")).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Les runs de refund-order" }))
    .toBeVisible();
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

describe("the engine of the overview", () => {
  for (const [width, columns] of [
    [390, 2],
    [768, 3],
    [1280, 5],
  ] as const) {
    it(`takes ${columns} columns at ${width} px, the values of a row level whatever their labels`, async () => {
      await screenOf(width);
      const screen = await overview();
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
    const screen = await overview("large");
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

describe("the workflows of the overview", () => {
  for (const [width, kind] of [
    [360, "cards"],
    [768, "cards"],
    [1024, "cards"],
    // Just past 56rem beside the sidebar: the table already.
    [1150, "table"],
    [1280, "table"],
    [1440, "table"],
    [1920, "table"],
  ] as const) {
    it(`are ${kind === "cards" ? "cards" : "a table"} at ${width} px, with no scroll bar of their own`, async () => {
      await screenOf(width);
      const screen = await overview();
      const workflowsRegion = screen.getByRole("region", { name: "Workflows" });

      if (kind === "cards") {
        expect(workflowsRegion.getByRole("table").elements()).toEqual([]);
        const cards = workflowsRegion
          .getByRole("list", { name: "Workflows" })
          .getByRole("listitem");
        expect(cards.elements()).toHaveLength(5);
        // One column on a phone, two from a tablet.
        expect(columnsOf(cards.first().element().parentElement!)).toBe(width < 768 ? 1 : 2);
        // The whole card is the target of its link.
        const link = workflowsRegion.getByRole("link", { name: "Les runs de fulfill-order" });
        cards.first().element().scrollIntoView({ block: "center" });
        const card = box(cards.first().element());
        const hit = document.elementFromPoint(card.right - 12, card.bottom - 8);
        expect(link.element().contains(hit) || hit === link.element()).toBe(true);
      } else {
        expect(workflowsRegion.getByRole("list").elements()).toEqual([]);
        await expect.element(workflowsRegion.getByRole("table")).toBeVisible();
      }
      for (const element of region(screen, "Workflows").querySelectorAll("*")) {
        if (getComputedStyle(element).overflowX === "auto") {
          expect(element.scrollWidth, element.className).toBeLessThanOrEqual(element.clientWidth);
        }
      }
    });
  }

  for (const dates of ["relative", "absolute"] as const) {
    it(`fit their table in 56rem, the width from which the panel shows it, with ${dates} dates`, async () => {
      const screen = await overview();
      setPreferences({ dates });
      worker.use(
        getListEnvironmentWorkflowsMockHandler({
          workflows: five.workflows.map((workflow) => ({
            ...workflow,
            // A run a few seconds ago: the longest relative date, « il y a 13 secondes ».
            lastRunAt: new Date(Date.now() - 13_000).toISOString(),
          })),
        }),
      );
      await screen.queryClient.invalidateQueries();
      const table = screen.getByRole("table", { name: "Workflows" }).element() as HTMLElement;
      await expect
        .element(table)
        .toMatchTextContent(dates === "relative" ? /secondes/ : /\d{2}:\d{2}/);

      table.style.width = "min-content";
      const least = box(table).width;
      table.style.width = "";
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      expect(least).toBeLessThanOrEqual(56 * rem);
    });
  }

  it("spell out on a card what the table says in columns", async () => {
    await screenOf(390);
    const screen = await overview();
    const card = screen.getByRole("list", { name: "Workflows" }).getByRole("listitem").first();

    await expect.element(card).toMatchTextContent(/fulfill-order/);
    await expect.element(card).toMatchTextContent(/v2/);
    await expect.element(card).toMatchTextContent(/2 versions/);
    await expect.element(card).toMatchTextContent(/Préparer la commande/);
    await expect.element(card).toMatchTextContent(/24 h : 25 runs, 3 échecs/);
    await expect.element(card).toMatchTextContent(/Attend un événement/);
    await expect
      .element(screen.getByRole("list", { name: "Workflows" }).getByRole("listitem").nth(4))
      .toMatchTextContent(/désactivé/);
  });
});

describe("the last failures of the overview", () => {
  it("sit beside the workflows when both fit, under them otherwise", async () => {
    await screenOf(1920, 1080);
    const wide = await overview();
    expect(box(region(wide, "Derniers échecs")).left).toBeGreaterThan(
      box(region(wide, "Workflows")).right,
    );
    await expect
      .element(wide.getByRole("region", { name: "Workflows" }).getByRole("table"))
      .toBeVisible();
  });

  it("go under the workflows on a laptop, in two columns rather than a long line each", async () => {
    await screenOf(1440);
    const screen = await overview();
    const failures = region(screen, "Derniers échecs");

    expect(box(failures).top).toBeGreaterThan(box(region(screen, "Workflows")).bottom);
    expect(columnsOf(failures.querySelector("ul")!)).toBe(2);
  });

  for (const [width, lines] of [
    [390, 2],
    [1440, 1],
  ] as const) {
    it(`take ${lines} line${lines > 1 ? "s" : ""} each at ${width} px: the workflow, then when and how long`, async () => {
      await screenOf(width);
      const screen = await overview();
      const link = screen
        .getByRole("region", { name: "Derniers échecs" })
        .getByRole("link")
        .first();
      const slug = link.getByText("fulfill-order").element();
      const when = link.element().querySelector("time")!;

      if (lines === 2) {
        expect(box(when).top).toBeGreaterThanOrEqual(box(slug).bottom);
        // Under the workflow, not under its icon.
        expect(Math.round(box(when).left)).toBe(Math.round(box(slug).left));
      } else {
        expect(Math.abs(box(when).top - box(slug).top)).toBeLessThan(6);
      }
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
        http.get("*/projects/:projectId/environments/:environmentId/workflows", after(five)),
        http.get("*/projects/:projectId/environments/:environmentId/runs", after(manyRuns(8))),
      );
      const screen = await renderApp(page);
      const heading = (name: string) => screen.getByRole("heading", { name, level: 2 }).element();
      // Each block is there with its heading while it loads.
      await expect.element(screen.getByRole("heading", { name: "Derniers échecs" })).toBeVisible();
      const before = ["Workflows", "Derniers échecs"].map((name) => box(heading(name)).top);

      release();
      await loaded(screen);

      // At most a line of text: the counts of a workflow that wrap, which its shape cannot know.
      const now = ["Workflows", "Derniers échecs"].map((name) => box(heading(name)).top);
      for (const [index, top] of now.entries()) {
        expect(Math.abs(top - before[index]!)).toBeLessThanOrEqual(20);
      }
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
      http.get("*/projects/:projectId/environments/:environmentId/workflows", async () => {
        await held;
        return HttpResponse.json(five);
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
    await expect.element(screen.getByText("Chargement des workflows…")).toBeVisible();
    // Past the wait of a loading line: the viewer saw it.
    await expect
      .poll(() =>
        Number(getComputedStyle(screen.getByText("Chargement des workflows…").element()).opacity),
      )
      .toBe(1);
    expect(fading()).toEqual([]);

    release();

    await expect.poll(fading).toEqual(["Workflows"]);
    await loaded(screen);
    await expect.poll(fading).toEqual([]);

    // Back on the page, read before: its blocks are there at once.
    await screen.router.navigate({ to: "/" });
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();
    screen.router.history.back();
    await expect
      .element(screen.getByRole("heading", { name: "Tableau de bord de Local", level: 1 }))
      .toBeVisible();
    expect(fading()).toEqual([]);
    await loaded(screen);
    expect(fading()).toEqual([]);
  });
});
