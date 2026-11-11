// The styles of the app: some tests check what a viewer sees of the focus.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, vi } from "vitest";
import { page as browser, userEvent } from "vitest/browser";

import {
  getCheckEnvironmentMockHandler,
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentRunMockHandler,
} from "#src/api/generated/api.msw";
import type { AdminRuns } from "#src/api/generated/api.schemas";
import { getPreferences, setPreferences, setTablePreferences } from "#src/lib/preferences";
import {
  LOCAL,
  OTHER_RUN,
  PRODUCTION,
  project,
  PROJECT,
  RUN,
  run,
  runs,
  up,
  workflows,
} from "#src/test-fixtures";

const PRODUCTION_RUN = "0198f0b2-0000-7000-8000-0000000000ee";
import { mockApi, renderApp } from "#src/testing";

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getCheckEnvironmentMockHandler(up),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getListEnvironmentRunsMockHandler(runs),
  getReadEnvironmentRunMockHandler(run),
);

const page = `/projects/${PROJECT}/environments/${LOCAL}/runs`;
const key = (name: string) =>
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));

/** `count` runs like the first of the fixtures, each with its own id. */
function many(count: number): AdminRuns {
  return {
    runs: Array.from({ length: count }, (_, index) => ({
      ...runs.runs[0]!,
      id: `0198f0b2-0000-7000-8000-1${String(index).padStart(11, "0")}`,
    })),
    next: null,
  };
}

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

describe("the runs of an environment", () => {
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

  it("keeps the page where it is when a run is chosen", async () => {
    const list = many(50);
    worker.use(getListEnvironmentRunsMockHandler(list));
    const screen = await renderApp(page);
    const rows = screen.getByRole("table", { name: "Runs" }).getByRole("row");
    await expect.element(rows.nth(50)).toBeInTheDocument();

    window.scrollTo(0, 1200);
    const scrolled = window.scrollY;
    expect(scrolled).toBeGreaterThan(0);
    await rows.nth(35).click();
    await expect
      .poll(() => screen.router.state.location.search)
      .toHaveProperty("run", list.runs[34]!.id);
    // The router resets the scroll once the navigation has rendered.
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(window.scrollY).toBe(scrolled);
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

    // An unpinned column does not go above the pinned ones.
    await screen.getByRole("button", { name: "Monter Statut" }).click();
    await expect.element(items.nth(2)).toHaveTextContent("Statut");
    await expect.element(headers.nth(2)).toHaveAccessibleName("Statut");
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
                  id: "0198f0b2-0000-7000-8000-0000000000ff",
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
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("table", { name: "Runs" })).toBeVisible();
    setPreferences({ live: 2 });

    more = true;
    const pill = screen.getByRole("button", { name: "1 nouveau run : l'afficher" });
    await expect.element(pill, { timeout: 6000 }).toBeVisible();
    // Said to a screen reader as it comes, not only shown.
    expect(pill.element().closest('[role="status"]')).not.toBeNull();
    expect(screen.getByRole("table", { name: "Runs" }).getByRole("row").elements()).toHaveLength(3);
    await pill.click();
    await expect
      .poll(() => screen.getByRole("table", { name: "Runs" }).getByRole("row").elements().length)
      .toBe(4);
  });

  it("says a run that started between two ticks of the clock started, not that it will", async () => {
    const NEW_RUN = "0198f0b2-0000-7000-8000-0000000000ff";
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
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("table", { name: "Runs" })).toBeVisible();
    setPreferences({ live: 2 });

    more = true;
    const pill = screen.getByRole("button", { name: "1 nouveau run : l'afficher" });
    await expect.element(pill, { timeout: 6000 }).toBeVisible();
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

  it("opens the chosen run with Enter from its row", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByRole("table", { name: "Runs" })).toBeVisible();

    key("j");
    await expect.poll(() => document.activeElement?.getAttribute("data-run")).toBe(RUN);
    await userEvent.keyboard("{Enter}");

    await expect.poll(() => screen.router.state.location.pathname).toContain(`/runs/${RUN}`);
  });

  it("keeps the palette above the table: no cell of the list shows through it", async () => {
    const screen = await renderApp(page);
    const table = screen.getByRole("table", { name: "Runs" });
    await table.getByRole("row").nth(1).click();
    await expect
      .element(screen.getByRole("complementary", { name: "Le run choisi" }))
      .toBeVisible();

    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
    );
    const palette = screen.getByRole("dialog");
    await expect.element(palette).toBeVisible();
    const box = palette.element().getBoundingClientRect();
    // Points across the whole palette, near its edges too (inside its rounded corners).
    const points = Array.from({ length: 12 }, (_, row) =>
      Array.from({ length: 12 }, (_, column) => [
        box.left + 12 + ((box.width - 24) * column) / 11,
        box.top + 12 + ((box.height - 24) * row) / 11,
      ]),
    ).flat();
    const outside = points.filter(
      ([x, y]) => !palette.element().contains(document.elementFromPoint(x!, y!)),
    );

    expect(outside).toEqual([]);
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
      to: "/projects/$projectId/environments/$environmentId/runs",
      params: { projectId: PROJECT, environmentId: PRODUCTION },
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
    await screen.getByRole("button", { name: "Relire maintenant (R)" }).click();

    await expect
      .element(screen.getByRole("table", { name: "Runs" }))
      .toMatchTextContent(/pay-order/);
    expect(screen.getByText(/Aucun run/).elements()).toEqual([]);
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
    await screen.getByRole("button", { name: "Relire maintenant (R)" }).click();

    await expect
      .element(screen.getByText(/la liste est montrée telle qu'elle était/))
      .toBeVisible();
    await expect
      .element(screen.getByRole("table", { name: "Runs" }))
      .toMatchTextContent(/fulfill-order/);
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

  it("stops reading again a run the environment does not have", async () => {
    let calls = 0;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/runs/:runId", () => {
        calls += 1;
        return HttpResponse.json({ statusCode: 404, message: "Not Found" }, { status: 404 });
      }),
    );
    const screen = await renderApp(`${page}?run=0198f0b2-0000-7000-8000-0000000000dd`);
    const missing = pane(screen).getByText(
      "Cet environnement n'a pas de run avec cet identifiant.",
    );

    // A 404 is not retried (lib/runs.ts): it shows at once.
    await expect.element(missing, { timeout: 1500 }).toBeVisible();
    const read = calls;
    await new Promise((resolve) => setTimeout(resolve, 2500));

    expect(calls).toBe(read);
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
