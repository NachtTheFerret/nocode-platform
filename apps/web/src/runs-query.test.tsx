import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";
import { userEvent } from "vitest/browser";

import {
  getListSavedViewsQueryKey,
  getReadEnvironmentHealthQueryKey,
} from "#src/api/generated/api";
import {
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentHealthMockHandler,
  getReadEnvironmentRunFacetsMockHandler,
} from "#src/api/generated/api.msw";
import type { EnvironmentHealth } from "#src/api/generated/api.schemas";
import { POLL_MS } from "#src/lib/polling";
import { health, healthFrom, LOCAL, project, PROJECT, runs, workflows } from "#src/test-fixtures";
import { mockApi, pollingClock, renderApp } from "#src/testing";

/** An environment whose reader serves revision 3: its filters and its facets. */
const revision3: EnvironmentHealth = {
  ...health,
  environment:
    health.environment.state === "up" ? { ...health.environment, revision: 3 } : health.environment,
};

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getListEnvironmentRunsMockHandler(runs),
  getReadEnvironmentHealthMockHandler(revision3),
  getReadEnvironmentRunFacetsMockHandler({
    status: { failed: 3, running: 2, completed: 40 },
    workflow: { "fulfill-order": 30, "ship-order": 15 },
    version: { "1": 20, "2": 25 },
  }),
);

const page = "/projects/boutique/environments/local/runs";

/** The chips of the bar: the conditions of the query. */
const conditions = (screen: Awaited<ReturnType<typeof renderApp>>) =>
  screen.getByRole("list", { name: "Conditions" });

/** The query each read of the list sends, as the API gets it. */
function asked() {
  const queries: URLSearchParams[] = [];
  worker.use(
    http.get("*/projects/:projectId/environments/:environmentId/runs", ({ request }) => {
      queries.push(new URL(request.url).searchParams);
      return HttpResponse.json(runs);
    }),
  );
  return queries;
}

describe("the query of the runs, from revision 3", () => {
  it("reads the words of the bar, keeps each condition in the address, and asks the API for them", async () => {
    const queries = asked();
    const screen = await renderApp(page);
    const bar = screen.getByRole("combobox", { name: "Requête des runs" });

    await bar.fill("statut:échoué,en-cours depuis:24h durée:>5s tri:long dupont");
    await userEvent.keyboard("{Enter}");

    await expect
      .poll(() => screen.router.state.location.search)
      .toEqual({
        status: "failed,running",
        since: "24h",
        duration: ">5s",
        sort: "longest",
        q: "dupont",
      });
    await expect.poll(() => queries.at(-1)?.get("status")).toBe("failed,running");
    const last = queries.at(-1)!;
    expect(last.get("minDuration")).toBe("5000");
    expect(last.get("input")).toBe("dupont");
    expect(last.get("sort")).toBe("duration");
    expect(last.get("order")).toBe("desc");
    expect(Date.now() - Date.parse(last.get("from")!)).toBeGreaterThan(23 * 3_600_000);
    await expect.element(screen.getByText(/du plus long au plus court/)).toBeInTheDocument();
    // Each condition a chip; the words of the input stay in the field.
    await expect
      .element(conditions(screen))
      .toHaveTextContent("statut:échoué,en-coursdepuis:24hdurée:>5stri:long");
    await expect.element(bar).toHaveValue("dupont");
  });

  it("waits for the revision of a project whose health answers late, then asks every condition of the address", async () => {
    const late = Promise.withResolvers<void>();
    // Never left hanging: the worker stops at the end of the file.
    onTestFinished(() => late.resolve());
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/health", async () => {
        await late.promise;
        return HttpResponse.json(revision3);
      }),
    );
    const queries = asked();
    const screen = await renderApp(`${page}?status=failed,running&since=24h&sort=oldest&q=dupont`);

    // The place is known: the list could be asked, but not before the revision is.
    await expect.poll(() => document.title).toBe("Runs · Local");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(queries).toEqual([]);
    expect(screen.getByText(/Ce projet sert la révision/).query()).toBeNull();

    late.resolve();
    await expect.poll(() => queries.length).toBeGreaterThan(0);
    const first = queries[0]!;
    expect(first.get("status")).toBe("failed,running");
    expect(first.get("input")).toBe("dupont");
    expect(first.get("from")).not.toBeNull();
    expect(first.get("sort")).toBe("createdAt");
    expect(first.get("order")).toBe("asc");
    await expect.element(screen.getByRole("button", { name: /^Période/ })).toBeVisible();
    expect(screen.getByText(/Ce projet sert la révision/).query()).toBeNull();
  });

  it("keeps the revision it read when the environment can no longer be read: the list asks as it did", async () => {
    const clock = pollingClock();
    let closed = false;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/health", () =>
        HttpResponse.json(
          closed ? healthFrom({ state: "closed", message: "The admin API is closed" }) : revision3,
        ),
      ),
    );
    const queries = asked();
    const screen = await renderApp(`${page}?status=failed,running`);
    await expect.poll(() => queries.at(-1)?.get("status")).toBe("failed,running");

    closed = true;
    const healthKey = getReadEnvironmentHealthQueryKey(PROJECT, LOCAL);
    await clock.until(
      () =>
        screen.queryClient.getQueryData<EnvironmentHealth>(healthKey)?.environment.state ===
        "unread",
      POLL_MS.environment,
    );
    const before = queries.length;
    // The list reads again, live, as it did.
    await clock.until(() => queries.length > before, 1000);

    expect(queries.slice(before).map((query) => query.get("status"))).not.toContain("failed");
    expect(queries.at(-1)?.get("status")).toBe("failed,running");
    expect(screen.getByText(/Ce projet sert la révision/).query()).toBeNull();
  });

  it("completes a key, then its values, from the list the arrows go through: a value chosen applies as a chip", async () => {
    const screen = await renderApp(page);
    const bar = screen.getByRole("combobox", { name: "Requête des runs" });

    await bar.fill("sta");
    await expect.element(screen.getByRole("option", { name: "statut:" })).toBeVisible();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect.element(bar).toHaveValue("statut:");
    await expect.element(screen.getByRole("option", { name: "échoué" })).toBeVisible();

    await userEvent.keyboard("éch{ArrowDown}{Enter}");
    // Its condition is whole: a chip, and the field empty for the next one.
    await expect.poll(() => screen.router.state.location.search).toEqual({ status: "failed" });
    await expect.element(conditions(screen)).toHaveTextContent("statut:échoué");
    await expect.element(bar).toHaveValue("");
    await expect.element(bar).toHaveFocus();
  });

  it("shows each condition of the address as a chip, and the words of the input in the field", async () => {
    const screen = await renderApp(`${page}?status=failed&since=24h&q=dupont`);
    const bar = screen.getByRole("combobox", { name: "Requête des runs" });

    await expect.element(bar).toHaveValue("dupont");
    const chips = conditions(screen).getByRole("listitem");
    await expect.element(chips.nth(0)).toHaveTextContent("statut:échoué");
    await expect.element(chips.nth(1)).toHaveTextContent("depuis:24h");
    expect(chips.elements()).toHaveLength(2);
  });

  it("takes a condition away with the × of its chip, and its facet says so", async () => {
    const screen = await renderApp(`${page}?status=failed&workflow=fulfill-order`);

    await screen.getByRole("button", { name: "Retirer workflow:fulfill-order" }).click();

    await expect.poll(() => screen.router.state.location.search).toEqual({ status: "failed" });
    await expect.element(conditions(screen)).toHaveTextContent("statut:échoué");
    await expect.element(screen.getByRole("button", { name: /^Workflow\s*tous$/ })).toBeVisible();
  });

  it("takes the last chip back into the empty field with Backspace, to change it", async () => {
    const screen = await renderApp(`${page}?status=failed&since=24h`);
    const bar = screen.getByRole("combobox", { name: "Requête des runs" });
    await bar.click();

    await userEvent.keyboard("{Backspace}");
    await expect.element(bar).toHaveValue("depuis:24h");
    await expect.poll(() => screen.router.state.location.search).toEqual({ status: "failed" });
    await userEvent.keyboard("{Backspace}{Backspace}{Backspace}7j{Enter}");

    await expect
      .poll(() => screen.router.state.location.search)
      .toEqual({ status: "failed", since: "7j" });
  });

  it("replaces the chip of a condition typed again", async () => {
    const screen = await renderApp(`${page}?status=failed&since=24h`);

    await screen.getByRole("combobox", { name: "Requête des runs" }).fill("statut:terminé");
    await userEvent.keyboard("{Enter}");

    await expect
      .poll(() => screen.router.state.location.search)
      .toEqual({ status: "completed", since: "24h" });
  });

  it("opens its propositions under the word being typed, what was typed of each in colour", async () => {
    const screen = await renderApp(page);
    const bar = screen.getByRole("combobox", { name: "Requête des runs" });

    await bar.fill("sta");
    const list = screen.getByRole("listbox", { name: "Propositions" });
    await expect.element(list).toBeVisible();
    const atStart = list.element().getBoundingClientRect().left;
    const key = screen.getByRole("option", { name: /^statut:/ });
    // What it is, beside it; what was typed, in the blue of a chosen row.
    await expect.element(key).toHaveTextContent("statut:Statut du run");
    expect(key.element().querySelector("mark")?.textContent).toBe("sta");

    await bar.fill("statut:échoué wor");
    await expect.element(screen.getByRole("option", { name: /^workflow:/ })).toBeVisible();
    // Further right than at the start of the field: where the word `wor` starts.
    const field = bar.element() as HTMLInputElement;
    const range = document.createElement("span");
    range.style.font = getComputedStyle(field).font;
    range.style.position = "absolute";
    range.style.whiteSpace = "pre";
    range.textContent = "statut:échoué ";
    document.body.append(range);
    const before = range.getBoundingClientRect().width;
    range.remove();
    const left = list.element().getBoundingClientRect().left;
    expect(left - atStart).toBeGreaterThan(before - 4);
    expect(left - atStart).toBeLessThan(before + 4);
  });

  it("gives a search of words a period of 7 days when it names none, and keeps the one taken away (ADR 0018)", async () => {
    const queries = asked();
    const screen = await renderApp(page);
    const bar = screen.getByRole("combobox", { name: "Requête des runs" });

    await bar.fill("dupont");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => screen.router.state.location.search)
      .toEqual({ q: "dupont", since: "7j" });
    await expect.element(conditions(screen)).toHaveTextContent("depuis:7j");
    await expect.poll(() => queries.at(-1)?.get("input")).toBe("dupont");
    const from = Date.parse(queries.at(-1)!.get("from")!);
    expect(Date.now() - from).toBeGreaterThan(6.9 * 86_400_000);

    // Taken away: the search reads every run, as asked.
    await screen.getByRole("button", { name: "Retirer depuis:7j" }).click();
    await expect.poll(() => screen.router.state.location.search).toEqual({ q: "dupont" });
    // Another search of words, with no period still: none comes back.
    await bar.fill("durand");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => screen.router.state.location.search).toEqual({ q: "durand" });
  });

  it("keeps the period a search of words names", async () => {
    const screen = await renderApp(page);
    await screen.getByRole("combobox", { name: "Requête des runs" }).fill("depuis:24h dupont");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => screen.router.state.location.search)
      .toEqual({ q: "dupont", since: "24h" });
  });

  it("reads a link to a search of words with no period over every run, and offers to bound it when it fails", async () => {
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/runs", () =>
        HttpResponse.json(
          { statusCode: 502, problem: "environment_error", message: "The environment failed" },
          { status: 502 },
        ),
      ),
    );
    const screen = await renderApp(`${page}?q=dupont`);
    const offer = screen.getByRole("button", { name: "Chercher sur les 7 derniers jours" });
    await expect.element(offer).toBeVisible();
    expect(screen.router.state.location.search).toEqual({ q: "dupont" });

    await offer.click();
    await expect
      .poll(() => screen.router.state.location.search)
      .toEqual({ q: "dupont", since: "7j" });
  });

  it("offers no period when a failed read was bounded already", async () => {
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/runs", () =>
        HttpResponse.json(
          { statusCode: 502, problem: "environment_error", message: "The environment failed" },
          { status: 502 },
        ),
      ),
    );
    const screen = await renderApp(`${page}?q=dupont&since=24h`);
    await expect.element(screen.getByRole("button", { name: "Réessayer" })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Chercher sur les 7 derniers jours" }))
      .not.toBeInTheDocument();
  });

  it("says what it cannot read, and still applies the rest", async () => {
    const screen = await renderApp(page);

    await screen
      .getByRole("combobox", { name: "Requête des runs" })
      .fill("couleur:rouge statut:échoué");
    await userEvent.keyboard("{Enter}");

    await expect
      .element(screen.getByRole("alert").getByText(/« couleur » n'est pas un filtre/))
      .toBeVisible();
    await expect.poll(() => screen.router.state.location.search).toEqual({ status: "failed" });
  });

  it("ticks several statuses in a facet, each saying how many runs it gives, and shows them as a chip of the bar", async () => {
    const screen = await renderApp(page);

    await screen.getByRole("button", { name: /^Statut/ }).click();
    const failed = screen.getByRole("menuitemcheckbox", { name: /^Échoué/ });
    await expect.element(failed.getByText("3", { exact: true })).toBeVisible();
    await failed.click();
    await screen.getByRole("menuitemcheckbox", { name: /^En cours/ }).click();
    await userEvent.keyboard("{Escape}");

    await expect
      .poll(() => screen.router.state.location.search)
      .toEqual({ status: "failed,running" });
    await expect.element(conditions(screen)).toHaveTextContent("statut:échoué,en-cours");
  });

  it("chooses a period, a duration and an order in their facets, and clears them all", async () => {
    const screen = await renderApp(page);

    await screen.getByRole("button", { name: /^Période/ }).click();
    await screen.getByRole("menuitemradio", { name: "7 jours" }).click();
    await screen.getByRole("button", { name: /^Tri/ }).click();
    await screen.getByRole("menuitemradio", { name: "ancien" }).click();

    await expect
      .poll(() => screen.router.state.location.search)
      .toEqual({ since: "7j", sort: "oldest" });
    await screen.getByRole("button", { name: "Tout effacer" }).click();
    await expect.poll(() => screen.router.state.location.search).toEqual({});
  });
});

describe("the views of the runs", () => {
  /** The views of the project, kept as the API would, and the bodies it was sent. */
  function views() {
    let kept: { id: string; name: string; query: Record<string, unknown>; createdAt: string }[] =
      [];
    const sent: unknown[] = [];
    worker.use(
      http.get("*/projects/:projectId/views", () => HttpResponse.json({ views: kept })),
      http.post("*/projects/:projectId/views", async ({ request }) => {
        const body = (await request.json()) as { name: string; query: Record<string, unknown> };
        sent.push(body);
        const view = {
          id: `0198f0b2-0000-7000-8000-00000000010${kept.length}`,
          createdAt: "2026-11-12T10:00:00.000Z",
          ...body,
        };
        kept = [...kept, view];
        return HttpResponse.json(view, { status: 201 });
      }),
      http.patch("*/projects/:projectId/views/:viewId", async ({ request, params }) => {
        const body = (await request.json()) as { name: string };
        sent.push(body);
        kept = kept.map((view) => (view.id === params.viewId ? { ...view, ...body } : view));
        return HttpResponse.json(kept.find((view) => view.id === params.viewId));
      }),
      http.delete("*/projects/:projectId/views/:viewId", ({ params }) => {
        kept = kept.filter((view) => view.id !== params.viewId);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    return sent;
  }

  it("saves the query of the page under a name, then applies it from the menu", async () => {
    const sent = views();
    const screen = await renderApp(`${page}?status=failed&since=24h`);

    await screen.getByRole("button", { name: "Vues" }).click();
    await screen.getByRole("menuitem", { name: "Enregistrer la requête…" }).click();
    const dialog = screen.getByRole("dialog", { name: "Enregistrer la requête" });
    await expect.element(dialog.getByText("statut:échoué depuis:24h")).toBeVisible();
    await dialog.getByRole("textbox", { name: "Nom de la vue" }).fill("Échecs du jour");
    await dialog.getByRole("button", { name: "Enregistrer" }).click();

    await expect
      .poll(() => sent)
      .toEqual([{ name: "Échecs du jour", query: { status: "failed", since: "24h" } }]);
    // The page asks what the view asks: the menu says it.
    await expect
      .element(screen.getByRole("button", { name: "Vues : Échecs du jour" }))
      .toBeVisible();

    const fresh = await renderApp(page);
    await fresh.getByRole("button", { name: "Vues" }).click();
    await fresh.getByRole("menuitem", { name: "Échecs du jour" }).click();
    await expect
      .poll(() => fresh.router.state.location.search)
      .toEqual({ status: "failed", since: "24h" });
  });

  it("stands its menu as tall as the bar of the query, on its line", async () => {
    const screen = await renderApp(page);
    const views = screen.getByRole("button", { name: "Vues" });
    await expect.element(views).toBeVisible();
    // The box of the bar, around its chips and its field.
    const bar = screen
      .getByRole("combobox", { name: "Requête des runs" })
      .element()
      .closest("[data-slot=query-field]")!;

    const box = views.element().getBoundingClientRect();
    expect(box.height).toBeCloseTo(bar.getBoundingClientRect().height, 0);
    expect(box.top).toBeCloseTo(bar.getBoundingClientRect().top, 0);
  });

  it("renames and removes the views of the project in their list", async () => {
    const sent = views();
    const screen = await renderApp(`${page}?status=failed`);
    await screen.getByRole("button", { name: "Vues" }).click();
    await screen.getByRole("menuitem", { name: "Enregistrer la requête…" }).click();
    await screen.getByRole("textbox", { name: "Nom de la vue" }).fill("Échecs");
    await screen.getByRole("button", { name: "Enregistrer", exact: true }).click();
    await expect.poll(() => sent.length).toBe(1);

    await screen.getByRole("button", { name: /^Vues/ }).click();
    await screen.getByRole("menuitem", { name: "Gérer les vues…" }).click();
    const list = screen.getByRole("dialog", { name: "Les vues du projet" });
    await list.getByRole("textbox", { name: "Nom de la vue" }).fill("Tous les échecs");
    await list.getByRole("button", { name: "Renommer la vue Échecs" }).click();
    await expect.poll(() => sent.at(-1)).toEqual({ name: "Tous les échecs" });

    await list.getByRole("button", { name: "Supprimer la vue Tous les échecs" }).click();
    await expect
      .element(list.getByRole("button", { name: /^Supprimer la vue/ }))
      .not.toBeInTheDocument();
  });

  it("keeps the views in the menu when they cannot be read again, and says so", async () => {
    let down = false;
    worker.use(
      http.get("*/projects/:projectId/views", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json({
              views: [
                {
                  id: "0198f0b2-0000-7000-8000-000000000101",
                  name: "Échecs",
                  query: { status: "failed" },
                  createdAt: "2026-11-12T10:00:00.000Z",
                },
              ],
            }),
      ),
    );
    const screen = await renderApp(page);
    await screen.getByRole("button", { name: "Vues" }).click();
    const menu = screen.getByRole("menu");
    await expect.element(menu.getByRole("menuitem", { name: "Échecs" })).toBeVisible();

    // As a save elsewhere, or the window that takes the focus again, has them read again.
    down = true;
    await screen.queryClient.refetchQueries({ queryKey: getListSavedViewsQueryKey(PROJECT) });

    await expect
      .element(menu.getByRole("status"))
      .toHaveTextContent(
        "Les vues n'ont pas pu être relues : elles sont montrées telles qu'elles étaient. Le serveur de l'outil a renvoyé une erreur, ou n'a pas répondu.",
      );
    await expect.element(menu.getByRole("menuitem", { name: "Échecs" })).toBeVisible();
  });

  it("says beside its field what the new name of a view needs, and sends none that is empty", async () => {
    const sent = views();
    const screen = await renderApp(`${page}?status=failed`);
    await screen.getByRole("button", { name: "Vues" }).click();
    await screen.getByRole("menuitem", { name: "Enregistrer la requête…" }).click();
    await screen.getByRole("textbox", { name: "Nom de la vue" }).fill("Échecs");
    await screen.getByRole("button", { name: "Enregistrer", exact: true }).click();
    await expect.poll(() => sent.length).toBe(1);

    await screen.getByRole("button", { name: /^Vues/ }).click();
    await screen.getByRole("menuitem", { name: "Gérer les vues…" }).click();
    const list = screen.getByRole("dialog", { name: "Les vues du projet" });
    const field = list.getByRole("textbox", { name: "Nom de la vue" });
    await field.fill("   ");
    await list.getByRole("button", { name: "Renommer la vue Échecs" }).click();

    await expect
      .element(list.getByRole("alert").getByText("Donnez un nom à la vue", { exact: true }))
      .toBeVisible();
    await expect.element(field).toHaveAttribute("aria-invalid", "true");
    expect(sent).toHaveLength(1);
  });
});

describe("the query of the runs, before revision 3", () => {
  it("asks a project of revision 2 one status, and says what else it does not read", async () => {
    worker.use(getReadEnvironmentHealthMockHandler(health));
    const queries = asked();
    const screen = await renderApp(`${page}?status=failed,running&since=24h`);

    await expect
      .element(screen.getByText(/Ce projet sert la révision 2 de l'API d'administration/))
      .toBeVisible();
    await expect.poll(() => queries.at(-1)?.get("status")).toBe("failed");
    expect(queries.at(-1)!.get("from")).toBeNull();
    // One status at a time, as before.
    await expect.element(screen.getByRole("button", { name: /^Statut/ })).toBeVisible();
  });
});
