// The runs of an environment at every width: cards on a phone, the table from a tablet; the chosen
// run over the list on a tablet, beside it from a laptop; and what of it moves, and when.
import "./styles.css";
import { describe, expect, it, onTestFinished } from "vitest";
import { page as browser, userEvent } from "vitest/browser";

import {
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentRunMockHandler,
} from "#src/api/generated/api.msw";
import { setPreferences } from "#src/lib/preferences";
import { manyRuns, OTHER_RUN, project, RUN, run, runs, workflows } from "#src/test-fixtures";
import { mockApi, pollingClock, renderApp } from "#src/testing";

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getListEnvironmentRunsMockHandler(runs),
  // The pane reads each run as itself: its id, and the workflow of its row.
  getReadEnvironmentRunMockHandler(({ params }) => ({
    ...run,
    id: String(params.runId),
    workflow: params.runId === OTHER_RUN ? "ship-order" : run.workflow,
    input: { order_id: "o-1", note: "a value long enough to be wider than the pane of a tablet" },
  })),
);

const page = `/projects/boutique/environments/local/runs`;
const key = (name: string) =>
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));

/** The screen of the test, `width` by `height`, until the test ends. */
async function screenOf(width: number, height: number) {
  await browser.viewport(width, height);
  onTestFinished(() => browser.viewport(1280, 800));
}

/** What `--header-h` comes to here: the height every sticky offset reads. */
function headerHeight() {
  const probe = document.createElement("div");
  probe.style.height = "var(--header-h)";
  document.body.append(probe);
  const height = probe.getBoundingClientRect().height;
  probe.remove();
  return height;
}

const pane = (screen: Awaited<ReturnType<typeof renderApp>>) =>
  screen.getByRole("complementary", { name: "Le run choisi" });

/** The bordered box of the list: the table and its scroller, or the cards. */
const listBox = () => document.querySelector<HTMLElement>("[data-runs-list]")!;

describe("the runs on a phone", () => {
  it("are cards, each a link to the page of its run, with its menu, and no table", async () => {
    await screenOf(390, 844);
    const screen = await renderApp(page);
    const list = screen.getByRole("list", { name: "Runs" });
    await expect.element(list).toBeVisible();
    expect(screen.getByRole("table").elements()).toEqual([]);
    const card = list.getByRole("link", { name: /fulfill-order/ });
    await expect.element(card).toMatchTextContent(/Échoué/);
    // A target of a finger, whatever the density.
    expect(card.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);

    await screen.getByRole("button", { name: `Actions sur le run ${RUN}` }).click();
    await expect
      .element(browser.getByRole("menuitem", { name: "Copier l'identifiant" }))
      .toBeVisible();
    await expect
      .element(browser.getByRole("menuitem", { name: "Seulement fulfill-order" }))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");

    await card.click();
    await expect.poll(() => screen.router.state.location.pathname).toBe(`${page}/${RUN}`);
  });

  it("marks the chosen run on its card, moves it with j, and opens no pane", async () => {
    await screenOf(390, 844);
    const screen = await renderApp(`${page}?run=${OTHER_RUN}`);
    const list = screen.getByRole("list", { name: "Runs" });
    await expect
      .element(list.getByRole("link", { name: /ship-order/ }))
      .toHaveAttribute("aria-current", "true");
    expect(pane(screen).elements()).toEqual([]);

    key("k");
    await expect.poll(() => document.activeElement?.getAttribute("data-run")).toBe(RUN);
    await expect
      .element(list.getByRole("link", { name: /fulfill-order/ }))
      .toHaveAttribute("aria-current", "true");
    expect(pane(screen).elements()).toEqual([]);
  });

  it("puts the toolbar on lines of its own, and the pages side by side", async () => {
    await screenOf(360, 740);
    worker.use(getListEnvironmentRunsMockHandler({ ...manyRuns(3), next: RUN }));
    const screen = await renderApp(`${page}?after=${OTHER_RUN}&status=failed`);
    await expect.element(screen.getByRole("list", { name: "Runs" })).toBeVisible();
    // The live mode is with the heading, not in the header.
    const heading = screen.getByRole("heading", { name: "Runs", level: 1 }).element();
    const live = screen.getByRole("button", { name: /^Direct/ }).element();
    expect(document.querySelector("main header")!.contains(live)).toBe(false);
    expect(
      Math.abs(live.getBoundingClientRect().top - heading.getBoundingClientRect().top),
    ).toBeLessThan(24);
    const newer = screen.getByRole("button", { name: /Les plus récents/ }).element();
    const older = screen.getByRole("button", { name: /Runs plus anciens/ }).element();
    expect(newer.getBoundingClientRect().top).toBe(older.getBoundingClientRect().top);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(360);
  });

  for (const width of [360, 390]) {
    it(`is never wider than a phone of ${width} px, a run chosen or not`, async () => {
      await screenOf(width, 800);
      const screen = await renderApp(`${page}?run=${RUN}`);
      setPreferences({ textSize: "large" });
      await expect.element(screen.getByRole("list", { name: "Runs" })).toBeVisible();
      await expect.poll(() => document.documentElement.dataset.textSize).toBe("large");

      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    });
  }
});

describe("the runs on a tablet", () => {
  for (const [width, height] of [
    [768, 1024],
    [1024, 768],
  ] as const) {
    it(`open the chosen run over the list at ${width} px, which keeps its width, and close it back on its row`, async () => {
      await screenOf(width, height);
      const screen = await renderApp(page);
      const table = screen.getByRole("table", { name: "Runs" });
      await expect.element(table.getByRole("row").nth(2)).toBeVisible();
      const before = listBox().getBoundingClientRect().width;

      await table.getByRole("row").nth(1).click();

      await expect
        .element(pane(screen).getByRole("heading", { name: "fulfill-order" }))
        .toBeVisible();
      expect(listBox().getBoundingClientRect().width).toBe(before);
      // Against the right edge (of the page, its scroll bar kept), under the header, down to the
      // bottom of the screen.
      const box = pane(screen).element().getBoundingClientRect();
      expect(Math.round(box.right)).toBe(
        Math.round(document.querySelector("main")!.getBoundingClientRect().right),
      );
      expect(Math.round(box.top)).toBe(Math.round(headerHeight()));
      expect(Math.round(box.bottom)).toBe(height);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);

      await pane(screen).getByRole("button", { name: "Run suivant" }).click();
      await expect.poll(() => screen.router.state.location.search).toHaveProperty("run", OTHER_RUN);
      await userEvent.keyboard("{Escape}");

      await expect.element(pane(screen)).not.toBeInTheDocument();
      await expect.poll(() => document.activeElement?.getAttribute("data-run")).toBe(OTHER_RUN);
    });
  }
});

describe("the runs on a laptop", () => {
  it("open the chosen run beside the list, as tall as the screen under the header", async () => {
    await screenOf(1280, 800);
    const screen = await renderApp(page);
    const table = screen.getByRole("table", { name: "Runs" });
    await expect.element(table.getByRole("row").nth(2)).toBeVisible();
    const before = listBox().getBoundingClientRect();

    await table.getByRole("row").nth(1).click();

    await expect
      .element(pane(screen).getByRole("heading", { name: "fulfill-order" }))
      .toBeVisible();
    const box = pane(screen).element().getBoundingClientRect();
    const list = listBox().getBoundingClientRect();
    expect(list.width).toBeLessThan(before.width);
    expect(box.left).toBeGreaterThanOrEqual(list.right);
    expect(Math.round(box.top)).toBe(Math.round(headerHeight()));
    expect(Math.round(box.bottom)).toBe(800);
    // The start and the duration of a run stay in sight beside it.
    for (const name of ["Statut", "Workflow", "Démarré", "Durée"]) {
      const header = screen.getByRole("columnheader", { name }).element().getBoundingClientRect();
      expect(header.right, name).toBeLessThanOrEqual(list.right - 40);
    }
  });
});

describe("the width of the pane", () => {
  it("follows its edge, the list giving it the room beside it, and holds over the list on a tablet", async () => {
    await screenOf(1440, 900);
    const screen = await renderApp(`${page}?run=${RUN}`);
    await expect
      .element(pane(screen).getByRole("heading", { name: "fulfill-order" }))
      .toBeVisible();
    // The pane and the list are two requests: the run may be read before the list is.
    await expect
      .element(screen.getByRole("table", { name: "Runs" }).getByRole("row").nth(2))
      .toBeVisible();
    const width = (pane: Element) => pane.getBoundingClientRect().width;
    const own = width(pane(screen).element());
    const list = width(listBox());

    screen.getByRole("separator", { name: "Largeur du panneau du run" }).element().focus();
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}");

    // Within a pixel: the width it starts from is rounded.
    await expect
      .poll(() => Math.abs(width(pane(screen).element()) - own - 48))
      .toBeLessThanOrEqual(1);
    expect(Math.abs(width(listBox()) - list + 48)).toBeLessThanOrEqual(1);
    await screen.unmount();

    await screenOf(1024, 768);
    const tablet = await renderApp(`${page}?run=${RUN}`, { keepPreferences: true });
    await expect
      .element(pane(tablet).getByRole("heading", { name: "fulfill-order" }))
      .toBeVisible();
    expect(Math.abs(width(pane(tablet).element()) - own - 48)).toBeLessThanOrEqual(1);
  });
});

describe("the motion of the list", () => {
  /** What moves on the page now, by name. */
  const moving = () =>
    document
      .getAnimations()
      .filter((animation) => animation.playState === "running")
      .map((animation) => (animation as CSSAnimation).animationName ?? "transition");

  it("slides the pane in as it opens, never as it goes to another run, and leaves nothing moving", async () => {
    const screen = await renderApp(page);
    delete document.documentElement.dataset.motionOff;
    const table = screen.getByRole("table", { name: "Runs" });
    await expect.element(table.getByRole("row").nth(2)).toBeVisible();

    await table.getByRole("row").nth(1).click();
    await expect.element(pane(screen)).toBeVisible();
    expect(moving()).toContain("peek-in");
    await expect.poll(() => moving()).toEqual([]);

    for (let press = 0; press < 5; press++) {
      key(press % 2 ? "k" : "j");
    }
    await expect.poll(() => screen.router.state.location.search).toHaveProperty("run", OTHER_RUN);
    expect(moving()).not.toContain("peek-in");
    // No row moves as the highlight goes through it: it keeps up with the keys.
    const onRows = document
      .getAnimations()
      .filter((animation) =>
        ((animation.effect as KeyframeEffect | null)?.target as Element | null)?.closest("tr"),
      );
    expect(onRows).toEqual([]);
    // What changed of the buttons of the pane (one is off at an end) is done in a moment: as its
    // styles say, not by the clock, which a slow machine is behind.
    for (const animation of document.getAnimations()) {
      if (animation instanceof CSSTransition) {
        expect(animation.effect?.getComputedTiming().endTime).toBeLessThanOrEqual(200);
      }
    }
    await expect.poll(() => moving()).toEqual([]);
  });

  it("lights the menu of a row at once as the pointer comes over the row: nothing in it fades", async () => {
    const screen = await renderApp(page);
    delete document.documentElement.dataset.motionOff;
    const table = screen.getByRole("table", { name: "Runs" });
    await expect.element(table.getByRole("row").nth(2)).toBeVisible();
    await expect.poll(() => moving()).toEqual([]);

    await userEvent.hover(table.getByRole("row").nth(2).getByRole("cell").first());

    const onRows = document
      .getAnimations()
      .filter((animation) =>
        ((animation.effect as KeyframeEffect | null)?.target as Element | null)?.closest("tr"),
      )
      .map((animation) => (animation as CSSTransition).transitionProperty);
    expect(onRows).toEqual([]);
  });

  it("turns the refresh icon for a read the viewer asked for, never for a live one", async () => {
    let release = () => {};
    let reads = 0;
    worker.use(
      getListEnvironmentRunsMockHandler(async () => {
        reads += 1;
        if (reads > 1) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return runs;
      }),
    );
    const clock = pollingClock();
    const screen = await renderApp(page);
    delete document.documentElement.dataset.motionOff;
    await expect.element(screen.getByRole("table", { name: "Runs" })).toBeVisible();
    setPreferences({ live: 2 });

    // A live read, held: nothing turns while it lasts.
    await clock.until(() => reads === 2, 2000);
    // (The rows dim, past a short wait: that is no turn.)
    expect(moving()).not.toContain("spin");
    release();

    setPreferences({ live: 0 });
    await screen.getByRole("button", { name: "Relire maintenant" }).click();
    await expect.poll(() => moving()).toContain("spin");
    release();
    // It ends its turn, then stops.
    await expect.poll(() => moving(), { timeout: 2000 }).toEqual([]);
  });
});
