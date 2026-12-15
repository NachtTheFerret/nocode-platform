import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";

import { getListHiddenStatsQueryKey } from "#src/api/generated/api";
import {
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListHiddenStatsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentDurationStatsMockHandler,
  getReadEnvironmentErrorStatsMockHandler,
  getReadEnvironmentHealthMockHandler,
  getReadEnvironmentRunMockHandler,
  getReadEnvironmentRunStatsMockHandler,
  getReadEnvironmentStepStatsMockHandler,
} from "#src/api/generated/api.msw";
import type {
  AdminDurationStats,
  AdminErrorStats,
  AdminRunStats,
  AdminStepStats,
} from "#src/api/generated/api.schemas";
import { healthFrom, project, run, runs, up, workflows } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HOUR = 3_600_000;
const FROM = "2026-11-09T13:00:00.000Z";
const BUCKETS = Array.from({ length: 24 }, (_, index) =>
  new Date(Date.parse(FROM) + index * HOUR).toISOString(),
);
/** How the axes write the hour of bucket `index`, on the clock of the test: « 4 h ». */
const hourOf = (index: number) => `${new Date(BUCKETS[index]!).getHours()} h`;
/** 24 buckets, zero but where `values` says. */
const hours = (values: Record<number, number> = {}) =>
  BUCKETS.map((_, index) => values[index] ?? 0);
const gaps = (values: Record<number, number> = {}) =>
  BUCKETS.map((_, index) => values[index] ?? null);
const span = { from: FROM, to: "2026-11-10T12:30:00.000Z", bucket: "1h" as const };

/** 130 runs: 121 completed, 7 failed, 2 not ended yet, none cancelled. */
const runStats: AdminRunStats = {
  ...span,
  buckets: BUCKETS,
  workflows: [
    {
      slug: "fulfill-order",
      completed: hours({ 14: 100, 20: 5 }),
      failed: hours({ 14: 5 }),
      cancelled: hours(),
      unfinished: hours({ 23: 2 }),
    },
    {
      slug: "ship-order",
      completed: hours({ 14: 16 }),
      failed: hours({ 15: 2 }),
      cancelled: hours(),
      unfinished: hours(),
    },
  ],
};

const durationStats: AdminDurationStats = {
  ...span,
  buckets: BUCKETS,
  runs: hours({ 14: 6, 15: 3 }),
  total: { p50: gaps({ 14: 61_000 }), p95: gaps({ 14: 125_000 }), p99: gaps({ 14: 300_000 }) },
  active: { p50: gaps({ 14: 1200 }), p95: gaps({ 14: 3400 }), p99: gaps({ 14: 5100 }) },
  overall: {
    runs: 9,
    total: { p50: 61_000, p95: 125_000, p99: 300_000 },
    active: { p50: 1200, p95: 3400, p99: 5100 },
  },
};

const stepStats: AdminStepStats = {
  from: span.from,
  to: span.to,
  steps: [
    {
      workflow: "fulfill-order",
      step: "reserve",
      count: 1300,
      runs: 1204,
      p50: 900,
      p95: 2400,
      p99: 4000,
      max: 9000,
    },
    {
      workflow: "ship-order",
      step: "label",
      count: 312,
      runs: 312,
      p50: 400,
      p95: 1100,
      p99: 1500,
      max: 2000,
    },
  ],
};

const errorStats: AdminErrorStats = {
  ...span,
  buckets: BUCKETS,
  failed: 9,
  groups: 3,
  errors: [
    {
      workflow: "fulfill-order",
      step: "reserve",
      name: "Error",
      message: "Stock insuffisant",
      runs: 7,
      first: "2026-11-09T14:10:00.000Z",
      last: "2026-11-10T12:29:09.000Z",
      series: hours({ 14: 5, 23: 2 }),
    },
    {
      workflow: "ship-order",
      step: "label",
      name: "TimeoutError",
      message: "Carrier timeout",
      runs: 1,
      first: "2026-11-09T15:02:00.000Z",
      last: "2026-11-09T15:02:00.000Z",
      series: hours({ 15: 1 }),
    },
    {
      workflow: "ship-order",
      step: null,
      name: "Error",
      message: "Run timed out",
      runs: 1,
      first: "2026-11-09T15:40:00.000Z",
      last: "2026-11-09T15:40:00.000Z",
      series: hours({ 15: 1 }),
    },
  ],
};

/** Every query a test made of the statistics, as the platform got it. */
let asked: URL[] = [];
const record =
  <T,>(data: T) =>
  ({ request }: { request: Request }) => {
    asked.push(new URL(request.url));
    return data;
  };

const counted = { ...up, revision: 8 };

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getReadEnvironmentHealthMockHandler(healthFrom(counted)),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getListEnvironmentRunsMockHandler(runs),
  getReadEnvironmentRunMockHandler(run),
  getReadEnvironmentRunStatsMockHandler(record(runStats)),
  getReadEnvironmentDurationStatsMockHandler(record(durationStats)),
  getReadEnvironmentStepStatsMockHandler(record(stepStats)),
  getReadEnvironmentErrorStatsMockHandler(record(errorStats)),
);

const page = "/projects/boutique/environments/local";

/** The queries of one route of the statistics: `runs`, `durations`, `steps`, `errors`. */
const of = (route: string) => asked.filter((url) => url.pathname.endsWith(`/stats/${route}`));

describe("the charts of an environment", () => {
  it("draws the launches of the last 24 hours by the hour, stacked by how the runs ended", async () => {
    asked = [];
    const screen = await renderApp(page);
    const launches = screen.getByRole("region", { name: "Lancements" });

    await expect
      .element(
        launches.getByRole("img", {
          name:
            "Lancements sur les dernières 24 h : 130 runs, dont 121 terminés, 7 échoués, 2 en cours. Le plus de lancements : " +
            new Date(BUCKETS[14]!).getHours() +
            " h.",
        }),
      )
      .toBeVisible();
    // Each status in words, beside its colour; the one with no run is left out.
    const legend = launches.getByRole("list").element().textContent;
    expect(legend).toContain("Terminés121");
    expect(legend).toContain("Échoués7");
    expect(legend).toContain("En cours ou en attente2");
    expect(legend).not.toContain("Annulés");
    // Drawn: the bars are elements of the SVG.
    expect(launches.element().querySelectorAll("svg path").length).toBeGreaterThan(4);

    // By the hour, from the start of an hour 23 hours back: the hour now falls in is the last.
    const query = of("runs")[0]!;
    expect(query.searchParams.get("bucket")).toBe("1h");
    expect(query.searchParams.has("workflow")).toBe(false);
    const from = Date.parse(query.searchParams.get("from")!);
    expect(new Date(from).getMinutes()).toBe(0);
    expect(Date.now() - from).toBeGreaterThan(23 * HOUR);
    expect(Date.now() - from).toBeLessThanOrEqual(24 * HOUR);
  });

  it("reads another period, then one workflow, when the viewer picks them", async () => {
    asked = [];
    const screen = await renderApp(page);
    const charts = screen.getByRole("region", { name: "Graphiques" });
    await expect.element(charts.getByRole("img", { name: /^Lancements/ })).toBeVisible();

    await charts.getByRole("button", { name: "7 j" }).click();
    await expect.poll(() => of("runs").at(-1)?.searchParams.get("bucket")).toBe("1d");
    // From midnight, six days back: the day now falls in is the last of seven.
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    midnight.setDate(midnight.getDate() - 6);
    expect(of("runs").at(-1)!.searchParams.get("from")).toBe(midnight.toISOString());
    expect(of("steps").at(-1)!.searchParams.get("from")).toBe(midnight.toISOString());

    await charts.getByRole("combobox", { name: "Workflow" }).selectOptions("ship-order");
    await expect.poll(() => of("errors").at(-1)?.searchParams.get("workflow")).toBe("ship-order");
    for (const route of ["runs", "durations", "steps"]) {
      await expect
        .poll(() => of(route).at(-1)?.searchParams.get("workflow"), { message: route })
        .toBe("ship-order");
    }
    // The steps rank over the window: they have no buckets.
    expect(of("steps").every((url) => !url.searchParams.has("bucket"))).toBe(true);
  });

  it("leaves the workflows hidden from the statistics out of « tous », says so, and reads one of them chosen (ADR 0022)", async () => {
    asked = [];
    worker.use(getListHiddenStatsMockHandler({ workflows: ["fulfill-order", "gone-workflow"] }));
    const screen = await renderApp(page);
    const charts = screen.getByRole("region", { name: "Graphiques" });

    // Only those it knows are said.
    await expect
      .element(charts.getByText("Sans fulfill-order, masqué des statistiques."))
      .toBeVisible();
    for (const route of ["durations", "steps", "errors"]) {
      await expect
        .poll(() => of(route)[0]?.searchParams.get("workflow"), { message: route })
        .toBe("ship-order");
    }
    await expect
      .poll(() => of("runs").some((url) => url.searchParams.get("workflow") === "ship-order"))
      .toBe(true);
    // None of the charts read before what is hidden was known. The runs of the day, read once
    // for the rows of each workflow, are read for every one: each row says its own.
    expect(
      asked.every(
        (url) =>
          url.searchParams.get("workflow") === "ship-order" ||
          (url.pathname.endsWith("/stats/runs") && !url.searchParams.has("workflow")),
      ),
    ).toBe(true);

    await charts.getByRole("combobox", { name: "Workflow" }).selectOptions("fulfill-order");
    await expect.poll(() => of("runs").at(-1)?.searchParams.get("workflow")).toBe("fulfill-order");
    expect(charts.getByText(/masqué des statistiques/).elements()).toEqual([]);
    // Every chart read for it before the test ends: none lands in the next one.
    for (const route of ["durations", "steps", "errors"]) {
      await expect
        .poll(() => of(route).at(-1)?.searchParams.get("workflow"), { message: route })
        .toBe("fulfill-order");
    }
  });

  it("draws no chart when every workflow is hidden from the statistics, and says so", async () => {
    asked = [];
    worker.use(getListHiddenStatsMockHandler({ workflows: ["fulfill-order", "ship-order"] }));
    const screen = await renderApp(page);
    const charts = screen.getByRole("region", { name: "Graphiques" });

    await expect
      .element(charts.getByText("Tous ses workflows sont masqués des statistiques."))
      .toBeVisible();
    expect(screen.getByRole("region", { name: "Lancements" }).elements()).toEqual([]);
    expect([...of("durations"), ...of("steps"), ...of("errors")]).toEqual([]);
    expect(of("runs").every((url) => !url.searchParams.has("workflow"))).toBe(true);
  });

  it("reads no chart once what is hidden is known, until the workflows are too", async () => {
    asked = [];
    let release = () => {};
    const listed = new Promise<void>((resolve) => {
      release = resolve;
    });
    onTestFinished(() => release());
    worker.use(
      getListHiddenStatsMockHandler({ workflows: ["fulfill-order"] }),
      getListEnvironmentWorkflowsMockHandler(async () => {
        await listed;
        return workflows;
      }),
    );
    const screen = await renderApp(page);
    const hidden = getListHiddenStatsQueryKey(project.id);
    await expect.poll(() => screen.queryClient.getQueryData(hidden)).toBeDefined();
    // The time the charts took to ask, when they did not wait.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect([...of("durations"), ...of("steps"), ...of("errors")]).toEqual([]);

    release();
    for (const route of ["durations", "steps", "errors"]) {
      await expect.poll(() => of(route).length, { message: route }).toBeGreaterThan(0);
      expect(of(route).map((url) => url.searchParams.get("workflow"))).toEqual(["ship-order"]);
    }
  });

  it("gives how long the runs lasted, active by default and in all on demand", async () => {
    const screen = await renderApp(page);
    const durations = screen.getByRole("region", { name: "Durée" });

    await expect
      .element(
        durations.getByRole("img", {
          name: "Durée active des runs terminés sur les dernières 24 h : p50 1,2 s, p95 3,4 s, p99 5,1 s.",
        }),
      )
      .toBeVisible();
    await expect
      .element(durations.getByText("Active : sans les attentes ni les sommeils"))
      .toBeVisible();
    await expect.element(durations.getByText("9 runs terminés")).toBeVisible();

    await durations.getByRole("button", { name: "Totale" }).click();
    await expect
      .element(
        durations.getByRole("img", {
          name: "Durée totale des runs terminés sur les dernières 24 h : p50 1 min, p95 2 min, p99 5 min.",
        }),
      )
      .toBeVisible();
  });

  it("ranks the slowest steps, and groups the errors, each group a way to its runs", async () => {
    asked = [];
    const screen = await renderApp(page);
    const steps = screen.getByRole("region", { name: "Étapes les plus lentes" });
    const errors = screen.getByRole("region", { name: "Erreurs regroupées" });

    const reserve = steps.getByRole("row", { name: /reserve/ });
    await expect.element(reserve).toHaveTextContent("reservefulfill-order2,4 s1 204");
    await expect
      .element(steps.getByRole("row", { name: /label/ }))
      .toHaveTextContent("labelship-order1,1 s312");
    expect(of("steps")[0]!.searchParams.get("limit")).toBe("10");

    await expect.element(errors.getByText("9 runs échoués en 3 groupes.")).toBeVisible();
    const stock = errors.getByRole("row", { name: /Stock insuffisant/ });
    await expect.element(stock).toBeVisible();
    const cells = (row: typeof stock) =>
      [...row.element().querySelectorAll("th, td")].map((cell) => cell.textContent);
    expect(cells(stock)).toEqual([
      "Stock insuffisant",
      "fulfill-order",
      "reserve",
      "7",
      `Par heure, le plus à ${hourOf(14)} : 5`,
      expect.any(String),
      "Voir ces runs",
    ]);
    const link = stock.getByRole("link", { name: "Voir ces runs" });
    const target = new URL(link.element().getAttribute("href")!, location.href);
    expect(target.pathname).toBe(`${page}/runs`);
    const search = Object.fromEntries(target.searchParams);
    expect(search).toMatchObject({
      workflow: "fulfill-order",
      status: "failed",
      step: "reserve",
      error: "Stock insuffisant",
      since: of("errors")[0]!.searchParams.get("from"),
    });
    // A run that failed outside any step: no step to filter on.
    const outside = errors.getByRole("row", { name: /Run timed out/ });
    await expect.element(outside).toBeVisible();
    expect(cells(outside).slice(0, 4)).toEqual(["Run timed out", "ship-order", "—", "1"]);
    const away = new URL(outside.getByRole("link").element().getAttribute("href")!, location.href);
    expect(away.searchParams.has("step")).toBe(false);
  });

  it("says when nothing ran in the window, panel by panel", async () => {
    worker.use(
      getReadEnvironmentRunStatsMockHandler({
        ...runStats,
        workflows: [],
      }),
      getReadEnvironmentDurationStatsMockHandler({
        ...durationStats,
        runs: hours(),
        total: { p50: gaps(), p95: gaps(), p99: gaps() },
        active: { p50: gaps(), p95: gaps(), p99: gaps() },
        overall: {
          runs: 0,
          total: { p50: null, p95: null, p99: null },
          active: { p50: null, p95: null, p99: null },
        },
      }),
      getReadEnvironmentStepStatsMockHandler({ ...stepStats, steps: [] }),
      getReadEnvironmentErrorStatsMockHandler({ ...errorStats, failed: 0, groups: 0, errors: [] }),
    );
    const screen = await renderApp(page);
    const charts = screen.getByRole("region", { name: "Graphiques" });

    await expect.element(charts.getByText("Aucun run lancé sur les dernières 24 h.")).toBeVisible();
    await expect
      .element(charts.getByText("Aucun run terminé sur les dernières 24 h."))
      .toBeVisible();
    await expect
      .element(charts.getByText("Aucune étape de code n'a tourné sur les dernières 24 h."))
      .toBeVisible();
    await expect
      .element(charts.getByText("Aucun run échoué sur les dernières 24 h."))
      .toBeVisible();
    expect(charts.getByRole("img").elements()).toHaveLength(0);
  });

  it("keeps the failure of one read inside its panel", async () => {
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/stats/durations", () =>
        HttpResponse.json(
          { problem: "failed", message: "The API of the project failed" },
          { status: 502 },
        ),
      ),
    );
    const screen = await renderApp(page);

    await expect
      .element(screen.getByRole("region", { name: "Durée" }).getByText("L'API du projet a échoué"))
      .toBeVisible();
    await expect
      .element(screen.getByRole("region", { name: "Lancements" }).getByRole("img"))
      .toBeVisible();
  });

  it("keeps what a read again that fails had read, said old, in its panel alone", async () => {
    const screen = await renderApp(page);
    const durations = screen.getByRole("region", { name: "Durée" });
    const chart = durations.getByRole("img", {
      name: "Durée active des runs terminés sur les dernières 24 h : p50 1,2 s, p95 3,4 s, p99 5,1 s.",
    });
    await expect.element(chart).toBeVisible();

    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/stats/durations", () =>
        HttpResponse.json({ message: "down" }, { status: 500 }),
      ),
    );
    await screen.queryClient.refetchQueries({
      predicate: (query) => String(query.queryKey[0]).includes("/stats/durations"),
    });

    await expect
      .element(
        durations.getByText(
          "Les durées n'ont pas pu être relues : elles sont montrées telles qu'elles étaient.",
          { exact: false },
        ),
      )
      .toBeVisible();
    await expect.element(chart).toBeVisible();
    await expect
      .element(screen.getByRole("region", { name: "Lancements" }).getByText(/pas pu être relus/))
      .not.toBeInTheDocument();
  });

  it("says a project before revision 8 does not count its runs over time, and asks it nothing", async () => {
    asked = [];
    worker.use(getReadEnvironmentHealthMockHandler(healthFrom({ ...up, revision: 7 })));
    const screen = await renderApp(page);
    const charts = screen.getByRole("region", { name: "Graphiques" });

    await expect
      .element(
        charts.getByText(
          "Le projet ne compte pas ses runs dans le temps : il sert la révision 7 de l'API d'administration. Mettez à jour le code de l'outil, dans les réglages du projet, pour avoir la révision 8.",
        ),
      )
      .toBeVisible();
    expect(charts.getByRole("button", { name: "24 h" }).elements()).toHaveLength(0);
    expect(asked).toHaveLength(0);
    // Its last failures listed one by one, as before the charts (P5 B).
    await expect.element(screen.getByRole("region", { name: "Derniers échecs" })).toBeVisible();
  });

  it("draws each group of errors over the buckets, its peak in words, in place of the last failures", async () => {
    const screen = await renderApp(page);
    const errors = screen.getByRole("region", { name: "Erreurs regroupées" });

    await expect.element(errors.getByRole("columnheader", { name: "Par heure" })).toBeVisible();
    const curve = errors
      .getByRole("row", { name: /Stock insuffisant/ })
      .getByRole("img", { name: `Par heure, le plus à ${hourOf(14)} : 5` });
    await expect.element(curve).toBeVisible();
    // A point a bucket, the peak at the top.
    const points = curve
      .element()
      .querySelector("polyline")!
      .getAttribute("points")!
      .split(" ")
      .map((point) => point.split(",").map(Number));
    expect(points).toHaveLength(24);
    expect(points[14]![1]).toBeLessThan(points[23]![1]!);
    expect(Math.min(...points.map(([, y]) => y!))).toBe(points[14]![1]);
    // On the scale of the table: one failure an hour rises a fifth as high as five.
    const label = errors
      .getByRole("row", { name: /Carrier timeout/ })
      .getByRole("img")
      .element()
      .querySelector("polyline")!
      .getAttribute("points")!
      .split(" ")
      .map((point) => Number(point.split(",")[1]));
    const base = points[0]![1]!;
    expect(base - Math.min(...label)).toBeCloseTo((base - points[14]![1]!) / 5, 1);
    // The same failures are not listed one by one under them (P5 A of the big test).
    await expect
      .element(screen.getByRole("region", { name: "Derniers échecs" }))
      .not.toBeInTheDocument();
  });

  it("draws the curve of another period by its own buckets", async () => {
    const screen = await renderApp(page);
    const charts = screen.getByRole("region", { name: "Graphiques" });
    await expect.element(charts.getByRole("columnheader", { name: "Par heure" })).toBeVisible();

    await charts.getByRole("button", { name: "7 j" }).click();

    await expect.element(charts.getByRole("columnheader", { name: "Par jour" })).toBeVisible();
  });
});
