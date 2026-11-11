import { type Page } from "@playwright/test";

import { EMISSION, RUN, RUNS } from "#fixtures/data";
import { SHOP } from "#fixtures/environments";
import { ADMIN_ORIGIN } from "#fixtures/servers";
import { expect, test } from "#tests/fixtures";

// The console, the platform API and an admin API together: what the console shows is what the
// project gave, through the platform; what the console asks reaches the project as it should.

test.skip(
  ({ viewport }) => viewport!.width < 1280,
  "once, on a desktop: the layouts are the other specs'",
);

interface Journal {
  method: string;
  path: string;
  query: Record<string, string>;
  authorized: boolean;
}

/** What the fake admin API was asked under `prefix` (every test of the run shares it). */
async function journal(prefix: string): Promise<Journal[]> {
  const response = await fetch(`${ADMIN_ORIGIN}/${prefix}/control/requests`);
  return ((await response.json()) as { requests: Journal[] }).requests;
}

/** The number in each tile of the overview, by its label. */
const tiles = (page: Page) =>
  page.evaluate(() => {
    const values: Record<string, string> = {};
    for (const term of document.querySelectorAll("main dl dt")) {
      const value = term.nextElementSibling;
      if (value?.tagName === "DD") {
        values[(term.textContent ?? "").replace(/\s+/g, " ").trim()] = (
          value.textContent ?? ""
        ).trim();
      }
    }
    return values;
  });

test("the overview shows the counts the project gave, as the platform relayed them", async ({
  page,
  fixture,
  paths,
  openConsole,
}) => {
  const state = (await (
    await page.request.get(
      `/api/projects/${fixture.shop.id}/environments/${fixture.shop.environments.local}/state`,
    )
  ).json()) as {
    runs: Record<string, number>;
    recent: { hours: number; runs: number; failed: number };
  };
  await openConsole(paths.environment("local"));
  const shown = await tiles(page);
  const count = (status: string) => String(state.runs[status] ?? 0);
  expect(shown).toMatchObject({
    "En cours": count("running"),
    "En file": count("pending"),
    Dormants: String((state.runs.sleeping ?? 0) + (state.runs.waiting ?? 0)),
    "En pause": count("paused"),
    "Échoués en 24 h": String(state.recent.failed),
    "Lancés en 24 h": String(state.recent.runs),
  });
  // And they are not nothing: the fixed data has runs of every kind.
  expect(Number(shown["Échoués en 24 h"])).toBeGreaterThan(0);
});

test("a chip of the status reaches the project as status=failed, and the older page as its cursor", async ({
  page,
  paths,
  openConsole,
}) => {
  await openConsole(paths.runs(), { preferences: { pageSize: 25 } });
  await page.getByRole("button", { name: /^Statut/ }).click();
  await page.getByRole("menuitemradio", { name: "Échoué" }).click();
  await expect(page).toHaveURL(/status=failed/);
  // The rows shown: the list keeps its rows while it reads the next ones, as many (25), so a
  // count alone would read the old ones.
  const shown = () =>
    page.locator("[data-run]").evaluateAll((elements) => elements.map((row) => row.dataset.run));
  const failed = RUNS.filter((run) => run.status === "failed");
  // The first page is the 25 most recent failed runs, in the order of the project.
  await expect.poll(shown).toEqual(failed.slice(0, 25).map((run) => run.id));
  const last = failed[24]!.id;

  await page.getByRole("button", { name: /Runs plus anciens/ }).click();
  await expect.poll(shown).toEqual(failed.slice(25).map((run) => run.id));
  const asked = await journal("ok");
  expect(
    asked.some(
      (request) =>
        request.path === "runs" &&
        request.query.status === "failed" &&
        request.query.limit === "25" &&
        request.query.after === last &&
        request.authorized,
    ),
    "the project was asked for the failed runs after the last of the first page, with its key",
  ).toBe(true);
});

test("an emission whose key holds # and : opens from the timeline, its key encoded on its way to the project", async ({
  page,
  paths,
  openConsole,
}) => {
  // What the platform answered to the reads of a step, by address. The journal of the fake cannot
  // tell what the console asked: the global setup already asked it for this step.
  const reads: string[] = [];
  page.on("response", (response) => {
    const { pathname } = new URL(response.url());
    if (pathname.includes("/steps/")) {
      reads.push(`${response.status()} ${pathname.slice(pathname.indexOf("/runs/"))}`);
    }
  });
  await openConsole(paths.run(RUN.emitted));
  await page
    .getByRole("table", { name: "Étapes du run" })
    .getByRole("row")
    .filter({ hasText: EMISSION })
    .click();
  await expect.poll(() => new URL(page.url()).searchParams.get("step")).toBe(EMISSION);
  await expect(page.getByRole("heading", { level: 2, name: EMISSION })).toBeVisible();
  // Its whole key, encoded: cut at its # on the way, by the console or the platform, it would be
  // a step the project lacks (404).
  await expect
    .poll(() => reads, "the reads of the step")
    .toContain(`200 /runs/${RUN.emitted}/steps/${encodeURIComponent(EMISSION)}`);
});

const PROBLEMS = [
  ["production", "Clé refusée : vérifiez la clé ADMIN_API_KEY"],
  ["closed", "API d'administration fermée : pas de clé ADMIN_API_KEY dans son .env"],
  ["garbage", "Réponse illisible : le projet suit une autre version de l'API d'administration"],
  ["unreachable", "Injoignable : pas de réponse"],
] as const;

for (const [name, problem] of PROBLEMS) {
  test(`an environment ${SHOP.environments[name].name.toLowerCase()} says its problem, on its overview and on the home page`, async ({
    page,
    paths,
    openConsole,
  }) => {
    await openConsole(paths.environment(name));
    await expect(page.getByRole("main").getByRole("alert")).toContainText(problem);
    await expect(page.getByRole("button", { name: "Réessayer" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Voir le projet" })).toBeVisible();
    // No way to runs that could only fail to load.
    await expect(page.getByRole("link", { name: "Tous les runs" })).toHaveCount(0);

    await openConsole(paths.home);
    // The line of the environment, inside the card of its project.
    const line = page
      .getByRole("main")
      .getByRole("listitem")
      .filter({
        has: page.getByRole("link", { name: SHOP.environments[name].name, exact: true }),
      })
      .last();
    await expect(line).toContainText(problem);
  });
}

test("an environment of revision 0 says what it does not give, and shows its runs", async ({
  page,
  paths,
  openConsole,
}) => {
  await openConsole(paths.environment("old"));
  await expect(page.getByRole("region", { name: "Moteur" })).toContainText(
    "il sert la révision 0 de l'API d'administration",
  );
  // Its counts are those of all its runs, since the start.
  await expect(page.getByText("Échoués, depuis le début")).toBeVisible();
  await openConsole(paths.runs({}, "old"));
  await expect(page.locator("[data-run]").first()).toBeVisible();
});
