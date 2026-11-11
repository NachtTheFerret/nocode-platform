// The styles of the app: some tests check what a viewer sees of the focus.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { page as browser, userEvent } from "vitest/browser";

import { getReadEnvironmentRunQueryKey } from "#src/api/generated/api";
import {
  getCheckEnvironmentMockHandler,
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentEngineMockHandler,
  getReadEnvironmentRunMockHandler,
} from "#src/api/generated/api.msw";
import { POLL_MS } from "#src/lib/polling";
import {
  getPreferences,
  PREFERENCES_KEY,
  setPreferences,
  setTablePreferences,
} from "#src/lib/preferences";
import {
  engine,
  LOCAL,
  manyRuns,
  OTHER_RUN,
  project,
  PROJECT,
  RUN,
  run,
  runs,
  up,
  workflows,
} from "#src/test-fixtures";
import { mockApi, pollingClock, renderApp } from "#src/testing";

const PRODUCTION_RUN = "0198f0b2-0000-7000-8000-0000000000ee";
const NEW_RUN = "0198f0b2-0000-7000-8000-0000000000ff";

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getCheckEnvironmentMockHandler(up),
  getReadEnvironmentEngineMockHandler(engine),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getListEnvironmentRunsMockHandler(runs),
  getReadEnvironmentRunMockHandler(run),
);

const page = `/projects/boutique/environments/local/runs`;
const key = (name: string) =>
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
const many = manyRuns;

/** A response the test holds until it calls `release`. */
function hold() {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
}

/** The pane reads each run as itself: its id, and the workflow of its row. */
const eachRun = getReadEnvironmentRunMockHandler(({ params }) => ({
  ...run,
  id: String(params.runId),
  workflow: params.runId === OTHER_RUN ? "ship-order" : run.workflow,
}));

const pane = (screen: Awaited<ReturnType<typeof renderApp>>) =>
  screen.getByRole("complementary", { name: "Le run choisi" });

/** A screen of `width` × `height` until the test ends. */
async function screenOf(width: number, height: number) {
  await browser.viewport(width, height);
  onTestFinished(() => browser.viewport(1280, 800));
}

/** Two frames, then a moment: what a scroll of the page set off (a popup that closes) is done. */
const settle = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 200)));
  });

describe("the runs of an environment", () => {
  it("writes a link of before identifiers, by ids, again with the identifiers, its filter kept", async () => {
    const screen = await renderApp(
      `/projects/${PROJECT}/environments/${LOCAL}/runs?workflow=fulfill-order`,
    );

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/boutique/environments/local/runs");
    expect(screen.router.state.location.search).toMatchObject({ workflow: "fulfill-order" });
    await expect
      .element(screen.getByRole("table", { name: "Runs" }))
      .toMatchTextContent(/fulfill-order/);
    // The way back skips the address of ids: it was replaced, not pushed.
    expect(screen.router.history.length).toBe(1);
  });

  it("lists them in a table, their status in words and icons, the most recent first", async () => {
    const screen = await renderApp(page);
    const table = screen.getByRole("table", { name: "Runs" });

    await expect.element(table.getByRole("row").nth(1)).toMatchTextContent(/Échoué.*fulfill-order/);
    await expect
      .element(table.getByRole("row").nth(2))
      .toMatchTextContent(/Attend un événement.*ship-order/);
    await expect
      .element(table.getByRole("columnheader", { name: /Démarré/ }))
      .toHaveAttribute("aria-sort", "descending");
  });

  it("filters by status from its chip, asks the project for these only, and never offers the pause", async () => {
    let asked = "";
    worker.use(
      getListEnvironmentRunsMockHandler(({ request }) => {
        asked = new URL(request.url).search;
        return runs;
      }),
    );
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("table", { name: "Runs" })).toBeVisible();

    await screen.getByRole("button", { name: /Statut/ }).click();
    expect(screen.getByRole("menuitemradio", { name: "En pause" }).elements()).toEqual([]);
    await screen.getByRole("menuitemradio", { name: "Échoué" }).click();

    await expect.poll(() => asked).toContain("status=failed");
    await screen.getByRole("button", { name: "Retirer le filtre Statut" }).click();
    await expect.poll(() => asked).not.toContain("status=");
  });

  it("pages to the older runs, then back to the most recent", async () => {
    let after: string | null = null;
    worker.use(
      getListEnvironmentRunsMockHandler(({ request }) => {
        after = new URL(request.url).searchParams.get("after");
        return after ? { runs: [runs.runs[1]!], next: null } : { runs: [runs.runs[0]!], next: RUN };
      }),
    );
    const screen = await renderApp(page);

    await screen.getByRole("button", { name: /Runs plus anciens/ }).click();
    await expect.poll(() => after).toBe(RUN);
    await expect
      .element(screen.getByRole("table", { name: "Runs" }))
      .toMatchTextContent(/ship-order/);
    await screen.getByRole("button", { name: /Les plus récents/ }).click();
    await expect.poll(() => after).toBeNull();
  });

  it("says when no run matches, with the way to remove the filters", async () => {
    worker.use(getListEnvironmentRunsMockHandler({ runs: [], next: null }));
    const screen = await renderApp(`${page}?status=failed`);

    await expect.element(screen.getByText(/Aucun run avec ces filtres/)).toBeVisible();
    await screen.getByRole("button", { name: "Retirer les filtres" }).click();
    await expect.element(screen.getByText(/Aucun run pour l'instant/)).toBeVisible();
  });

  it("opens the chosen run beside the list, with why it is where it is", async () => {
    const screen = await renderApp(page);

    await screen.getByRole("table", { name: "Runs" }).getByRole("row").nth(1).click();

    const pane = screen.getByRole("complementary", { name: "Le run choisi" });
    await expect
      .element(pane.getByText(/Échoué à l'étape label après 3 essais : answered 500/))
      .toBeVisible();
    await expect.element(pane.getByText("order.created")).toBeVisible();
  });

  it("moves through the runs with j and k, the pane following, and closes it with Escape", async () => {
    worker.use(eachRun);
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("table", { name: "Runs" })).toBeVisible();

    key("j");
    await expect
      .poll(
        () =>
          new URLSearchParams(location.search).get("run") ??
          document.querySelector('[aria-selected="true"]')?.getAttribute("data-run"),
      )
      .toBe(RUN);
    await expect
      .element(pane(screen).getByRole("heading", { name: "fulfill-order" }))
      .toBeVisible();
    key("j");
    await expect
      .poll(() => document.querySelector('tr[aria-selected="true"]')?.getAttribute("data-run"))
      .toBe(OTHER_RUN);
    await expect.element(pane(screen).getByRole("heading", { name: "ship-order" })).toBeVisible();
    key("k");
    await expect
      .poll(() => document.querySelector('tr[aria-selected="true"]')?.getAttribute("data-run"))
      .toBe(RUN);
    await expect
      .element(pane(screen).getByRole("heading", { name: "fulfill-order" }))
      .toBeVisible();
    key("Escape");
    await expect.element(pane(screen)).not.toBeInTheDocument();
  });

  it("keeps the page where it is when a run is chosen: a click, j, k, Escape", async () => {
    const list = many(50);
    worker.use(getListEnvironmentRunsMockHandler(list));
    const screen = await renderApp(page);
    const rows = screen.getByRole("table", { name: "Runs" }).getByRole("row");
    await expect.element(rows.nth(50)).toBeInTheDocument();
    /** Once the router has shown what the URL now says, and the browser has drawn it. */
    const shown = () =>
      new Promise<void>((resolve) => {
        const stop = screen.router.subscribe("onResolved", () => {
          stop();
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        });
      });

    window.scrollTo(0, 1200);
    expect(window.scrollY).toBeGreaterThan(0);
    const top = (row: number) => Math.round(rows.nth(row).element().getBoundingClientRect().top);
    const before = top(35);
    let resolved = shown();
    await rows.nth(35).click();
    await resolved;
    expect(screen.router.state.location.search).toHaveProperty("run", list.runs[34]!.id);
    // The row stays under the pointer: the pane beside the list may make what is above it taller
    // (the toolbar wraps), and the browser keeps the row in place.
    expect(window.scrollY).toBeGreaterThan(0);
    expect(Math.abs(top(35) - before)).toBeLessThanOrEqual(1);

    // The keys move the choice in place: the page scrolls only to keep the row in sight.
    for (const [press, row] of [
      ["j", 36],
      ["k", 35],
    ] as const) {
      const scrolled = window.scrollY;
      resolved = shown();
      key(press);
      await resolved;
      expect(screen.router.state.location.search).toHaveProperty("run", list.runs[row - 1]!.id);
      expect(Math.abs(window.scrollY - scrolled), press).toBeLessThanOrEqual(1);
    }
    const scrolled = window.scrollY;
    resolved = shown();
    key("Escape");
    await resolved;
    expect(screen.router.state.location.search).not.toHaveProperty("run");
    expect(Math.abs(window.scrollY - scrolled)).toBeLessThanOrEqual(1);
  });

  it("says the list loads, not that there is no run, while the list without filters loads", async () => {
    const { held, release } = hold();
    worker.use(
      getListEnvironmentRunsMockHandler(async ({ request }) => {
        if (new URL(request.url).searchParams.has("status")) {
          return { runs: [], next: null };
        }
        await held;
        return runs;
      }),
    );
    const screen = await renderApp(`${page}?status=failed`);
    await expect.element(screen.getByText(/Aucun run avec ces filtres/)).toBeVisible();

    await screen.getByRole("button", { name: "Retirer les filtres" }).click();

    await expect.element(screen.getByText("Chargement des runs…")).toBeVisible();
    expect(screen.getByText(/Aucun run/).elements()).toEqual([]);
    release();
    await expect
      .element(screen.getByRole("table", { name: "Runs" }))
      .toMatchTextContent(/fulfill-order/);
  });

  it("moves between the rows with the arrows, one-key shortcuts off, and peeks one with Space", async () => {
    worker.use(eachRun);
    const screen = await renderApp(page);
    setPreferences({ shortcuts: false });
    const rows = screen.getByRole("table", { name: "Runs" }).getByRole("row");
    await expect.element(rows.nth(2)).toBeVisible();

    rows.nth(1).element().focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.getAttribute("data-run")).toBe(OTHER_RUN);
    await userEvent.keyboard("[Space]");

    await expect.poll(() => screen.router.state.location.search).toHaveProperty("run", OTHER_RUN);
    await expect.element(pane(screen).getByRole("heading", { name: "ship-order" })).toBeVisible();
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement?.getAttribute("data-run")).toBe(RUN);
  });

  it("lists the pinned columns first in its panel, as the table shows them, and moves them", async () => {
    const screen = await renderApp(page);
    setTablePreferences("runs", { order: [], hidden: [], sizes: {}, pinned: ["duration", "id"] });
    const headers = screen.getByRole("columnheader");
    await expect.element(headers.first()).toHaveAccessibleName("Durée");

    await screen.getByRole("button", { name: /Colonnes : afficher/ }).click();
    const items = screen.getByRole("dialog").getByRole("listitem");
    await expect.element(items.nth(0)).toHaveTextContent("Durée");
    await expect.element(items.nth(1)).toHaveTextContent("Id");
    await expect.element(items.nth(2)).toHaveTextContent("Statut");

    await screen.getByRole("button", { name: "Descendre Durée" }).click();
    await expect.element(headers.first()).toHaveAccessibleName("Id");
    await expect.element(items.nth(0)).toHaveTextContent("Id");
    expect(getPreferences().tables.runs?.pinned).toEqual(["id", "duration"]);

    // An unpinned column does not go above the pinned ones: its arrow says so.
    await expect
      .element(screen.getByRole("button", { name: "Monter Statut" }))
      .toHaveAttribute("aria-disabled", "true");
    await expect
      .element(screen.getByRole("button", { name: "Monter Id" }))
      .toHaveAttribute("aria-disabled", "true");
    await expect
      .element(screen.getByRole("button", { name: "Descendre Durée" }))
      .toHaveAttribute("aria-disabled", "true");
    await expect
      .element(screen.getByRole("button", { name: "Descendre Statut" }))
      .not.toHaveAttribute("aria-disabled", "true");
    await expect.element(headers.nth(2)).toHaveAccessibleName("Statut");
  });

  it("sizes a column from the keyboard with the arrows of its separator, within its bounds, and keeps the width", async () => {
    const screen = await renderApp(page);
    const separator = screen.getByRole("separator", { name: "Largeur de la colonne Workflow" });
    await expect.element(separator).toBeInTheDocument();
    const width = Number(separator.element().getAttribute("aria-valuenow"));
    const saved = () =>
      JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? "{}").tables?.runs?.sizes?.workflow;

    separator.element().focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(separator).toHaveAttribute("aria-valuenow", String(width + 16));
    expect(saved()).toBe(width + 16);
    const header = screen.getByRole("columnheader", { name: "Workflow" });
    expect((header.element() as HTMLElement).style.width).toBe(`${width + 16}px`);

    // Never wider than it says it may be, nor narrower.
    const max = Number(separator.element().getAttribute("aria-valuemax"));
    setTablePreferences("runs", {
      order: [],
      hidden: [],
      sizes: { workflow: max - 8 },
      pinned: [],
    });
    separator.element().focus();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    await expect.element(separator).toHaveAttribute("aria-valuenow", String(max));
    expect(saved()).toBe(max);
    const min = Number(separator.element().getAttribute("aria-valuemin"));
    setTablePreferences("runs", {
      order: [],
      hidden: [],
      sizes: { workflow: min + 8 },
      pinned: [],
    });
    separator.element().focus();
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    await expect.element(separator).toHaveAttribute("aria-valuenow", String(min));
  });

  it("gives the rows one stop of Tab and the menu of the row one more, then leaves the table", async () => {
    worker.use(getListEnvironmentRunsMockHandler({ ...many(3), next: RUN }));
    const screen = await renderApp(page);
    const table = screen.getByRole("table", { name: "Runs" });
    await expect.element(table.getByRole("row").nth(3)).toBeVisible();
    const second = many(3).runs[1]!.id;
    const menuOf = (id: string) =>
      screen.getByRole("button", { name: `Actions sur le run ${id}` }).element();

    screen
      .getByRole("button", { name: /Colonnes : afficher/ })
      .element()
      .focus();
    await userEvent.tab();
    expect(document.activeElement?.getAttribute("data-run")).toBe(many(3).runs[0]!.id);
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.tab();
    expect(document.activeElement).toBe(menuOf(second));
    await userEvent.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: /Runs plus anciens/ }).element(),
    );

    // Back in: the row that had the focus, through its menu.
    await userEvent.tab({ shift: true });
    expect(document.activeElement).toBe(menuOf(second));
    await userEvent.tab({ shift: true });
    expect(document.activeElement?.getAttribute("data-run")).toBe(second);
  });

  it("goes to the overview with g then o and back with g then r, not when the second key comes a second later", async () => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    try {
      const screen = await renderApp(page);
      await expect.element(screen.getByRole("table", { name: "Runs" })).toBeVisible();
      screen.getByRole("heading", { name: "Runs", level: 1 }).element().focus();

      await userEvent.keyboard("g");
      vi.advanceTimersByTime(1100);
      await userEvent.keyboard("o");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(screen.router.state.location.pathname).toBe(page);

      await userEvent.keyboard("go");
      await expect
        .poll(() => screen.router.state.location.pathname)
        .toBe(`/projects/boutique/environments/local`);
      await expect
        .poll(() => document.activeElement === document.querySelector("main h1"))
        .toBe(true);
      await userEvent.keyboard("gr");
      await expect.poll(() => screen.router.state.location.pathname).toBe(page);
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes to the next and the previous run from the buttons of the pane, which stop at the ends", async () => {
    worker.use(eachRun);
    const screen = await renderApp(`${page}?run=${RUN}`);
    const next = pane(screen).getByRole("button", { name: "Run suivant" });
    const previous = pane(screen).getByRole("button", { name: "Run précédent" });
    await expect.element(previous).toHaveAttribute("aria-disabled", "true");

    await next.click();

    await expect.poll(() => screen.router.state.location.search).toHaveProperty("run", OTHER_RUN);
    await expect.element(pane(screen).getByRole("heading", { name: "ship-order" })).toBeVisible();
    await expect.element(next).toHaveAttribute("aria-disabled", "true");
    // The focus stays on the button: another press goes on, never into the run.
    expect(document.activeElement).toBe(next.element());
    await previous.click();
    await expect.poll(() => screen.router.state.location.search).toHaveProperty("run", RUN);
  });

  it("draws the status of a row on the line of the other cells", async () => {
    const screen = await renderApp(page);
    const row = screen.getByRole("table", { name: "Runs" }).getByRole("row").nth(1);
    await expect.element(row).toBeVisible();
    const middleOf = (text: string) => {
      const node = [...row.element().querySelectorAll("span, code")].find(
        (element) => element.childNodes.length === 1 && element.textContent === text,
      )!;
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      return box.top + box.height / 2;
    };

    expect(Math.abs(middleOf("Échoué") - middleOf("fulfill-order"))).toBeLessThanOrEqual(1);
  });

  it("shows new runs on demand instead of pushing the rows away", async () => {
    let more = false;
    worker.use(
      getListEnvironmentRunsMockHandler(() =>
        more
          ? {
              runs: [
                {
                  ...runs.runs[0]!,
                  id: NEW_RUN,
                  status: "running",
                  finishedAt: null,
                },
                ...runs.runs,
              ],
              next: null,
            }
          : runs,
      ),
    );
    const clock = pollingClock();
    const screen = await renderApp(page);
    const table = screen.getByRole("table", { name: "Runs" });
    await expect.element(table.getByRole("row").nth(2)).toBeVisible();
    const top = () => table.getByRole("row").nth(1).element().getBoundingClientRect().top;
    const before = top();
    setPreferences({ live: 2 });

    more = true;
    const pill = screen.getByRole("button", { name: "1 nouveau run : l'afficher" });
    await clock.until(() => pill.query(), 2000);
    // Said to a screen reader as it comes, not only shown.
    expect(pill.element().closest('[role="status"]')).not.toBeNull();
    // Over the top of the table, out of the flow: the row under the pointer stays where it was.
    expect(Math.abs(top() - before)).toBeLessThanOrEqual(0.5);
    expect(table.getByRole("row").elements()).toHaveLength(3);
    await pill.click();
    await expect.poll(() => table.getByRole("row").elements().length).toBe(4);
    // What it showed is marked a moment, as a change.
    await expect.element(table.getByRole("row").nth(1)).toHaveAttribute("data-change", "added");
  });

  it("keeps the pill in sight under the header while the list is scrolled", async () => {
    let more = false;
    const list = manyRuns(50);
    worker.use(
      getListEnvironmentRunsMockHandler(() =>
        more ? { runs: [{ ...list.runs[0]!, id: NEW_RUN }, ...list.runs], next: null } : list,
      ),
    );
    const screen = await renderApp(page);
    await expect
      .element(screen.getByRole("table", { name: "Runs" }).getByRole("row").nth(50))
      .toBeInTheDocument();
    window.scrollTo(0, 1200);

    more = true;
    await screen.getByRole("button", { name: "Relire maintenant" }).click();
    const pill = screen.getByRole("button", { name: "1 nouveau run : l'afficher" });
    await expect.element(pill).toBeVisible();
    const header = document.querySelector("main header")!.getBoundingClientRect();
    const box = pill.element().getBoundingClientRect();
    expect(box.top).toBeGreaterThanOrEqual(header.bottom);
    expect(box.bottom).toBeLessThan(innerHeight);
    // Shown, the new run is at the top, in sight.
    await pill.click();
    await expect.poll(() => window.scrollY).toBe(0);
  });

  it("marks a run whose status changed since the last read, for a moment", async () => {
    let status: "running" | "completed" = "running";
    worker.use(
      getListEnvironmentRunsMockHandler(() => ({
        runs: [{ ...runs.runs[0]!, status, finishedAt: null }],
        next: null,
      })),
    );
    const screen = await renderApp(page);
    const row = screen.getByRole("table", { name: "Runs" }).getByRole("row").nth(1);
    await expect.element(row).toMatchTextContent(/En cours/);
    expect(row.element().hasAttribute("data-change")).toBe(false);

    status = "completed";
    await screen.getByRole("button", { name: "Relire maintenant" }).click();

    await expect.element(row).toHaveAttribute("data-change", "changed");
    await expect.element(row).toMatchTextContent(/Terminé/);
    await expect
      .poll(() => row.element().hasAttribute("data-change"), { timeout: 3000 })
      .toBe(false);
  });

  it("says a run that started between two ticks of the clock started, not that it will", async () => {
    let startedAt: string | undefined;
    let more = false;
    worker.use(
      getListEnvironmentRunsMockHandler(() => {
        if (!more) {
          return runs;
        }
        // Later than the clock of the page, which moves every 15 s.
        startedAt ??= new Date().toISOString();
        return {
          runs: [
            {
              ...runs.runs[0]!,
              id: NEW_RUN,
              status: "running",
              createdAt: startedAt,
              finishedAt: null,
            },
            ...runs.runs,
          ],
          next: null,
        };
      }),
    );
    const clock = pollingClock();
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("table", { name: "Runs" })).toBeVisible();
    setPreferences({ live: 2 });

    more = true;
    const pill = screen.getByRole("button", { name: "1 nouveau run : l'afficher" });
    await clock.until(() => pill.query(), 2000);
    await pill.click();

    const row = screen
      .getByRole("table", { name: "Runs" })
      .getByRole("row")
      .filter({ hasText: "En cours" });
    await expect.element(row).toBeVisible();
    expect(row.element().querySelector("time")?.textContent).toMatch(/^(il y a|maintenant)/);
  });

  it("leaves Enter to the button that has the focus: the menu of a row opens, the run does not", async () => {
    const screen = await renderApp(page);
    await screen.getByRole("table", { name: "Runs" }).getByRole("row").nth(1).click();
    const before = screen.router.state.location.pathname;

    screen
      .getByRole("button", { name: `Actions sur le run ${RUN}` })
      .element()
      .focus();
    await userEvent.keyboard("{Enter}");

    await expect
      .element(screen.getByRole("menuitem", { name: "Copier l'identifiant" }))
      .toBeVisible();
    expect(screen.router.state.location.pathname).toBe(before);
  });

  it("opens one menu for the run of its button, and gives the focus back to that button", async () => {
    worker.use(eachRun);
    const screen = await renderApp(page);
    const trigger = screen.getByRole("button", { name: `Actions sur le run ${OTHER_RUN}` });
    await expect.element(trigger).toBeInTheDocument();

    trigger.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(browser.getByRole("menuitem", { name: "Seulement ship-order" }))
      .toBeVisible();
    await expect.element(trigger).toHaveAttribute("aria-expanded", "true");
    await userEvent.keyboard("{Escape}");

    await expect.element(browser.getByRole("menu")).not.toBeInTheDocument();
    await expect.poll(() => document.activeElement).toBe(trigger.element());
    // The other run, from its own button: the same menu, for it.
    await screen.getByRole("button", { name: `Actions sur le run ${RUN}` }).click();
    await expect
      .element(browser.getByRole("menuitem", { name: "Seulement fulfill-order" }))
      .toBeVisible();
    await browser.getByRole("menuitem", { name: "Seulement fulfill-order" }).click();
    await expect
      .poll(() => screen.router.state.location.search)
      .toHaveProperty("workflow", "fulfill-order");
  });

  it("opens the chosen run with Enter from its row", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("table", { name: "Runs" })).toBeVisible();

    key("j");
    await expect.poll(() => document.activeElement?.getAttribute("data-run")).toBe(RUN);
    await userEvent.keyboard("{Enter}");

    await expect.poll(() => screen.router.state.location.pathname).toContain(`/runs/${RUN}`);
  });

  it("keeps the palette and the shortcuts above the table: no cell of the list, pinned or not, shows through them", async () => {
    // Pinned columns are sticky cells, drawn over the others.
    localStorage.setItem(
      PREFERENCES_KEY,
      JSON.stringify({ tables: { runs: { pinned: ["status", "workflow"] } } }),
    );
    const screen = await renderApp(page, { keepPreferences: true });
    const table = screen.getByRole("table", { name: "Runs" });
    await expect.element(table.getByRole("columnheader", { name: /^Statut/ })).toBeVisible();
    expect(
      getComputedStyle(table.getByRole("columnheader", { name: /^Statut/ }).element()).position,
    ).toBe("sticky");
    await table.getByRole("row").nth(1).click();
    await expect
      .element(screen.getByRole("complementary", { name: "Le run choisi" }))
      .toBeVisible();

    /** Points across the whole dialog, near its edges too (inside its rounded corners). */
    const through = (dialog: Element) => {
      const box = dialog.getBoundingClientRect();
      const points = Array.from({ length: 12 }, (_, row) =>
        Array.from({ length: 12 }, (_, column) => [
          box.left + 12 + ((box.width - 24) * column) / 11,
          box.top + 12 + ((box.height - 24) * row) / 11,
        ]),
      ).flat();
      return points.filter(([x, y]) => !dialog.contains(document.elementFromPoint(x!, y!)));
    };

    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
    );
    const palette = screen.getByRole("dialog");
    await expect.element(palette).toBeVisible();
    expect(through(palette.element())).toEqual([]);
    await userEvent.keyboard("{Escape}");
    await expect.element(palette).not.toBeInTheDocument();

    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true }));
    const shortcuts = screen.getByRole("dialog", { name: "Raccourcis clavier" });
    await expect.element(shortcuts).toBeVisible();
    expect(through(shortcuts.element())).toEqual([]);
  });

  it("does not move through the runs while j is typed in a field", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("table", { name: "Runs" })).toBeVisible();

    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
    );
    await screen.getByRole("combobox").fill("j");
    await userEvent.keyboard("j");

    expect(screen.router.state.location.search).not.toHaveProperty("run");
  });

  it("lists the runs of the other environment when the page moves to it", async () => {
    worker.use(
      getListEnvironmentRunsMockHandler(({ params }) =>
        params.environmentId === LOCAL
          ? runs
          : { runs: [{ ...runs.runs[0]!, id: PRODUCTION_RUN, workflow: "pay-order" }], next: null },
      ),
    );
    const screen = await renderApp(page);
    await expect
      .element(screen.getByRole("table", { name: "Runs" }))
      .toMatchTextContent(/fulfill-order/);

    await screen.router.navigate({
      to: "/projects/$project/environments/$environment/runs",
      params: { project: "boutique", environment: "production" },
    });

    await expect
      .element(screen.getByRole("table", { name: "Runs" }))
      .toMatchTextContent(/pay-order/);
    expect(screen.getByText(/nouveau/).elements()).toEqual([]);
  });

  it("shows the page as it is once the rows it showed have left it", async () => {
    let later = false;
    worker.use(
      getListEnvironmentRunsMockHandler(() =>
        later
          ? { runs: [{ ...runs.runs[0]!, id: PRODUCTION_RUN, workflow: "pay-order" }], next: null }
          : runs,
      ),
    );
    const screen = await renderApp(page);
    await expect
      .element(screen.getByRole("table", { name: "Runs" }))
      .toMatchTextContent(/fulfill-order/);

    later = true;
    await screen.getByRole("button", { name: "Relire maintenant" }).click();

    await expect
      .element(screen.getByRole("table", { name: "Runs" }))
      .toMatchTextContent(/pay-order/);
    expect(screen.getByText(/Aucun run/).elements()).toEqual([]);
  });

  it("shows a run that moves up from the next page under the rows, never as new, and pages after it", async () => {
    // Filtered on « En cours », more runs than a page: b ends and leaves the filter, and d, older
    // than c, moves up from the next page. No run was created.
    const [a, b, c, d] = [0, 1, 2, 3].map((n) => ({
      ...runs.runs[0]!,
      id: `0198f0b2-0000-7000-8000-2${String(n).padStart(11, "0")}`,
      workflow: `wf-${"abcd"[n]}`,
      status: "running" as const,
      finishedAt: null,
      createdAt: `2026-11-10T10:0${9 - n}:00.000Z`,
    }));
    let reads = 0;
    const after: string[] = [];
    worker.use(
      getListEnvironmentRunsMockHandler(({ request }) => {
        const cursor = new URL(request.url).searchParams.get("after");
        if (cursor) {
          after.push(cursor);
          return { runs: [], next: null };
        }
        reads += 1;
        return reads === 1
          ? { runs: [a!, b!, c!], next: c!.id }
          : { runs: [a!, c!, d!], next: d!.id };
      }),
    );
    pollingClock();
    const screen = await renderApp(`${page}?status=running`);
    const table = screen.getByRole("table", { name: "Runs" });
    await expect.element(table).toMatchTextContent(/wf-c/);

    await screen.getByRole("button", { name: "Relire maintenant" }).click();

    await expect.element(table).toMatchTextContent(/wf-d/);
    const shown = table
      .getByRole("row")
      .elements()
      .slice(1)
      .map((row) => row.textContent?.match(/wf-[a-d]/)?.[0]);
    expect(shown).toEqual(["wf-a", "wf-c", "wf-d"]);
    expect(screen.getByRole("button", { name: /nouveau run/ }).query()).toBeNull();
    // The next page starts after d: shown here, it is not skipped.
    await screen.getByRole("button", { name: /Runs plus anciens/ }).click();
    await expect.poll(() => after).toEqual([d!.id]);
  });

  it("keeps the rows it showed, dimmed, while other filters load: never the new runs it holds", async () => {
    const { held, release } = hold();
    onTestFinished(release);
    let more = false;
    worker.use(
      getListEnvironmentRunsMockHandler(async ({ request }) => {
        if (new URL(request.url).searchParams.has("status")) {
          await held;
          return { runs: [runs.runs[0]!], next: null };
        }
        return more
          ? {
              runs: [{ ...runs.runs[0]!, id: NEW_RUN, workflow: "pay-order" }, ...runs.runs],
              next: null,
            }
          : runs;
      }),
    );
    const screen = await renderApp(page);
    const table = screen.getByRole("table", { name: "Runs" });
    const shown = () =>
      table
        .getByRole("row")
        .elements()
        .slice(1)
        .map((row) => row.textContent?.match(/fulfill-order|ship-order|pay-order/)?.[0]);
    await expect.element(table).toMatchTextContent(/ship-order/);
    more = true;
    await screen.getByRole("button", { name: "Relire maintenant" }).click();
    await expect
      .element(screen.getByRole("button", { name: "1 nouveau run : l'afficher" }))
      .toBeVisible();
    expect(shown()).toEqual(["fulfill-order", "ship-order"]);

    void screen.router.navigate({
      to: "/projects/$project/environments/$environment/runs",
      params: { project: "boutique", environment: "local" },
      search: { status: "failed" },
    });

    await expect.element(table).toHaveAttribute("aria-busy", "true");
    expect(shown()).toEqual(["fulfill-order", "ship-order"]);
  });

  it("says why the runs could not load, never as an empty list, and loads them on a retry", async () => {
    let refused = true;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/runs", () =>
        refused
          ? HttpResponse.json(
              { statusCode: 502, problem: "refused", message: "The admin API refused the key" },
              { status: 502 },
            )
          : HttpResponse.json(runs),
      ),
    );
    const screen = await renderApp(page);

    await expect
      .element(screen.getByText("Clé refusée : vérifiez la clé ADMIN_API_KEY"))
      .toBeVisible();
    expect(screen.getByRole("table", { name: "Runs" }).elements()).toEqual([]);
    expect(screen.getByText(/Aucun run/).elements()).toEqual([]);
    refused = false;
    await screen.getByRole("button", { name: "Réessayer" }).click();

    await expect
      .element(screen.getByRole("table", { name: "Runs" }))
      .toMatchTextContent(/fulfill-order/);
  });

  it("opens a run whose id is pasted in the palette, in capitals too", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("table", { name: "Runs" })).toBeVisible();

    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
    );
    await screen.getByRole("combobox").fill(RUN.toUpperCase());
    await expect
      .element(screen.getByRole("option", { name: /Ouvrir ce run ici/ }))
      .toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{Enter}");

    await expect.poll(() => screen.router.state.location.pathname).toBe(`${page}/${RUN}`);
  });

  it("keeps the list when reading it again fails, and says so", async () => {
    let down = false;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/runs", () =>
        down
          ? HttpResponse.json(
              { statusCode: 502, problem: "unreachable", message: "did not answer" },
              { status: 502 },
            )
          : HttpResponse.json(runs),
      ),
    );
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("table", { name: "Runs" })).toBeVisible();

    down = true;
    await screen.getByRole("button", { name: "Relire maintenant" }).click();

    await expect
      .element(screen.getByText(/la liste est montrée telle qu'elle était/))
      .toBeVisible();
    await expect
      .element(screen.getByRole("table", { name: "Runs" }))
      .toMatchTextContent(/fulfill-order/);
  });

  it("keeps the scroll bar of the page while a menu or the panel of the columns is open, and a click outside only closes it", async () => {
    worker.use(getListEnvironmentRunsMockHandler(manyRuns(60)));
    const screen = await renderApp(page);
    const table = screen.getByRole("table", { name: "Runs" });
    await expect.element(table.getByRole("row").nth(60)).toBeInTheDocument();
    // Base UI locks the scroll of the page with `overflow: hidden`, after a task.
    const locked = () =>
      [document.documentElement, document.body].some((element) =>
        /hidden|clip/.test(getComputedStyle(element).overflowY),
      );
    const opened = [
      ["the filter", screen.getByRole("button", { name: /^Statut/ }), screen.getByRole("menu")],
      [
        "the menu of a row",
        table.getByRole("button", { name: /^Actions sur le run/ }).first(),
        screen.getByRole("menu"),
      ],
      [
        "the columns",
        screen.getByRole("button", { name: /^Colonnes/ }),
        screen.getByRole("dialog"),
      ],
    ] as const;
    for (const [name, trigger, popup] of opened) {
      await trigger.click();
      await expect.element(popup).toBeVisible();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(locked(), name).toBe(false);
      // A click outside, where a row is, whatever covers it: it closes, and no run opens.
      await userEvent.click(table.getByRole("row").nth(12), { force: true });
      await expect.element(popup).not.toBeInTheDocument();
      expect(screen.router.state.location.search).not.toHaveProperty("run");
    }
  });

  // A scroll of the page closes a menu only when the viewer scrolls it. Live, the list reads its
  // page of 50 again: a new run waits behind the pill, the last row leaves, and the page, scrolled
  // to its end, gets shorter. The browser moves it up by a row: nobody scrolled, and the click
  // aimed at the menu would land on a row.
  it("keeps the menu of a row open as the live list, scrolled to its end, reads a new run", async () => {
    let more = false;
    const list = manyRuns(50);
    worker.use(
      getListEnvironmentRunsMockHandler(() =>
        more
          ? { runs: [{ ...list.runs[0]!, id: NEW_RUN }, ...list.runs.slice(0, 49)], next: null }
          : list,
      ),
    );
    const clock = pollingClock();
    const screen = await renderApp(page);
    const table = screen.getByRole("table", { name: "Runs" });
    await expect.element(table.getByRole("row").nth(50)).toBeInTheDocument();
    window.scrollTo(0, document.documentElement.scrollHeight);
    await settle();
    const bottom = window.scrollY;
    expect(bottom, "a page scrolled to its end").toBeGreaterThan(0);
    await table
      .getByRole("button", { name: /^Actions sur le run/ })
      .nth(47)
      .click();
    const menu = screen.getByRole("menu");
    await expect.element(menu).toBeVisible();

    more = true;
    // At the pace of a new viewer: live, every 5 s.
    await clock.until(
      () => table.getByRole("row").elements().length === 50,
      getPreferences().live * 1000,
    );
    await expect
      .poll(() => window.scrollY, { message: "the page moved up by itself" })
      .toBeLessThan(bottom);
    await settle();

    await expect.element(menu).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "1 nouveau run : l'afficher" }))
      .toBeVisible();
  });

  // On a short screen, the popup opens at the top, under the header: the focus of its first item,
  // under the `scroll-padding-top` of the page, scrolls the page by a few pixels.
  for (const way of ["a click", "the keyboard"] as const) {
    it(`keeps the panel of the columns open on a short screen, opened by ${way} on a page scrolled a little`, async () => {
      await screenOf(1024, 300);
      worker.use(getListEnvironmentRunsMockHandler(manyRuns(50)));
      const screen = await renderApp(page);
      await expect
        .element(screen.getByRole("table", { name: "Runs" }).getByRole("row").nth(50))
        .toBeInTheDocument();
      window.scrollTo(0, 20);
      await settle();
      const trigger = screen.getByRole("button", { name: /^Colonnes/ });
      if (way === "a click") {
        const { width, height } = trigger.element().getBoundingClientRect();
        await userEvent.click(trigger, { position: { x: width / 2, y: height / 2 } });
      } else {
        trigger.element().focus({ preventScroll: true });
        await userEvent.keyboard("{Enter}");
      }

      const panel = screen.getByRole("dialog");
      await expect.element(panel).toBeVisible();
      await expect.poll(() => panel.element().contains(document.activeElement)).toBe(true);
      await expect
        .poll(() => window.scrollY, { message: "the page moved for the focus" })
        .not.toBe(20);
      await settle();
      await expect.element(panel).toBeVisible();
    });
  }

  it("keeps the menu of a row low on a short screen open, opened by the keyboard", async () => {
    await screenOf(1024, 260);
    worker.use(getListEnvironmentRunsMockHandler(manyRuns(50)));
    const screen = await renderApp(page);
    await expect
      .element(screen.getByRole("table", { name: "Runs" }).getByRole("row").nth(50))
      .toBeInTheDocument();
    const trigger = screen.getByRole("button", { name: /^Actions sur le run/ }).nth(20);
    // 30 px above the bottom of the screen.
    window.scrollBy(0, trigger.element().getBoundingClientRect().bottom - innerHeight + 30);
    await settle();
    const before = window.scrollY;
    trigger.element().focus({ preventScroll: true });
    await userEvent.keyboard("{Enter}");

    const menu = screen.getByRole("menu");
    await expect.element(menu).toBeVisible();
    await expect.poll(() => menu.element().contains(document.activeElement)).toBe(true);
    await expect
      .poll(() => window.scrollY, { message: "the page moved for the focus" })
      .not.toBe(before);
    await settle();
    await expect.element(menu).toBeVisible();
  });

  // As a native select: the viewer scrolling the page closes it, and the next click acts. Chromium
  // keeps the keys of a popup in it, and headless, it has no scroll bar: the e2e scrolls with them.
  it("closes a menu as the viewer scrolls the page with the wheel", async () => {
    worker.use(getListEnvironmentRunsMockHandler(manyRuns(50)));
    const screen = await renderApp(page);
    const table = screen.getByRole("table", { name: "Runs" });
    await expect.element(table.getByRole("row").nth(50)).toBeInTheDocument();
    const menu = screen.getByRole("menu");
    const trigger = table.getByRole("button", { name: /^Actions sur le run/ }).first();

    await trigger.click();
    await expect.element(menu).toBeVisible();
    // Over the page, under the menu: on its clear backdrop.
    const beside = document.elementFromPoint(innerWidth / 2, innerHeight - 40)!;
    expect(menu.element().contains(beside)).toBe(false);
    await userEvent.wheel(browser.elementLocator(beside), { delta: { y: 300 } });
    await expect
      .poll(() => window.scrollY, { message: "the wheel scrolled the page" })
      .toBeGreaterThan(0);
    await expect.element(menu).not.toBeInTheDocument();

    await table.getByRole("row").nth(30).click();
    await expect.poll(() => screen.router.state.location.search).toHaveProperty("run");
  });

  it("sets « Tous » of a filter whose options have icons in the column of their names", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("table", { name: "Runs" })).toBeVisible();

    await screen.getByRole("button", { name: /^Statut/ }).click();

    const left = (name: string) =>
      screen
        .getByRole("menuitemradio", { name, exact: true })
        .element()
        .lastElementChild!.getBoundingClientRect().left;
    await expect.element(screen.getByRole("menuitemradio", { name: "Tous" })).toBeVisible();
    expect(Math.abs(left("Tous") - left("Échoué"))).toBeLessThanOrEqual(0.5);
    expect(Math.abs(left("En cours") - left("Échoué"))).toBeLessThanOrEqual(0.5);
  });

  it("only closes the panel of the columns on a click outside it, on a row too: no run opens", async () => {
    const screen = await renderApp(page);
    const row = screen.getByRole("table", { name: "Runs" }).getByRole("row").nth(1);
    await expect.element(row).toBeVisible();
    await screen.getByRole("button", { name: /Colonnes : afficher/ }).click();
    const panel = screen.getByRole("dialog");
    await expect.element(panel).toBeVisible();
    const search = screen.router.state.location.search;

    // Where the row is, whatever covers it.
    await userEvent.click(row, { force: true });

    await expect.element(panel).not.toBeInTheDocument();
    expect(screen.router.state.location.search).toEqual(search);
    expect(pane(screen).elements()).toEqual([]);
  });

  it("hides a column from its panel, and keeps it hidden", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("columnheader", { name: /^Workflow/ })).toBeVisible();

    await screen.getByRole("button", { name: /Colonnes : afficher/ }).click();
    await screen.getByRole("checkbox", { name: "Workflow" }).click();
    await userEvent.keyboard("{Escape}");

    await expect
      .element(screen.getByRole("columnheader", { name: /^Workflow/ }))
      .not.toBeInTheDocument();
    expect(getPreferences().tables.runs?.hidden).toContain("workflow");

    // The page opened again, over what the viewer kept.
    await screen.unmount();
    const again = await renderApp(page, { keepPreferences: true });
    await expect.element(again.getByRole("columnheader", { name: /^Statut/ })).toBeVisible();
    expect(again.getByRole("columnheader", { name: /^Workflow/ }).elements()).toEqual([]);
  });

  it("gives the focus to the heading when the pane closes for a run no longer on the page", async () => {
    worker.use(
      getListEnvironmentRunsMockHandler(({ request }) =>
        new URL(request.url).searchParams.get("after")
          ? { runs: [runs.runs[1]!], next: null }
          : { runs: [runs.runs[0]!], next: RUN },
      ),
    );
    const screen = await renderApp(page);
    await screen.getByRole("table", { name: "Runs" }).getByRole("row").nth(1).click();
    await expect.element(pane(screen)).toBeVisible();

    key("]");
    await expect
      .element(screen.getByRole("table", { name: "Runs" }))
      .toMatchTextContent(/ship-order/);
    pane(screen).getByRole("button", { name: "Fermer le panneau" }).element().focus();
    await userEvent.keyboard("{Enter}");

    await expect.element(pane(screen)).not.toBeInTheDocument();
    await expect
      .poll(() => document.activeElement === document.querySelector("main h1"))
      .toBe(true);
  });

  it("hands the focus of a row that leaves the page to the row in its place", async () => {
    let later = false;
    worker.use(
      getListEnvironmentRunsMockHandler(() =>
        later ? { runs: [runs.runs[1]!], next: null } : runs,
      ),
    );
    const screen = await renderApp(page);
    const rows = screen.getByRole("table", { name: "Runs" }).getByRole("row");
    await expect.element(rows.nth(2)).toBeVisible();
    rows.nth(1).element().focus();

    later = true;
    key("r");

    await expect.element(rows.nth(2)).not.toBeInTheDocument();
    await expect.poll(() => document.activeElement?.getAttribute("data-run")).toBe(OTHER_RUN);
  });

  it("does nothing to the row for a key or a click in its menu that misses an item", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("table", { name: "Runs" })).toBeVisible();
    const before = screen.router.state.location.pathname;

    await screen.getByRole("button", { name: `Actions sur le run ${RUN}` }).click();
    // In a portal, out of what the screen holds.
    const menu = browser.getByRole("menu");
    // Opened with the mouse, the menu takes the focus itself, no item highlighted.
    await expect.poll(() => document.activeElement?.getAttribute("role")).toBe("menu");
    await userEvent.keyboard("{Enter}");
    // A navigation would have started by then.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.router.state.location.pathname).toBe(before);

    await menu.click({ position: { x: 2, y: 2 } });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.router.state.location.search).not.toHaveProperty("run");
    expect(screen.router.state.location.pathname).toBe(before);
  });

  it("offers no older page while the list of new filters loads, nor uses the cursor of the old one", async () => {
    const { held, release } = hold();
    const asked: string[] = [];
    worker.use(
      getListEnvironmentRunsMockHandler(async ({ request }) => {
        const search = new URL(request.url).searchParams;
        asked.push(search.toString());
        if (!search.has("status")) {
          return { runs: [runs.runs[0]!], next: RUN };
        }
        await held;
        return { runs: [], next: null };
      }),
    );
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("button", { name: /Runs plus anciens/ })).toBeVisible();

    await screen.getByRole("button", { name: /Statut/ }).click();
    await screen.getByRole("menuitemradio", { name: "Échoué" }).click();
    await expect.poll(() => asked.some((search) => search.includes("status=failed"))).toBe(true);
    key("]");

    await expect
      .element(screen.getByRole("button", { name: /Runs plus anciens/ }))
      .not.toBeInTheDocument();
    release();
    await expect.element(screen.getByText(/Aucun run avec ces filtres/)).toBeVisible();
    expect(asked.filter((search) => search.includes("status") && search.includes("after"))).toEqual(
      [],
    );
  });

  it("keeps the run in the pane when reading it again fails, and says so", async () => {
    let reads = 0;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/runs/:runId", () => {
        reads += 1;
        return reads === 1
          ? HttpResponse.json({ ...run, status: "running", finishedAt: null, error: null })
          : HttpResponse.json(
              { statusCode: 502, problem: "unreachable", message: "did not answer" },
              { status: 502 },
            );
      }),
    );
    const clock = pollingClock();
    const screen = await renderApp(`${page}?run=${RUN}`);
    await expect.element(pane(screen).getByText("En cours", { exact: true })).toBeVisible();

    clock.advance(POLL_MS.run);

    await expect
      .element(
        pane(screen).getByText(/Le run n'a pas pu être relu : il est montré tel qu'il était/),
      )
      .toBeVisible();
    await expect
      .element(pane(screen).getByRole("heading", { name: "fulfill-order" }))
      .toBeVisible();
    expect(pane(screen).element().textContent).toContain("Injoignable : pas de réponse.");
  });

  it("stops reading again a run the environment does not have", async () => {
    let calls = 0;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/runs/:runId", () => {
        calls += 1;
        return HttpResponse.json({ statusCode: 404, message: "Not Found" }, { status: 404 });
      }),
    );
    const clock = pollingClock();
    const screen = await renderApp(`${page}?run=0198f0b2-0000-7000-8000-0000000000dd`);
    const missing = pane(screen).getByText(
      "Cet environnement n'a pas de run avec cet identifiant.",
    );

    // A 404 is not retried (lib/runs.ts): it shows at once.
    await expect.element(missing).toBeVisible();
    expect(calls).toBe(1);
    // Nor read again at the next intervals of the pane. A tick of the interval starts its read at
    // once: none is on its way.
    clock.advance(3 * POLL_MS.run);
    expect(
      screen.queryClient.isFetching({
        queryKey: getReadEnvironmentRunQueryKey(
          PROJECT,
          LOCAL,
          "0198f0b2-0000-7000-8000-0000000000dd",
        ),
      }),
    ).toBe(0);
    await new Promise((resolve) => requestAnimationFrame(resolve));

    expect(calls).toBe(1);
    await expect.element(missing).toBeVisible();
  });

  it("moves the duration of a run that is not finished on, the live mode off", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], shouldAdvanceTime: true });
    try {
      worker.use(
        getListEnvironmentRunsMockHandler(() => ({
          runs: [
            {
              ...runs.runs[0]!,
              status: "running",
              createdAt: new Date(Date.now() - 2 * 60_000).toISOString(),
              finishedAt: null,
            },
          ],
          next: null,
        })),
      );
      const screen = await renderApp(page);
      setPreferences({ live: 0 });
      const elapsed = screen.getByTitle("Jusqu'à maintenant : il n'est pas fini");
      await expect.element(elapsed).toHaveTextContent("2 min");

      vi.advanceTimersByTime(5 * 60_000);

      await expect.element(elapsed).toHaveTextContent("7 min");
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves the duration of a run that is not finished on page 2 too, the live mode on", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    worker.use(
      getListEnvironmentRunsMockHandler(() => ({
        runs: [
          {
            ...runs.runs[0]!,
            status: "running",
            createdAt: new Date(Date.now() - 2 * 60_000).toISOString(),
            finishedAt: null,
          },
        ],
        next: null,
      })),
    );
    // Page 2 is not read live: only the clock of the page moves its durations.
    const screen = await renderApp(`${page}?after=${OTHER_RUN}`);
    setPreferences({ live: 5 });
    const elapsed = screen.getByTitle("Jusqu'à maintenant : il n'est pas fini");
    await expect.element(elapsed).toHaveTextContent("2 min");

    vi.advanceTimersByTime(5 * 60_000);

    await expect.element(elapsed).toHaveTextContent("7 min");
  });

  it("measures a run that is not finished, in the pane, with the clock of the engine", async () => {
    // The engine's clock is 40 s behind that of the browser, which the page must not use.
    const browserNow = Date.now();
    worker.use(
      getReadEnvironmentRunMockHandler(() => ({
        ...run,
        status: "running",
        finishedAt: null,
        error: null,
        createdAt: new Date(browserNow - 60_000).toISOString(),
        now: new Date(browserNow - 40_000).toISOString(),
      })),
    );
    const screen = await renderApp(`${page}?run=${RUN}`);
    const pane = screen.getByRole("complementary", { name: "Le run choisi" });
    const label = pane.getByText("Durée", { exact: true });
    await expect.element(label).toBeVisible();
    await expect.poll(() => label.element().nextElementSibling?.textContent).toBe("20 s");
  });

  it("clears every filter at once, and opens a run on a double click", async () => {
    const screen = await renderApp(`${page}?status=failed&workflow=fulfill-order`);
    const table = screen.getByRole("table", { name: "Runs" });
    await expect.element(table.getByRole("row").nth(1)).toBeVisible();

    await screen.getByRole("button", { name: "Tout effacer" }).click();
    await expect.poll(() => screen.router.state.location.search).toEqual({});
    expect(screen.getByRole("button", { name: "Tout effacer" }).elements()).toEqual([]);

    await table.getByRole("row").nth(1).dblClick();
    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe(`/projects/boutique/environments/local/runs/${RUN}`);
  });

  it("says a page past the last run as such, not as an environment with no run", async () => {
    worker.use(getListEnvironmentRunsMockHandler({ runs: [], next: null }));
    const screen = await renderApp(`${page}?after=${OTHER_RUN}`);

    await expect.element(screen.getByText("Plus aucun run plus ancien.")).toBeVisible();
    expect(screen.getByText(/Aucun run pour l'instant/).elements()).toEqual([]);
  });

  it("puts the columns back as they were from its panel", async () => {
    localStorage.setItem(
      PREFERENCES_KEY,
      JSON.stringify({ tables: { runs: { hidden: ["workflow"], pinned: ["id"] } } }),
    );
    const screen = await renderApp(page, { keepPreferences: true });
    await expect.element(screen.getByRole("columnheader", { name: /^Statut/ })).toBeVisible();
    expect(screen.getByRole("columnheader", { name: /^Workflow/ }).elements()).toEqual([]);

    await screen.getByRole("button", { name: /Colonnes : afficher/ }).click();
    await screen.getByRole("button", { name: "Colonnes par défaut" }).click();
    await userEvent.keyboard("{Escape}");

    await expect.element(screen.getByRole("columnheader", { name: /^Workflow/ })).toBeVisible();
    expect(getPreferences().tables.runs).toBeUndefined();
    // The first column is again the status, the id no longer pinned before it.
    expect(screen.getByRole("columnheader").first().element().getAttribute("aria-label")).toBe(
      "Statut",
    );
  });

  it("stops the live mode and starts it again at the pace the viewer chose", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("table", { name: "Runs" })).toBeVisible();
    setPreferences({ live: 30 });

    await screen.getByRole("button", { name: "Direct · 30 s" }).click();
    await screen.getByRole("button", { name: "Direct arrêté" }).click();

    await expect.element(screen.getByRole("button", { name: "Direct · 30 s" })).toBeVisible();
    expect(getPreferences().live).toBe(30);
  });

  it("shows which row has the focus, the chosen one too", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("table", { name: "Runs" })).toBeVisible();
    const row = () => document.querySelector<HTMLTableRowElement>(`tr[data-run="${RUN}"]`)!;

    await userEvent.keyboard("j");
    await expect.poll(() => document.activeElement?.getAttribute("data-run")).toBe(RUN);
    expect(row().getAttribute("aria-selected")).toBe("true");
    expect(row().matches(":focus-visible")).toBe(true);
    const focused = [...row().cells].map((cell) => getComputedStyle(cell).boxShadow);
    screen.getByRole("heading", { name: "Runs" }).element().focus();
    const blurred = [...row().cells].map((cell) => getComputedStyle(cell).boxShadow);

    for (const [index, shadow] of focused.entries()) {
      expect(shadow).not.toBe(blurred[index]);
    }
  });

  it("shows which item of a menu is highlighted by more than a shade", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("table", { name: "Runs" })).toBeVisible();
    const lit = (item: Element) => getComputedStyle(item).boxShadow;

    screen
      .getByRole("button", { name: /Statut/ })
      .element()
      .focus();
    await userEvent.keyboard("{ArrowDown}");
    const options = screen.getByRole("menuitemradio");
    await expect.element(options.first()).toHaveAttribute("data-highlighted");
    expect(lit(options.first().element())).not.toBe(lit(options.nth(1).element()));
    await userEvent.keyboard("{Escape}");

    screen
      .getByRole("button", { name: `Actions sur le run ${RUN}` })
      .element()
      .focus();
    await userEvent.keyboard("{ArrowDown}");
    const items = screen.getByRole("menuitem");
    await expect.element(items.first()).toHaveAttribute("data-highlighted");
    expect(lit(items.first().element())).not.toBe(lit(items.nth(1).element()));
  });

  it("says how many steps the pane leaves to the page of the run, in French", async () => {
    const steps = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ ...run.steps[0]!, key: `step-${index}` }));
    let count = 41;
    worker.use(
      getReadEnvironmentRunMockHandler(() => ({
        ...run,
        steps: steps(count),
        truncated: count >= 2000,
      })),
    );
    const screen = await renderApp(`${page}?run=${RUN}`);

    await expect.element(pane(screen).getByText("… 1 autre sur la page du run.")).toBeVisible();

    count = 2000;
    await screen.queryClient.refetchQueries();
    await expect
      .element(pane(screen).getByText("… 1 960 autres sur la page du run."))
      .toBeVisible();
  });
});
