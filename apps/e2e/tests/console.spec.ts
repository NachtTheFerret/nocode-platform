import { type Page } from "@playwright/test";

import { ADMIN_KEY, EMISSION, orderId, RUN, RUNS } from "#fixtures/data";
import { SHOP } from "#fixtures/environments";
import { call, cleaning, control } from "#fixtures/platform";
import { ADMIN_ORIGIN, type Journal } from "#fixtures/servers";
import { expect, test } from "#tests/fixtures";

// The console, the platform API and an admin API together: what the console shows is what the
// project gave, through the platform; what the console asks reaches the project as it should.

// Once, on a desktop: the layouts are the other specs' (the projects of tests/projects.ts).

/** What the fake admin API was asked under `prefix` (every test of the run shares it). */
async function journal(prefix: string) {
  return (await control<{ requests: Journal[] }>("GET", prefix, "requests")).requests;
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
      `/api/projects/${fixture.shop.environments.staging.projectId}/environments/${fixture.shop.environments.staging.environmentId}/health`,
    )
  ).json()) as {
    environment: {
      runs: Record<string, number>;
      recent: { hours: number; runs: number; failed: number };
    };
  };
  await openConsole(paths.environment("staging"));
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
    // The pill of the environment, on the card of its project: its problem in its name and its
    // tooltip.
    const said = `${SHOP.environments[name].name} : ${problem}`;
    const pill = page
      .getByRole("list", {
        name: `Environnements de ${SHOP.projects[SHOP.environments[name].project]}`,
      })
      .getByRole("link", { name: said, exact: true });
    await expect(pill).toBeVisible();
    await expect(pill).toHaveAttribute("title", said);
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
  await expect(page.getByRole("tabpanel", { name: "Données" })).toContainText(
    "Le projet ne donne pas ses tables : il sert la révision 0 de l'API d'administration.",
  );
  await openConsole(`${paths.database("old")}?tab=engine`);
  await expect(page.getByRole("region", { name: "Moteur" })).toContainText(
    "il sert la révision 0 de l'API d'administration",
  );
  await openConsole(paths.runs({}, "old"));
  await expect(page.locator("[data-run]").first()).toBeVisible();
});

test("gives Production its address and key on its settings, tests them, and reads it with the key sealed", async ({
  page,
  fixture,
  openConsole,
}, testInfo) => {
  // In the project of the live runs of this width, whose Production no other test reads.
  const { projectId, production } = fixture.live[testInfo.project.name]!;
  const settings = `/projects/${projectId}/environments/${production}/settings`;
  // Left by a run that stopped halfway: back as the project made it, as at the end.
  const forget = async () => {
    const { projects } = await call<{
      projects: { id: string; applications: { id: string }[] }[];
    }>("GET", "/projects");
    const applications = projects.find((project) => project.id === projectId)!.applications;
    await call("PUT", `/projects/${projectId}/environments/${production}`, {
      name: "Production",
      deployments: applications.map(({ id }) => ({ application: id, deployed: false })),
    });
  };
  await cleaning(forget, async () => {
    await openConsole(settings);
    await page.getByRole("switch", { name: "API principale : Déployée dans Production" }).click();
    await page.getByRole("textbox", { name: "Adresse" }).fill(`${ADMIN_ORIGIN}/ok`);
    await page.getByLabel("Clé d'administration").fill(ADMIN_KEY);
    await page.getByRole("button", { name: "Tester la connexion d'API principale" }).click();
    await expect(page.getByText(/^Répond · révision 1 · \d+ ms$/)).toBeVisible();
    await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
    await expect(page.getByText("Enregistré.")).toBeVisible();
    // Sealed: said, never shown.
    await expect(page.getByText(/^Clé enregistrée/)).toBeVisible();

    // Its dashboard, which reads it through the key just sealed.
    await page.getByRole("link", { name: "Annuler" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Tableau de bord" })).toBeFocused();
    // Its runs counted: what only an answer to the key gives.
    await expect(page.locator("main dl dt").filter({ hasText: "Lancés en 24 h" })).toBeVisible();
  });
});

test("filters the runs of a project of revision 3 in words, and saves the query as a view", async ({
  page,
  fixture,
  paths,
  openConsole,
}, testInfo) => {
  const name = `Échecs ${testInfo.project.name}`;
  const views = `/projects/${fixture.flux.id}/views`;
  // Left by a run that stopped halfway: gone first, as at the end.
  const forget = async () => {
    const { views: kept } = await call<{ views: { id: string; name: string }[] }>("GET", views);
    for (const view of kept.filter((candidate) => candidate.name === name)) {
      await call("DELETE", `${views}/${view.id}`);
    }
  };
  await cleaning(forget, async () => {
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
    // The condition of the view, a chip of the bar; the field left for words.
    await expect(page.getByRole("list", { name: "Conditions" }).getByRole("listitem")).toHaveText([
      "statut:échoué",
    ]);
    await expect(bar).toHaveValue("");
  });
});

test("reads the rows of a table of revision 6 page by page, and draws the tables", async ({
  page,
  paths,
  openConsole,
}) => {
  await openConsole(paths.fluxDatabase());
  // The first table by name, then the orders.
  await expect(page.getByRole("table", { name: "Lignes de categories" })).toContainText("Maison");
  await page.getByRole("combobox", { name: "Table" }).selectOption("orders");
  const pages = page.getByRole("navigation", { name: "Pages de lignes" });
  await expect(pages).toContainText(/^120 lignes · page 1 sur 3/);
  await pages.getByRole("button", { name: "Page suivante" }).click();
  await expect(pages).toContainText(/^120 lignes · page 2 sur 3/);
  await expect(page.getByRole("table", { name: "Lignes de orders" })).toContainText(
    "01a1c9f4-2e18-7a3b-9c41-000000000050",
  );

  await page.getByRole("tab", { name: "MCD" }).click();
  const relations = page.getByRole("region", { name: "Relations" });
  await expect(relations).toContainText("orders.product_id → products.id · 1 à N");
  await expect(relations).toContainText("categories.parent_id → categories.id · 1 à N");
  // Back to the data: the same page of the same table.
  await page.getByRole("tab", { name: "Données" }).click();
  await expect(pages).toContainText(/^120 lignes · page 2 sur 3/);
});

test("adds, changes and deletes rows through the platform, each write sent once to the project", async ({
  page,
  paths,
  openConsole,
}) => {
  const writes = async () =>
    (await journal("r2/api")).filter((request) => request.method !== "GET");
  const before = (await writes()).length;
  await openConsole(paths.fluxDatabase("?table=orders"));
  const product = "019e4b20-7c13-7d4a-8e52-1f6a3c9d0b48";

  await page.getByRole("button", { name: "Ajouter une ligne" }).click();
  const added = page.getByRole("region", { name: "Nouvelle ligne de orders" });
  await added.getByLabel("product_id", { exact: true }).fill(product);
  await added.getByLabel("quantity", { exact: true }).fill("3");
  await added.getByRole("button", { name: "Ajouter la ligne" }).click();
  // The row as the project wrote it, its id given there.
  const shown = page.getByRole("region", { name: /^Ligne 01a1d2b6-/ });
  await expect(shown.getByRole("status")).toHaveText("Ligne ajoutée.");
  await shown.getByRole("button", { name: "Fermer" }).click();

  await page.getByRole("button", { name: `Ouvrir la ligne ${orderId(1)}` }).click();
  const changed = page.getByRole("region", { name: `Ligne ${orderId(1)}` });
  await changed.getByLabel("status", { exact: true }).fill("shipped");
  await changed.getByRole("button", { name: "Enregistrer" }).click();
  await expect(changed.getByRole("status")).toHaveText("Ligne enregistrée.");

  await page.getByRole("checkbox", { name: `Choisir la ligne ${orderId(2)}` }).check();
  await page.getByRole("button", { name: "Supprimer 1 ligne" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Supprimer la ligne" }).click();
  await expect(page.getByText("1 ligne supprimée.")).toBeVisible();

  const asked = { path: "tables/orders/rows", query: {}, authorized: true };
  expect((await writes()).slice(before)).toEqual([
    { method: "POST", ...asked, body: { values: { product_id: product, quantity: "3" } } },
    {
      method: "PATCH",
      ...asked,
      body: { key: { id: orderId(1) }, values: { status: "shipped" } },
    },
    { method: "DELETE", ...asked, body: { keys: [{ id: orderId(2) }] } },
  ]);
});
