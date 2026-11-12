import { type Page } from "@playwright/test";

import { ADMIN_KEY, EMISSION, RUN, RUNS } from "#fixtures/data";
import { FLUX, SHOP } from "#fixtures/environments";
import { ADMIN_ORIGIN, API_ORIGIN } from "#fixtures/servers";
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
  const { environment: state } = (await (
    await page.request.get(
      `/api/projects/${fixture.shop.id}/environments/${fixture.shop.environments.local}/health`,
    )
  ).json()) as {
    environment: {
      runs: Record<string, number>;
      recent: { hours: number; runs: number; failed: number };
    };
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
    // Where a key or an address is mended.
    await expect(
      page.getByRole("main").getByRole("alert").getByRole("link", { name: "Ouvrir les réglages" }),
    ).toBeVisible();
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
  // Its counts are those of all its runs, since the start.
  await expect(page.getByText("Échoués, depuis le début")).toBeVisible();
  await openConsole(paths.database("old"));
  await expect(page.getByRole("region", { name: "Moteur" })).toContainText(
    "il sert la révision 0 de l'API d'administration",
  );
  await openConsole(paths.runs({}, "old"));
  await expect(page.locator("[data-run]").first()).toBeVisible();
});

test("makes an environment on its page, tests it, changes it and deletes it", async ({
  page,
  fixture,
  openConsole,
}, testInfo) => {
  // In the project of the live runs, which no other test counts the environments of.
  const { projectId } = fixture.live[testInfo.project.name]!;
  const name = `Essai ${testInfo.project.name}`;
  // Left by a run that stopped halfway: gone first, as at the end.
  const forget = async () => {
    const { projects } = (await (await fetch(`${API_ORIGIN}/projects`)).json()) as {
      projects: { id: string; environments: { id: string; name: string }[] }[];
    };
    const environment = projects
      .find((project) => project.id === projectId)
      ?.environments.find((candidate) => candidate.name.startsWith(name));
    if (environment) {
      await fetch(`${API_ORIGIN}/projects/${projectId}/environments/${environment.id}`, {
        method: "DELETE",
      });
    }
  };
  await forget();
  try {
    await openConsole(`/projects/${projectId}/environments/new`);
    await page.getByRole("textbox", { name: "Nom" }).fill(name);
    await page.getByRole("textbox", { name: "Adresse" }).fill(`${ADMIN_ORIGIN}/ok`);
    await page.getByLabel("Clé d'administration").fill(ADMIN_KEY);
    await page.getByRole("button", { name: "Tester la connexion d'API principale" }).click();
    await expect(page.getByText(/^Répond · révision 1 · \d+ ms$/)).toBeVisible();
    await page.getByRole("button", { name: "Créer l'environnement" }).click();

    // Its dashboard, which reads it through the key just sealed; the switch names it.
    await expect(page).toHaveURL(/\/environments\/essai-/);
    await expect(page.getByRole("heading", { level: 1, name: "Tableau de bord" })).toBeFocused();
    await page.locator("main header").getByRole("link", { name: "Réglages", exact: true }).click();
    await expect(page.getByText(/^Clé enregistrée/)).toBeVisible();
    await page.getByRole("textbox", { name: "Nom" }).fill(`${name} 2`);
    await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
    await expect(page.getByText("Enregistré.")).toBeVisible();

    await page.getByRole("button", { name: "Supprimer l'environnement…" }).click();
    await page.getByRole("button", { name: `Je veux supprimer ${name} 2` }).click();
    await page.keyboard.type(`${name} 2`);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { level: 1, name: "Direct" })).toBeFocused();
    await expect(page.getByRole("heading", { level: 2, name: `${name} 2` })).toHaveCount(0);
  } finally {
    await forget();
  }
});

test("keeps a box of the Flux where it was moved, after a reload, until it is put back", async ({
  page,
  openConsole,
}, testInfo) => {
  // A project of its own: the Flux of the others keeps its layout while their specs run.
  const name = `Flux déplacé ${testInfo.project.name}`;
  const forget = async () => {
    const { projects } = (await (await fetch(`${API_ORIGIN}/projects`)).json()) as {
      projects: { id: string; name: string }[];
    };
    for (const project of projects.filter((candidate) => candidate.name === name)) {
      await fetch(`${API_ORIGIN}/projects/${project.id}`, { method: "DELETE" });
    }
  };
  await forget();
  try {
    const response = await fetch(`${API_ORIGIN}/projects`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name,
        applications: FLUX.applications,
        environment: {
          name: "Local",
          deployments: FLUX.applications.map(({ slug, type }) =>
            type === "api"
              ? {
                  application: slug,
                  deployed: true,
                  url: `${ADMIN_ORIGIN}/r2/${slug}`,
                  key: ADMIN_KEY,
                }
              : { application: slug, deployed: true, url: `${ADMIN_ORIGIN}/health` },
          ),
        },
      }),
    });
    expect(response.ok, await response.clone().text()).toBe(true);
    const created = (await response.json()) as { id: string; environments: { id: string }[] };
    const saved = async () =>
      (
        (await (await fetch(`${API_ORIGIN}/projects/${created.id}/layout`)).json()) as {
          boxes: Record<string, { x: number; y: number }>;
        }
      ).boxes;
    const top = () =>
      page
        .getByRole("button", { name: /^Expéditions shipping/ })
        .evaluate((header) => Number.parseFloat(header.parentElement!.style.top));

    await openConsole(`/projects/${created.id}/environments/${created.environments[0]!.id}/flux`);
    const before = await top();
    await page.getByRole("button", { name: /^Expéditions shipping/ }).focus();
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await expect.poll(saved).not.toEqual({});

    await page.reload();
    await expect(page.getByRole("button", { name: /^Expéditions shipping/ })).toBeVisible();
    expect(await top()).toBe(before + 48);

    await page.getByRole("button", { name: "Réorganiser" }).click();
    await page
      .getByRole("alertdialog", { name: "Réorganiser le flux ?" })
      .getByRole("button", { name: "Réorganiser" })
      .click();
    await expect.poll(top).toBe(before);
    await expect.poll(saved).toEqual({});
  } finally {
    await forget();
  }
});

test("filters the runs of a project of revision 3 in words, and saves the query as a view", async ({
  page,
  fixture,
  paths,
  openConsole,
}, testInfo) => {
  const name = `Échecs ${testInfo.project.name}`;
  const views = `${API_ORIGIN}/projects/${fixture.flux.id}/views`;
  // Left by a run that stopped halfway: gone first, as at the end.
  const forget = async () => {
    const { views: kept } = (await (await fetch(views)).json()) as {
      views: { id: string; name: string }[];
    };
    for (const view of kept.filter((candidate) => candidate.name === name)) {
      await fetch(`${views}/${view.id}`, { method: "DELETE" });
    }
  };
  await forget();
  try {
    await openConsole(paths.fluxRuns());
    const bar = page.getByRole("combobox", { name: "Requête des runs" });
    await bar.fill("statut:échoué");
    await bar.press("Enter");

    await expect(page).toHaveURL(/[?&]status=failed(&|$)/);
    // Every run of the page failed: none says another status.
    const table = page.getByRole("table");
    await expect(table.getByText("Échoué", { exact: true }).first()).toBeVisible();
    for (const other of ["Terminé", "En cours", "En file", "Attend un événement"]) {
      await expect(table.getByText(other, { exact: true })).toHaveCount(0);
    }

    await page.getByRole("button", { name: "Vues" }).click();
    await page.getByRole("menuitem", { name: "Enregistrer la requête…" }).click();
    await page.getByRole("textbox", { name: "Nom de la vue" }).fill(name);
    await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
    await expect(page.getByRole("button", { name: `Vues : ${name}` })).toBeVisible();

    await openConsole(paths.fluxRuns());
    await page.getByRole("button", { name: "Vues" }).click();
    await page.getByRole("menuitem", { name }).click();
    await expect(page).toHaveURL(/[?&]status=failed(&|$)/);
    await expect(bar).toHaveValue("statut:échoué");
  } finally {
    await forget();
  }
});
