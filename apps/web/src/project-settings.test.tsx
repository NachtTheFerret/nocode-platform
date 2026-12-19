import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";
import { type Locator, page as browser, userEvent } from "vitest/browser";

import {
  getDeleteApplicationMockHandler,
  getDeleteProjectMockHandler,
  getListProjectsMockHandler,
  getReadApplicationsMockHandler,
  getRenameProjectMockHandler,
} from "#src/api/generated/api.msw";
import type {
  ApplicationsRead,
  BranchDeletion,
  Project,
  Repository,
} from "#src/api/generated/api.schemas";
import { getPreferences } from "#src/lib/preferences";
import {
  linkedRepository,
  LOCAL,
  localRepository,
  MAIN_API,
  PROJECT,
  project,
} from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const SITE = "0198f0b2-0000-7000-8000-0000000000c1";

/** Boutique, its API (deployed in Local and Production) and a site (deployed in Local). */
const boutique: Project = {
  ...project,
  applications: [
    ...project.applications,
    {
      id: SITE,
      slug: "site",
      name: "Site",
      type: "web",
      group: null,
      missingSince: null,
      upcoming: false,
    },
  ],
  environments: project.environments.map((environment) =>
    environment.id === LOCAL
      ? {
          ...environment,
          deployments: [
            ...environment.deployments,
            { applicationId: SITE, url: "http://localhost:5173", keySetAt: null },
          ],
        }
      : environment,
  ),
};

const worker = mockApi(getListProjectsMockHandler({ projects: [boutique] }));

const settings = "/projects/boutique/settings";
const repositoryTab = `${settings}?tab=repository`;

/** The row of the application of a folder apps/*, in the table of the applications. */
const rowOf = (screen: Awaited<ReturnType<typeof renderApp>>, folder: string) =>
  screen.getByRole("row").filter({ hasText: `apps/${folder}` });

/**
 * Drags the main API by its handle onto `target`, on a page that keeps still between the press and
 * the first move: the browser looks then for what to drag where the button was pressed, and drags
 * nothing if the handle is no longer there. So the folders apps/* are read first, as what the page
 * says of them moves the table down, and `target` is in sight, or Playwright scrolls to it once the
 * button is down.
 */
async function dragMainApi(screen: Awaited<ReturnType<typeof renderApp>>, target: Locator) {
  await expect.element(screen.getByText(/^Ce projet n'a pas encore de dépôt/)).toBeVisible();
  target.element().scrollIntoView({ block: "center", behavior: "instant" });
  await userEvent.dragAndDrop(
    screen.getByRole("button", { name: "Déplacer API principale" }),
    target,
  );
}

/** Boutique, its site filed in `group`. */
const withSiteIn = (group: string): Project => ({
  ...boutique,
  applications: boutique.applications.map((application) =>
    application.id === SITE ? { ...application, group } : application,
  ),
});

/**
 * A server that keeps the applications of `start` as they are renamed and filed: what it was sent,
 * in order. `refuse` answers in its place when it returns a response.
 */
function serveApplications(start: Project, refuse?: () => Response | undefined) {
  const sent: { name: string; group: string | null }[] = [];
  let projects = [start];
  worker.use(
    getListProjectsMockHandler(() => ({ projects })),
    http.patch("*/projects/:projectId/applications/:applicationId", async ({ request, params }) => {
      const body = (await request.json()) as { name: string; group: string | null };
      sent.push(body);
      const refused = refuse?.();
      if (refused !== undefined) {
        return refused;
      }
      const [current] = projects;
      const application = {
        ...current!.applications.find(({ id }) => id === params.applicationId)!,
        ...body,
      };
      projects = [
        {
          ...current!,
          applications: current!.applications.map((candidate) =>
            candidate.id === application.id ? application : candidate,
          ),
        },
      ];
      return HttpResponse.json(application);
    }),
  );
  return sent;
}

describe("the settings of a project", () => {
  it("shows its parts in tabs, the general one first, each at its own address", async () => {
    const screen = await renderApp(settings);
    const tabs = screen.getByRole("tablist", { name: "Parties des réglages du projet" });
    await expect.element(tabs).toBeVisible();
    expect(
      tabs
        .getByRole("tab")
        .elements()
        .map((tab) => tab.textContent),
    ).toEqual(["Général", "Éditeur", "Dépôt"]);
    await expect
      .element(tabs.getByRole("tab", { name: "Général" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByRole("form", { name: "Projet" })).toBeVisible();
    await expect.element(screen.getByRole("region", { name: "Zone de danger" })).toBeVisible();
    // One tab at a time: the repository waits for its own.
    expect(screen.getByRole("region", { name: "Dépôt" }).elements()).toEqual([]);

    await tabs.getByRole("tab", { name: "Dépôt" }).click();

    await expect.element(screen.getByRole("region", { name: "Dépôt" })).toBeVisible();
    expect(screen.router.state.location.search).toEqual({ tab: "repository" });
    await tabs.getByRole("tab", { name: "Général" }).click();
    await expect.element(screen.getByRole("form", { name: "Projet" })).toBeVisible();
    expect(screen.router.state.location.search).toEqual({});

    // Its address opens a tab.
    await screen.router.navigate({
      to: "/projects/$project/settings",
      params: { project: "boutique" },
      search: { tab: "editor" },
    });
    await expect
      .element(tabs.getByRole("tab", { name: "Éditeur" }))
      .toHaveAttribute("aria-selected", "true");
  });

  it("chooses the view a workflow opens in on cards that draw each view", async () => {
    const screen = await renderApp(`${settings}?tab=editor`);
    const views = screen.getByRole("radiogroup", { name: "Vue par défaut d'un workflow" });
    await expect.element(views).toBeVisible();
    expect(
      views
        .getByRole("radio")
        .elements()
        .map((view) => view.textContent),
    ).toEqual(["Organigramme", "Pile", "Code"]);
    // The Pile, the view of the editor until one is chosen.
    await expect.element(views.getByRole("radio", { name: "Pile" })).toBeChecked();

    await views.getByRole("radio", { name: "Code" }).click();

    await expect.element(views.getByRole("radio", { name: "Code" })).toBeChecked();
    await expect.element(views.getByRole("radio", { name: "Pile" })).not.toBeChecked();
    expect(getPreferences().editorView).toBe("code");
    await expect
      .element(views)
      .toHaveAccessibleDescription(
        "Gardée dans ce navigateur, pour tous les projets : la vue choisie dans l'éditeur la remplace.",
      );
  });

  it("renames the project, its identifier fixed", async () => {
    const sent: unknown[] = [];
    worker.use(
      getRenameProjectMockHandler(async ({ request }) => {
        sent.push(await request.json());
        return { ...boutique, name: "Boutique en ligne" };
      }),
    );
    const screen = await renderApp(settings);
    await expect
      .element(screen.getByRole("heading", { name: "Réglages du projet", level: 1 }))
      .toBeVisible();
    await expect
      .element(screen.getByText("L'identifiant ne change plus : il est dans les adresses."))
      .toBeVisible();

    const name = screen.getByRole("textbox", { name: "Nom" }).first();
    await name.fill("Boutique en ligne");
    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByText("Enregistré.")).toBeVisible();
    // The whole of « Projet », the card's fields as they were.
    expect(sent).toEqual([
      {
        name: "Boutique en ligne",
        icon: null,
        color: null,
        description: "",
        tags: [],
        group: null,
      },
    ]);
  });

  it("says what the card of the project shows: a description, tags, a group among the others'", async () => {
    const sent: unknown[] = [];
    const atelier: Project = {
      ...boutique,
      id: "0198f0b2-0000-7000-8000-0000000000a2",
      slug: "atelier",
      name: "Atelier",
      group: "Interne",
    };
    worker.use(
      getListProjectsMockHandler({ projects: [boutique, atelier] }),
      getRenameProjectMockHandler(async ({ request }) => {
        const body = (await request.json()) as Partial<Project>;
        sent.push(body);
        return { ...boutique, ...body };
      }),
    );
    const screen = await renderApp(settings);
    const general = screen.getByRole("form", { name: "Projet" });
    await expect.element(general).toBeVisible();

    await general
      .getByRole("textbox", { name: "Description" })
      .fill("  La boutique en ligne de la marque.  ");
    await general.getByRole("textbox", { name: "Tags" }).fill(" client , e-commerce,, ");
    const group = general.getByRole("combobox", { name: "Groupe" });
    // The groups of the other projects, to pick one.
    expect(
      [...(group.element() as HTMLInputElement).list!.options].map((option) => option.value),
    ).toEqual(["Interne"]);
    await group.fill("Clients");
    await general.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(general.getByText("Enregistré.")).toBeVisible();
    expect(sent).toEqual([
      {
        name: "Boutique",
        icon: null,
        color: null,
        description: "La boutique en ligne de la marque.",
        tags: ["client", "e-commerce"],
        group: "Clients",
      },
    ]);
    // As they were saved.
    await expect
      .element(general.getByRole("textbox", { name: "Tags" }))
      .toHaveValue("client, e-commerce");
    await expect
      .element(general.getByRole("textbox", { name: "Description" }))
      .toHaveValue("La boutique en ligne de la marque.");
  });

  it("takes a project out of its group with an empty field", async () => {
    const sent: unknown[] = [];
    worker.use(
      getListProjectsMockHandler({ projects: [{ ...boutique, group: "Clients" }] }),
      getRenameProjectMockHandler(async ({ request }) => {
        sent.push(await request.json());
        return { ...boutique, group: null };
      }),
    );
    const screen = await renderApp(settings);
    const general = screen.getByRole("form", { name: "Projet" });
    const group = general.getByRole("combobox", { name: "Groupe" });
    await expect.element(group).toHaveValue("Clients");

    await group.fill("");
    await general.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(general.getByText("Enregistré.")).toBeVisible();
    expect(sent).toMatchObject([{ group: null }]);
  });

  it.each([
    ["two tags alike, whatever their case", "client, Client", "Deux tags identiques"],
    ["a ninth tag", "a, b, c, d, e, f, g, h, i", "8 tags au plus"],
    ["a tag too long", "x".repeat(25), "24 caractères au plus par tag"],
  ])("refuses %s before asking", async (_name, tags, message) => {
    let patches = 0;
    worker.use(
      getRenameProjectMockHandler(() => {
        patches += 1;
        return boutique;
      }),
    );
    const screen = await renderApp(settings);
    const general = screen.getByRole("form", { name: "Projet" });
    const field = general.getByRole("textbox", { name: "Tags" });

    await field.fill(tags);
    await general.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(general.getByText(message)).toBeVisible();
    await expect.element(field).toHaveAttribute("aria-invalid", "true");
    expect(patches).toBe(0);
  });

  it("refuses an empty name before asking", async () => {
    let patches = 0;
    worker.use(
      getRenameProjectMockHandler(() => {
        patches += 1;
        return boutique;
      }),
    );
    const screen = await renderApp(settings);
    const name = screen.getByRole("textbox", { name: "Nom" }).first();

    await name.fill(" ");
    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByText("Donnez un nom au projet")).toBeVisible();
    await expect.element(name).toHaveFocus();
    expect(patches).toBe(0);
  });

  it("lists the applications in a table by group, those on their own first, each with its folder and type", async () => {
    worker.use(getListProjectsMockHandler({ projects: [withSiteIn("Vitrine")] }));
    const screen = await renderApp(settings);
    const table = screen.getByRole("table");

    // Without a repository, any application is deleted from here: a column for its button.
    await expect.element(table.getByRole("columnheader", { name: "Actions" })).toBeInTheDocument();
    expect(
      table
        .getByRole("columnheader")
        .elements()
        .map((cell) => cell.textContent),
    ).toEqual(["Nom", "Dossier", "Type", "Actions"]);
    expect(
      [...table.element().querySelectorAll("tbody")].map((group) =>
        group.getAttribute("aria-label"),
      ),
    ).toEqual(["Sans groupe", "Groupe Vitrine"]);
    const own = table.getByRole("rowgroup", { name: "Sans groupe" });
    const vitrine = table.getByRole("rowgroup", { name: "Groupe Vitrine" });
    await expect
      .element(own.getByRole("textbox", { name: "Nom de l'application du dossier apps/api" }))
      .toHaveValue("API principale");
    await expect.element(own.getByRole("cell", { name: "apps/api", exact: true })).toBeVisible();
    await expect.element(own.getByRole("cell", { name: "API", exact: true })).toBeVisible();
    await expect
      .element(vitrine.getByRole("textbox", { name: "Nom de l'application du dossier apps/site" }))
      .toHaveValue("Site");
    await expect.element(vitrine.getByRole("cell", { name: "Web", exact: true })).toBeVisible();
    // Nothing to save by hand: a name as its field is left, a group as an application lands in it.
    expect(
      screen.getByRole("button", { name: /^Enregistrer (API principale|Site)/ }).elements(),
    ).toEqual([]);
  });

  it("draws the names of its applications and groups inline, as the cells of its table", async () => {
    worker.use(getListProjectsMockHandler({ projects: [withSiteIn("Vitrine")] }));
    const screen = await renderApp(settings);
    const table = screen.getByRole("table");
    const name = table.getByRole("textbox", { name: "Nom de l'application du dossier apps/api" });
    await expect.element(name).toHaveValue("API principale");
    // No box around each one, its underline: the border comes under the mouse, or with the focus.
    const group = table.getByRole("textbox", { name: "Nom du groupe" });
    for (const field of [name, group]) {
      expect(getComputedStyle(field.element()).borderTopColor).toBe("rgba(0, 0, 0, 0)");
      expect(getComputedStyle(field.element()).borderBottomColor).not.toBe("rgba(0, 0, 0, 0)");
    }
  });

  it("renames an application as its field is left, and says a name another one has", async () => {
    let taken = true;
    const sent = serveApplications(boutique, () =>
      taken
        ? HttpResponse.json(
            { statusCode: 409, message: "The project has an application named Site" },
            { status: 409 },
          )
        : undefined,
    );
    const screen = await renderApp(settings);
    const name = screen.getByRole("textbox", { name: "Nom de l'application du dossier apps/api" });

    // Empty: said under the field, nothing sent.
    await name.fill(" ");
    await userEvent.keyboard("{Enter}");
    await expect.element(name).toHaveAccessibleDescription("Donnez un nom à l'application");
    expect(sent).toEqual([]);

    await name.fill("Site");
    await userEvent.tab();
    await expect
      .element(name)
      .toHaveAccessibleDescription("Ce projet a déjà une application de ce nom.");
    await expect.element(name).toHaveAttribute("aria-invalid", "true");

    taken = false;
    await name.fill("API des commandes");
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText("Enregistré.")).toBeVisible();
    await expect.element(name).toHaveValue("API des commandes");
    await expect.element(name).not.toHaveAttribute("aria-invalid", "true");
    expect(sent).toEqual([
      { name: "Site", group: null },
      { name: "API des commandes", group: null },
    ]);

    // Escape gives back the saved name, and leaving the field then sends nothing.
    await name.fill("Autre chose");
    await userEvent.keyboard("{Escape}");
    await expect.element(name).toHaveValue("API des commandes");
    await userEvent.tab();
    expect(sent).toHaveLength(2);
  });

  it("moves an application to another group by dragging it there, saved at once", async () => {
    const sent = serveApplications(withSiteIn("Vitrine"));
    const screen = await renderApp(settings);
    const vitrine = screen.getByRole("rowgroup", { name: "Groupe Vitrine" });
    await expect.element(vitrine).toBeVisible();

    await dragMainApi(screen, vitrine);

    await expect
      .element(vitrine.getByRole("textbox", { name: "Nom de l'application du dossier apps/api" }))
      .toBeVisible();
    await expect.element(screen.getByText("Enregistré.")).toBeVisible();
    expect(sent).toEqual([{ name: "API principale", group: "Vitrine" }]);
  });

  it("files an application dropped as the page moves another cell of the group under the pointer", async () => {
    const sent = serveApplications(withSiteIn("Vitrine"));
    const screen = await renderApp(settings);
    const vitrine = screen.getByRole("rowgroup", { name: "Groupe Vitrine" });
    await expect.element(vitrine).toBeVisible();

    // As the pointer enters the row of Site, the page moves down by the height of that row: the
    // drop comes on the name of the group, which the pointer enters without a move.
    const entered: string[] = [];
    const row = rowOf(screen, "site").element();
    vitrine.element().addEventListener("dragenter", ({ target }) => {
      const cell = (target as Element).closest("tr");
      if (entered.length === 0) {
        window.scrollBy({ top: -row.getBoundingClientRect().height, behavior: "instant" });
      }
      entered.push(cell === row ? "row of Site" : "name of the group");
    });
    await dragMainApi(screen, rowOf(screen, "site").getByText("apps/site"));

    await expect
      .element(vitrine.getByRole("textbox", { name: "Nom de l'application du dossier apps/api" }))
      .toBeVisible();
    expect(entered).toEqual(["row of Site", "name of the group"]);
    expect(sent).toEqual([{ name: "API principale", group: "Vitrine" }]);
  });

  it("moves an application from the list of its handle, as a keyboard does, and keeps the group it left", async () => {
    const sent = serveApplications(withSiteIn("Vitrine"));
    const screen = await renderApp(settings);
    const handle = screen.getByRole("button", { name: "Déplacer Site" });
    await expect.element(handle).toBeVisible();

    handle.element().focus();
    await userEvent.keyboard("{Enter}");
    const list = screen.getByRole("dialog", { name: "Déplacer Site vers" });
    // Where it is already: nothing to choose.
    await expect.element(list.getByRole("button", { name: "Vitrine" })).toBeDisabled();
    await list.getByRole("button", { name: "Sans groupe" }).click();

    await expect
      .element(
        screen
          .getByRole("rowgroup", { name: "Sans groupe" })
          .getByRole("textbox", { name: "Nom de l'application du dossier apps/site" }),
      )
      .toBeVisible();
    expect(sent).toEqual([{ name: "Site", group: null }]);
    // Empty now, the group stays on the page, to take an application back.
    await expect
      .element(
        screen.getByRole("rowgroup", { name: "Groupe Vitrine" }).getByText(/^Aucune application/),
      )
      .toBeVisible();
  });

  it("makes a group, named in place, and files an application in it", async () => {
    const sent = serveApplications(boutique);
    const screen = await renderApp(settings);

    await screen.getByRole("button", { name: "Nouveau groupe" }).click();
    const made = screen.getByRole("rowgroup", { name: "Groupe Nouveau groupe" });
    await expect.element(made.getByRole("textbox", { name: "Nom du groupe" })).toHaveFocus();
    // Its name selected: what is typed replaces it.
    await userEvent.keyboard("Logistique{Enter}");

    const logistique = screen.getByRole("rowgroup", { name: "Groupe Logistique" });
    await expect.element(logistique.getByRole("textbox", { name: "Nom du groupe" })).toHaveFocus();
    await expect.element(logistique.getByText(/^Aucune application/)).toBeVisible();
    // A group no application is in is only a name on the page: nothing to send yet.
    expect(sent).toEqual([]);

    await dragMainApi(screen, logistique);

    await expect
      .element(
        logistique.getByRole("textbox", { name: "Nom de l'application du dossier apps/api" }),
      )
      .toBeVisible();
    expect(sent).toEqual([{ name: "API principale", group: "Logistique" }]);
  });

  it("renames a group on each of its applications, and refuses an empty name", async () => {
    const sent = serveApplications({
      ...boutique,
      applications: boutique.applications.map((application) => ({
        ...application,
        group: "Vitrine",
      })),
    });
    const screen = await renderApp(settings);
    const name = screen
      .getByRole("rowgroup", { name: "Groupe Vitrine" })
      .getByRole("textbox", { name: "Nom du groupe" });

    await name.fill(" ");
    await userEvent.keyboard("{Enter}");
    await expect.element(name).toHaveAccessibleDescription("Donnez un nom au groupe");
    expect(sent).toEqual([]);

    await name.fill("Boutique en ligne");
    await userEvent.keyboard("{Enter}");

    const renamed = screen.getByRole("rowgroup", { name: "Groupe Boutique en ligne" });
    await expect
      .element(renamed.getByRole("textbox", { name: "Nom de l'application du dossier apps/site" }))
      .toBeVisible();
    expect(sent).toEqual([
      { name: "API principale", group: "Boutique en ligne" },
      { name: "Site", group: "Boutique en ligne" },
    ]);
    expect(screen.getByRole("rowgroup", { name: "Groupe Vitrine" }).elements()).toEqual([]);
  });

  it("says why a move was refused, the application left in its group", async () => {
    serveApplications(withSiteIn("Vitrine"), () =>
      HttpResponse.json({ statusCode: 500, message: "Internal server error" }, { status: 500 }),
    );
    const screen = await renderApp(settings);
    const vitrine = screen.getByRole("rowgroup", { name: "Groupe Vitrine" });
    await expect.element(vitrine).toBeVisible();

    await dragMainApi(screen, vitrine);

    await expect
      .element(
        screen
          .getByRole("alert")
          .filter({ hasText: /^API principale n'a pas changé de groupe : / }),
      )
      .toBeVisible();
    await expect
      .element(
        screen
          .getByRole("rowgroup", { name: "Sans groupe" })
          .getByRole("textbox", { name: "Nom de l'application du dossier apps/api" }),
      )
      .toBeVisible();
  });

  it("opens the repository at the anchor #depot of its old links, which no application takes", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...boutique,
            applications: [
              ...boutique.applications,
              {
                id: "0198f0b2-0000-7000-8000-0000000000c3",
                slug: "depot",
                name: "Dépôt",
                type: "api",
                group: null,
                missingSince: null,
                upcoming: false,
              },
            ],
          },
        ],
      }),
    );
    const screen = await renderApp(settings);
    await expect
      .element(screen.getByRole("textbox", { name: "Nom de l'application du dossier apps/depot" }))
      .toHaveValue("Dépôt");
    expect(document.querySelectorAll("#depot")).toHaveLength(0);

    await screen.router.navigate({
      to: "/projects/$project/settings",
      params: { project: "boutique" },
      hash: "depot",
    });
    const repository = screen.getByRole("region", { name: "Dépôt" });
    await expect.element(repository).toBeVisible();
    await expect
      .element(screen.getByRole("tab", { name: "Dépôt" }))
      .toHaveAttribute("aria-selected", "true");
    expect(document.querySelectorAll("#depot")).toHaveLength(1);
    expect(document.getElementById("depot")).toBe(repository.element());

    // Another tab leaves the anchor behind.
    await screen.getByRole("tab", { name: "Général" }).click();
    await expect.element(screen.getByRole("form", { name: "Projet" })).toBeVisible();
    expect(screen.router.state.location.hash).toBe("");
  });

  // Nothing said that its folder had to go first, nor how (test of 2026-12-15, L15).
  it("removes an application by its folder, as drafts of the branch of Dev, then says they wait (L15)", async () => {
    const HEAD = "4e1f0c2a9b8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f";
    const site = ["apps/site/package.json", "apps/site/src/main.tsx"];
    let deleted: string[] = [];
    const sent: unknown[] = [];
    const draftOf = (path: string) => ({
      path,
      kind: "deleted",
      base: HEAD,
      baseSha: "a".repeat(40),
      updatedAt: "2026-12-16T09:00:00.000Z",
      stale: false,
      conflicted: false,
      savedBy: null,
    });
    worker.use(
      getReadApplicationsMockHandler({
        branch: "main",
        devBranch: "dev",
        problem: null,
        changed: false,
        applications: boutique.applications,
        kinds: {},
        unrecognised: [],
      }),
      http.get("*/projects/:projectId/repository/drafts", ({ request }) =>
        HttpResponse.json({
          branch: new URL(request.url).searchParams.get("branch"),
          head: HEAD,
          drafts: deleted.map(draftOf),
        }),
      ),
      http.get("*/projects/:projectId/repository/files", ({ request }) =>
        HttpResponse.json({
          branch: new URL(request.url).searchParams.get("branch"),
          paths: ["README.md", ...site],
          truncated: false,
        }),
      ),
      http.get("*/projects/:projectId/repository/drafts/file", () =>
        HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 }),
      ),
      http.get("*/projects/:projectId/repository/file", ({ request }) =>
        HttpResponse.json({
          branch: "dev",
          path: new URL(request.url).searchParams.get("path"),
          sha: "a".repeat(40),
          commit: HEAD,
          size: 12,
          encoding: "utf-8",
          content: "export {};\n",
        }),
      ),
      http.get("*/projects/:projectId/repository/index", () =>
        HttpResponse.json({
          branch: "dev",
          head: HEAD,
          truncated: false,
          elements: [],
          problems: [],
        }),
      ),
      http.post("*/projects/:projectId/repository/search", () =>
        HttpResponse.json({ files: [], truncated: false, partial: false, timedOut: false }),
      ),
      http.post("*/projects/:projectId/repository/drafts/delete", async ({ request }) => {
        const body = (await request.json()) as { path: string; deletes: string[] };
        sent.push(body);
        deleted = [body.path, ...body.deletes];
        return HttpResponse.json({
          file: null,
          rewritten: [],
          deleted: body.deletes.map((path) => ({ path, draft: null })),
        });
      }),
    );
    const screen = await renderApp(settings);
    const row = rowOf(screen, "site");
    await row.getByRole("button", { name: "Retirer l'application Site du code…" }).click();
    const dialog = screen.getByRole("alertdialog", { name: "Supprimer le dossier site ?" });
    await expect
      .element(dialog.getByText(/^Ses 2 fichiers seront supprimés de dev au prochain commit/))
      .toBeVisible();
    await expect
      .element(dialog.getByText(/^L'application Site part avec lui/))
      .toMatchTextContent(/Ses adresses et ses clés restent dans les réglages/);
    expect(sent).toEqual([]);
    await dialog.getByRole("button", { name: "Supprimer" }).click();

    await expect
      .element(row.getByText(/^La suppression de son dossier attend dans les changements de dev/))
      .toBeVisible();
    await expect
      .element(row.getByRole("link", { name: "Ouvrir l'éditeur pour la commiter" }))
      .toHaveAttribute("href", "/projects/boutique/editor?branch=dev");
    expect(row.getByRole("button", { name: /^Retirer/ }).query()).toBeNull();
    expect(sent).toEqual([{ branch: "dev", path: site[0], deletes: [site[1]], rewrites: [] }]);
    // The other one stays as it was.
    await expect
      .element(
        rowOf(screen, "api").getByRole("button", {
          name: "Retirer l'application API principale du code…",
        }),
      )
      .toBeEnabled();
  });

  it("reads the applications in the folders apps/*, and says those that are not, and why", async () => {
    const gone = "2026-12-07T10:00:00.000Z";
    const shipping = {
      id: "0198f0b2-0000-7000-8000-0000000000c4",
      slug: "shipping",
      name: "Expéditions",
      type: "api" as const,
      group: null,
      missingSince: gone,
      upcoming: false,
    };
    const applications = [
      boutique.applications[0]!,
      { ...boutique.applications[1]!, missingSince: gone },
      shipping,
    ];
    const read: ApplicationsRead = {
      branch: "main",
      devBranch: null,
      problem: null,
      changed: false,
      applications,
      kinds: {},
      unrecognised: [
        { folder: "docs", reason: "no_package" },
        { folder: "shipping", reason: "not_json" },
      ],
    };
    worker.use(
      getListProjectsMockHandler({ projects: [{ ...boutique, applications }] }),
      getReadApplicationsMockHandler(read),
    );
    const screen = await renderApp(settings);
    const api = rowOf(screen, "api");
    const site = rowOf(screen, "site");
    const unread = rowOf(screen, "shipping");

    await expect
      .element(screen.getByText(/^Lues dans les dossiers apps\/\* de la branche main du dépôt\./))
      .toBeVisible();
    await expect
      .element(
        site.getByText(
          "Pas de dossier dans le dépôt : apps/site n'est plus sur la branche main. Ses adresses restent jusqu'à ce que vous la supprimiez.",
        ),
      )
      .toBeVisible();
    await expect
      .element(unread.getByText("Pas reconnue : Son package.json n'est pas un objet JSON."))
      .toBeVisible();
    // Its folder is there: deleted, it would come back at the next read.
    expect(api.getByRole("button", { name: /^Supprimer/ }).elements()).toEqual([]);
    await expect
      .element(site.getByRole("button", { name: "Supprimer l'application Site…" }))
      .toBeVisible();
    await expect
      .element(unread.getByRole("button", { name: "Supprimer l'application Expéditions…" }))
      .toBeVisible();
    // Nothing to rename while its folder is gone: it is deleted, or its folder comes back.
    await expect.element(site.getByRole("rowheader", { name: /Site/ })).toBeVisible();
    expect(site.getByRole("textbox").elements()).toEqual([]);
    await expect
      .element(api.getByRole("textbox", { name: "Nom de l'application du dossier apps/api" }))
      .toBeVisible();
    const others = screen.getByRole("list", { name: "Pas reconnues" });
    expect(others.getByRole("listitem").elements()).toHaveLength(1);
    await expect.element(others.getByText("apps/docs")).toBeVisible();
    await expect
      .element(others.getByText("Pas de package.json : ce dossier n'est pas une application."))
      .toBeVisible();
  });

  it("says both branches when that of Dev is read too (N3)", async () => {
    const gone = { ...boutique.applications[1]!, missingSince: "2026-12-07T10:00:00.000Z" };
    const applications = [boutique.applications[0]!, gone];
    worker.use(
      getListProjectsMockHandler({ projects: [{ ...boutique, applications }] }),
      getReadApplicationsMockHandler({
        branch: "main",
        devBranch: "dev",
        problem: null,
        changed: false,
        applications,
        kinds: {},
        unrecognised: [],
      }),
    );
    const screen = await renderApp(settings);

    await expect
      .element(
        screen.getByText(/^Lues dans les dossiers apps\/\* des branches main et dev du dépôt\./),
      )
      .toBeVisible();
    await expect
      .element(
        rowOf(screen, "site").getByText(
          "Pas de dossier dans le dépôt : apps/site n'est plus sur main ni sur dev. Ses adresses restent jusqu'à ce que vous la supprimiez.",
        ),
      )
      .toBeVisible();
  });

  it("reads the list of the projects again once a read of apps/* changed the applications", async () => {
    const shipping = {
      id: "0198f0b2-0000-7000-8000-0000000000c4",
      slug: "shipping",
      name: "shipping",
      type: "api" as const,
      group: null,
      missingSince: null,
      upcoming: false,
    };
    let projects = [boutique];
    worker.use(
      getListProjectsMockHandler(() => ({ projects })),
      getReadApplicationsMockHandler(() => {
        projects = [{ ...boutique, applications: [...boutique.applications, shipping] }];
        return {
          branch: "main",
          devBranch: null,
          problem: null,
          changed: true,
          applications: projects[0]!.applications,
          kinds: {},
          unrecognised: [],
        };
      }),
    );
    const screen = await renderApp(settings);

    await expect
      .element(
        screen.getByRole("textbox", { name: "Nom de l'application du dossier apps/shipping" }),
      )
      .toHaveValue("shipping");
    await expect.element(screen.getByText("3 applications sur 12 au plus")).toBeVisible();
  });

  it("says the applications are as last read while the repository cannot be read again", async () => {
    worker.use(
      getReadApplicationsMockHandler({
        branch: null,
        devBranch: null,
        problem: "executor_unavailable",
        changed: false,
        applications: boutique.applications,
        kinds: {},
        unrecognised: [],
      }),
    );
    const screen = await renderApp(settings);

    await expect
      .element(
        screen.getByText(
          "Le dépôt n'a pas pu être relu : voici les applications telles que lues la dernière fois.",
        ),
      )
      .toBeVisible();
    await expect.element(rowOf(screen, "api")).toBeVisible();
    expect(
      rowOf(screen, "api")
        .getByRole("button", { name: /^Supprimer/ })
        .elements(),
    ).toEqual([]);
  });

  it("deletes an application in two steps, its addresses and keys forgotten, the focus on the list", async () => {
    let deleted = 0;
    let projects = [boutique];
    worker.use(
      getListProjectsMockHandler(() => ({ projects })),
      getDeleteApplicationMockHandler(() => {
        deleted += 1;
        projects = [
          {
            ...boutique,
            applications: boutique.applications.filter(({ id }) => id !== MAIN_API),
            environments: boutique.environments.map((environment) => ({
              ...environment,
              deployments: environment.deployments.filter(
                ({ applicationId }) => applicationId !== MAIN_API,
              ),
            })),
          },
        ];
      }),
    );
    const screen = await renderApp(settings);

    await screen.getByRole("button", { name: "Supprimer l'application API principale…" }).click();
    const dialog = screen.getByRole("alertdialog", {
      name: "Supprimer l'application API principale ?",
    });
    await expect
      .element(dialog.getByText("ses adresses dans 2 environnements (Local, Production)"))
      .toBeVisible();
    await expect
      .element(dialog.getByText("ses 2 clés d'administration enregistrées"))
      .toBeVisible();
    await dialog.getByRole("button", { name: "Je veux supprimer API principale" }).click();
    await dialog.getByRole("textbox", { name: "Nom de l'application" }).fill("API principale");
    await dialog.getByRole("button", { name: "Supprimer API principale" }).click();

    await expect.element(screen.getByRole("heading", { name: "Applications" })).toHaveFocus();
    expect(rowOf(screen, "api").elements()).toEqual([]);
    expect(deleted).toBe(1);
  });

  it("deletes the project in two steps, and goes back to the projects", async () => {
    let deleted = 0;
    let projects = [boutique];
    worker.use(
      getListProjectsMockHandler(() => ({ projects })),
      getDeleteProjectMockHandler(() => {
        deleted += 1;
        projects = [];
      }),
    );
    const screen = await renderApp(settings);

    await screen.getByRole("button", { name: "Supprimer le projet…" }).click();
    const dialog = screen.getByRole("alertdialog", { name: "Supprimer le projet Boutique ?" });
    await expect
      .element(dialog.getByText("ses 2 environnements (Local, Production)"))
      .toBeVisible();
    await expect
      .element(dialog.getByText("ses 2 applications déclarées (API principale, Site)"))
      .toBeVisible();
    await dialog.getByRole("button", { name: "Je veux supprimer Boutique" }).click();
    await dialog.getByRole("textbox", { name: "Nom du projet" }).fill("boutique");
    await expect.element(dialog.getByRole("button", { name: "Supprimer Boutique" })).toBeDisabled();
    await dialog.getByRole("textbox", { name: "Nom du projet" }).fill("Boutique");
    await dialog.getByRole("button", { name: "Supprimer Boutique" }).click();

    await expect.poll(() => screen.router.state.location.pathname).not.toBe(settings);
    expect(deleted).toBe(1);
  });

  describe("what its deletion erases (L16)", () => {
    const withDev: Project = {
      ...boutique,
      environments: boutique.environments.map((environment) =>
        environment.id === LOCAL
          ? { ...environment, name: "Dev", slug: "dev", deployedByTool: true }
          : environment,
      ),
    };
    async function openDeletion(repository: Repository, of = withDev) {
      worker.use(
        getListProjectsMockHandler({ projects: [of] }),
        http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
      );
      const screen = await renderApp(settings);
      await screen.getByRole("button", { name: "Supprimer le projet…" }).click();
      return screen.getByRole("alertdialog", { name: "Supprimer le projet Boutique ?" });
    }

    it("says its repository lives only there, and that the base of Dev goes with its data", async () => {
      const dialog = await openDeletion(localRepository);

      await expect
        .element(
          dialog.getByText(
            "son dépôt, avec toutes ses branches et leurs commits : il n'existe que dans l'outil",
          ),
        )
        .toBeVisible();
      await expect
        .element(
          dialog.getByText(
            "l'environnement Dev : ses applications s'arrêtent, leur base et ses données sont effacées",
          ),
        )
        .toBeVisible();
      await expect.element(dialog.getByText("les changements pas encore commités")).toBeVisible();
      await expect.element(dialog.getByText(/téléchargez-le d'abord/)).toBeVisible();
      // What it said before of every application, that of Dev included.
      await expect.element(dialog.getByText(/^Rien n'est supprimé/)).not.toBeInTheDocument();
    });

    it("says the remote repository stays", async () => {
      const dialog = await openDeletion(linkedRepository);

      await expect
        .element(
          dialog.getByText(
            "la copie de son dépôt dans l'outil ; le dépôt distant (https://github.com/equipe/boutique.git) reste",
          ),
        )
        .toBeVisible();
      await expect.element(dialog.getByText(/téléchargez-le d'abord/)).not.toBeInTheDocument();
    });

    it("erases nothing of a project with no repository, whose applications run elsewhere", async () => {
      const dialog = await openDeletion({ ...localRepository, createdAt: null, workspace: null });

      await expect.element(dialog.getByText(/^Rien n'est supprimé/)).toBeVisible();
      await expect.element(dialog.getByText("Supprimé pour de bon :")).not.toBeInTheDocument();
    });

    it("holds its title and its buttons in the screen of a phone on its side: its text scrolls", async () => {
      await browser.viewport(844, 390);
      onTestFinished(() => browser.viewport(1280, 800));
      const dialog = await openDeletion(localRepository);

      await expect.element(dialog.getByText(/téléchargez-le d'abord/)).toBeInTheDocument();
      const title = dialog.getByRole("heading", { name: "Supprimer le projet Boutique ?" });
      await expect.element(title).toBeInViewport({ ratio: 1 });
      await expect
        .element(dialog.getByRole("button", { name: "Je veux supprimer Boutique" }))
        .toBeInViewport({ ratio: 1 });
      // The whole of it, not the part a focus scrolled to.
      const { top, bottom } = dialog.element().getBoundingClientRect();
      expect(top).toBeGreaterThanOrEqual(0);
      expect(bottom).toBeLessThanOrEqual(390);
    });
  });

  it("gives the focus back to its button when its deletion is cancelled, at either step", async () => {
    const screen = await renderApp(settings);
    const open = screen.getByRole("button", { name: "Supprimer le projet…" });

    await open.click();
    await userEvent.keyboard("{Escape}");
    await expect.element(open).toHaveFocus();

    await open.click();
    await screen.getByRole("button", { name: "Je veux supprimer Boutique" }).click();
    await screen.getByRole("button", { name: "Annuler" }).last().click();
    await expect.element(open).toHaveFocus();
    expect(screen.getByRole("alertdialog").elements()).toEqual([]);
  });

  it("says why it could not delete the project, and stays", async () => {
    worker.use(
      http.delete("*/projects/:projectId", () =>
        HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 }),
      ),
    );
    const screen = await renderApp(settings);

    await screen.getByRole("button", { name: "Supprimer le projet…" }).click();
    await screen.getByRole("button", { name: "Je veux supprimer Boutique" }).click();
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Boutique");
    await screen.getByRole("button", { name: "Supprimer Boutique" }).click();

    await expect
      .element(screen.getByRole("alertdialog").getByRole("alert"))
      .toHaveTextContent("La suppression a échoué : down");
    expect(screen.router.state.location.pathname).toBe(settings);
  });
  describe("« Nouvelle application »", () => {
    const HEAD = localRepository.workspace!.branches[0]!.head;
    /**
     * A repository whose branch `main` (and `feature`) has apps/api and apps/docs, the API
     * listening on 3000 and the docs on 3001: what the dialog reads of it. `created` answers the
     * creation, and keeps what was sent.
     */
    function serveRepository(created?: (body: Record<string, unknown>) => Response) {
      const sent: Record<string, unknown>[] = [];
      const examples: Record<string, string> = {
        "apps/api/.env.example": "PORT=3000\n",
        "apps/docs/.env.example": "# Les docs\nPORT=3001\n",
      };
      worker.use(
        // A repository is there: the button is shown.
        getReadApplicationsMockHandler({
          branch: "main",
          devBranch: null,
          problem: null,
          changed: false,
          applications: boutique.applications,
          kinds: {},
          unrecognised: [],
        }),
        http.get("*/projects/:projectId/repository", () =>
          HttpResponse.json({
            ...localRepository,
            workspace: {
              defaultBranch: "main",
              branches: [
                { name: "main", head: HEAD },
                { name: "feature", head: HEAD },
              ],
            },
          }),
        ),
        http.get("*/projects/:projectId/repository/tree", ({ request }) => {
          const url = new URL(request.url);
          return HttpResponse.json({
            branch: url.searchParams.get("branch"),
            path: "apps",
            entries: ["api", "docs"].map((name) => ({
              name,
              path: `apps/${name}`,
              type: "folder",
            })),
          });
        }),
        http.get("*/projects/:projectId/repository/file", ({ request }) => {
          const path = new URL(request.url).searchParams.get("path")!;
          const content = examples[path];
          return content === undefined
            ? HttpResponse.json(
                { statusCode: 404, problem: "not_found", message: "No file" },
                { status: 404 },
              )
            : HttpResponse.json({
                branch: "main",
                path,
                sha: HEAD,
                commit: HEAD,
                size: content.length,
                encoding: "utf-8",
                content,
              });
        }),
        http.post("*/projects/:projectId/applications", async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          sent.push(body);
          return (
            created?.(body) ??
            HttpResponse.json(
              {
                application: {
                  id: "0198f0b2-0000-7000-8000-0000000000d1",
                  slug: body.slug,
                  name: body.name,
                  type: "api",
                  group: null,
                  missingSince: "2026-12-08T10:00:00.000Z",
                  upcoming: true,
                },
                files: [`apps/${String(body.slug)}/package.json`],
              },
              { status: 201 },
            )
          );
        }),
      );
      return sent;
    }

    it("makes an application from its dialog: its folder from its name, the next free port, then the editor of its branch", async () => {
      const sent = serveRepository();
      const screen = await renderApp(settings);
      await screen.getByRole("button", { name: "Nouvelle application" }).click();
      const dialog = screen.getByRole("dialog", { name: "Nouvelle application" });
      const folder = dialog.getByRole("textbox", { name: /^Dossier/ });

      await dialog.getByRole("textbox", { name: "Nom" }).fill("Facturation");
      await expect.element(folder).toHaveValue("facturation");
      await expect.element(dialog.getByText("Libre dans le dépôt")).toBeVisible();
      await expect
        .element(dialog.getByRole("textbox", { name: "Port en local" }))
        .toHaveValue("3002");
      await expect.element(dialog.getByText("3000 et 3001 sont pris")).toBeVisible();
      await expect.element(dialog.getByRole("combobox", { name: "Branche" })).toHaveValue("main");
      await expect.element(dialog.getByRole("radio", { name: /^API \(NestJS\)/ })).toBeChecked();
      await folder.fill("billing");
      await expect
        .element(dialog.getByText(/^Crée apps\/billing à partir du modèle d'API du projet\./))
        .toBeVisible();
      await dialog
        .getByRole("button", { name: "Revenir au dossier tiré du nom : apps/facturation" })
        .click();
      await expect.element(folder).toHaveValue("facturation");
      await folder.fill("billing");
      await dialog.getByRole("combobox", { name: "Branche" }).selectOptions("feature");
      await dialog.getByRole("button", { name: "Créer l'application" }).click();

      await expect
        .poll(() => screen.router.state.location.pathname)
        .toBe("/projects/boutique/editor");
      expect(screen.router.state.location.search).toEqual({ branch: "feature" });
      expect(sent).toEqual([
        {
          name: "Facturation",
          slug: "billing",
          type: "api",
          kind: "nestjs",
          port: 3002,
          branch: "feature",
        },
      ]);
    });

    it("makes a FastAPI application when its model is chosen, and says what it brings", async () => {
      const sent = serveRepository();
      const screen = await renderApp(settings);
      await screen.getByRole("button", { name: "Nouvelle application" }).click();
      const dialog = screen.getByRole("dialog", { name: "Nouvelle application" });

      await dialog.getByRole("textbox", { name: "Nom" }).fill("Facturation");
      const fastapi = dialog.getByRole("radio", { name: /^API \(FastAPI\)/ });
      await fastapi.click();
      await expect.element(fastapi).toBeChecked();
      await expect
        .element(dialog.getByRole("radio", { name: /^API \(NestJS\)/ }))
        .not.toBeChecked();
      await expect
        .element(dialog.getByText(/^Crée apps\/facturation à partir du modèle FastAPI\./))
        .toBeVisible();
      await dialog.getByRole("button", { name: "Créer l'application" }).click();

      await expect
        .poll(() => screen.router.state.location.pathname)
        .toBe("/projects/boutique/editor");
      expect(sent).toEqual([
        {
          name: "Facturation",
          slug: "facturation",
          type: "api",
          kind: "fastapi",
          port: 3002,
          branch: "main",
        },
      ]);
    });

    it("says a folder taken, by an application or on the branch, and a name the server refuses", async () => {
      serveRepository(() =>
        HttpResponse.json(
          { statusCode: 409, message: "The project has an application named Facturation" },
          { status: 409 },
        ),
      );
      const screen = await renderApp(settings);
      await screen.getByRole("button", { name: "Nouvelle application" }).click();
      const dialog = screen.getByRole("dialog", { name: "Nouvelle application" });
      const folder = dialog.getByRole("textbox", { name: /^Dossier/ });

      await dialog.getByRole("textbox", { name: "Nom" }).fill("Facturation");
      await folder.fill("api");
      await expect
        .element(dialog.getByText("Déjà le dossier de l'application API principale."))
        .toBeVisible();
      await folder.fill("docs");
      await expect
        .element(dialog.getByText("apps/docs est déjà sur la branche main."))
        .toBeVisible();
      await folder.fill("Pas un dossier");
      await dialog.getByRole("button", { name: "Créer l'application" }).click();
      await expect
        .element(dialog.getByText("Des minuscules, des chiffres et des tirets, une lettre d'abord"))
        .toBeVisible();
      await folder.fill("billing");
      await dialog.getByRole("button", { name: "Créer l'application" }).click();

      await expect
        .element(dialog.getByText("Ce projet a déjà une application de ce nom."))
        .toBeVisible();
      await expect
        .element(dialog.getByRole("textbox", { name: "Nom" }))
        .toHaveAttribute("aria-invalid", "true");
      expect(screen.router.state.location.pathname).toBe(settings);
    });

    /** Boutique, with a protected environment on each of `branches`. */
    const locked = (branches: string[]): Project => ({
      ...boutique,
      environments: [
        ...boutique.environments,
        ...branches.map((branch, index) => ({
          ...boutique.environments[0]!,
          id: `0198f0b2-0000-7000-8000-0000000000e${index}`,
          slug: `prod-${index}`,
          name: `Production ${index}`,
          branch,
          protected: true,
        })),
      ],
    });

    it("leaves the branch of a protected environment out", async () => {
      serveRepository();
      worker.use(getListProjectsMockHandler({ projects: [locked(["main"])] }));
      const screen = await renderApp(settings);
      await screen.getByRole("button", { name: "Nouvelle application" }).click();
      const dialog = screen.getByRole("dialog", { name: "Nouvelle application" });
      const branch = dialog.getByRole("combobox", { name: "Branche" });

      await expect.element(branch).toHaveValue("feature");
      await expect.element(dialog.getByRole("option", { name: "main (protégée)" })).toBeDisabled();
    });

    it("says when every branch is protected, and creates nothing", async () => {
      const sent = serveRepository();
      worker.use(getListProjectsMockHandler({ projects: [locked(["main", "feature"])] }));
      const screen = await renderApp(settings);
      await screen.getByRole("button", { name: "Nouvelle application" }).click();
      const dialog = screen.getByRole("dialog", { name: "Nouvelle application" });

      await expect
        .element(
          dialog.getByText("Toutes les branches sont protégées : créez-en une depuis l'éditeur."),
        )
        .toBeVisible();
      await dialog.getByRole("textbox", { name: "Nom" }).fill("Facturation");
      await expect
        .element(dialog.getByRole("button", { name: "Créer l'application" }))
        .toBeDisabled();
      expect(sent).toEqual([]);
    });

    it("shows an application to come as such, its name editable, deletable", async () => {
      const billing = {
        id: "0198f0b2-0000-7000-8000-0000000000d1",
        slug: "billing",
        name: "Facturation",
        type: "api" as const,
        group: null,
        missingSince: "2026-12-08T10:00:00.000Z",
        upcoming: true,
      };
      serveRepository();
      worker.use(
        getListProjectsMockHandler({
          projects: [{ ...boutique, applications: [...boutique.applications, billing] }],
        }),
      );
      const screen = await renderApp(settings);
      const row = rowOf(screen, "billing");

      await expect
        .element(
          row.getByText(
            "Pas encore lue : ses fichiers attendent d'être commités, ou leur branche d'être fusionnée.",
          ),
        )
        .toBeVisible();
      await expect.element(row.getByText("À venir", { exact: true })).toBeVisible();
      // Just made, it has no folder to come back with: its name is its own.
      await expect
        .element(row.getByRole("textbox", { name: "Nom de l'application du dossier apps/billing" }))
        .toHaveValue("Facturation");
      await row.getByRole("button", { name: "Supprimer l'application Facturation…" }).click();
      await expect
        .element(
          screen
            .getByRole("alertdialog")
            .getByText(
              "Ses fichiers restent dans les changements de leur branche, où les abandonner.",
            ),
        )
        .toBeVisible();
    });
  });
});

describe("the repository of a project", () => {
  const repositoryOf = (repository: Repository) =>
    http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository));

  it("makes one from scratch for a project that has none, then says its code lives only there", async () => {
    const sent: unknown[] = [];
    worker.use(
      http.put("*/projects/:projectId/repository", async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json(localRepository, { status: 201 });
      }),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await expect.element(section.getByText("Ce projet n'a pas encore de dépôt.")).toBeVisible();
    await section.getByRole("textbox", { name: "Branche principale" }).fill("trunk");
    await section.getByRole("button", { name: "Créer le dépôt" }).click();

    await expect
      .element(section.getByRole("list").getByText("main", { exact: true }))
      .toBeVisible();
    await expect.element(section.getByText("par défaut")).toBeVisible();
    await expect.element(section.getByText("1a2b3c4")).toBeVisible();
    // That its code lives only there, the state of the project says it, in the header.
    await expect
      .element(
        screen
          .getByRole("group", { name: "État du projet" })
          .getByRole("link", { name: /^Sans dépôt distant : / }),
      )
      .toBeVisible();
    expect(sent).toEqual([{ start: "empty", defaultBranch: "trunk" }]);
  });

  it("offers the code of each branch as a zip while the project has no remote", async () => {
    worker.use(
      repositoryOf({
        ...localRepository,
        workspace: {
          defaultBranch: "main",
          branches: [
            { name: "main", head: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b" },
            { name: "feature/orders", head: "2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c" },
          ],
        },
      }),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });

    const feature = section.getByRole("link", {
      name: "Télécharger le code de feature/orders (.zip)",
    });
    await expect
      .element(feature)
      .toHaveAttribute(
        "href",
        `/api/projects/${PROJECT}/repository/archive?branch=feature%2Forders`,
      );
    await expect.element(feature).toHaveAttribute("download");
    await expect
      .element(section.getByRole("link", { name: "Télécharger le code de main (.zip)" }))
      .toBeVisible();
  });

  it("offers no zip of a branch once the project has a remote: a clone gets its code", async () => {
    worker.use(repositoryOf(linkedRepository));
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });

    await expect.element(section.getByText("par défaut")).toBeVisible();
    expect(section.getByRole("link", { name: /^Télécharger le code/ }).query()).toBeNull();
  });

  it("reads again the branch of each environment once the repository is made: Production follows its main branch (J7)", async () => {
    let made = false;
    const production = (branch: string) => ({
      ...boutique,
      environments: boutique.environments.map((environment) =>
        environment.slug === "production" ? { ...environment, branch } : environment,
      ),
    });
    worker.use(
      http.get("*/projects", () =>
        HttpResponse.json({ projects: [production(made ? "trunk" : "main")] }),
      ),
      http.put("*/projects/:projectId/repository", () => {
        made = true;
        return HttpResponse.json(localRepository, { status: 201 });
      }),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    const table = section.getByRole("table", { name: "Branches des environnements" });
    const productionRow = table.getByRole("row").filter({ hasText: "Production" });
    await expect.element(productionRow.getByText("main", { exact: true })).toBeVisible();
    await section.getByRole("textbox", { name: "Branche principale" }).fill("trunk");
    await section.getByRole("button", { name: "Créer le dépôt" }).click();

    await expect.element(productionRow.getByText("trunk", { exact: true })).toBeVisible();
  });

  it("starts from a remote that exists, whatever the hidden branch field holds", async () => {
    const sent: unknown[] = [];
    worker.use(
      http.put("*/projects/:projectId/repository", async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json(linkedRepository, { status: 201 });
      }),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await section.getByRole("textbox", { name: "Branche principale" }).fill("");
    await section
      .getByRole("group", { name: "Point de départ" })
      .getByRole("button", { name: "Relier un dépôt existant" })
      .click();
    await expect
      .element(section.getByRole("textbox", { name: "Branche principale" }))
      .not.toBeInTheDocument();
    await section
      .getByRole("textbox", { name: "Adresse du dépôt" })
      .fill("https://github.com/equipe/boutique.git");
    await section.getByRole("button", { name: "Créer le dépôt" }).click();

    await expect.element(section.getByText("https://github.com/equipe/boutique.git")).toBeVisible();
    // The branch of a repository that exists is its own: the schema's default, never the field.
    expect(sent).toEqual([
      {
        start: "remote",
        defaultBranch: "main",
        remote: { url: "https://github.com/equipe/boutique.git" },
      },
    ]);
  });

  it("links an empty remote, and never shows the token again", async () => {
    const sent: unknown[] = [];
    worker.use(
      repositoryOf(localRepository),
      http.put("*/projects/:projectId/repository/remote", async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json(linkedRepository);
      }),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await section
      .getByRole("textbox", { name: "Adresse du dépôt" })
      .fill("https://github.com/equipe/boutique.git");
    await section.getByLabelText("Jeton d'accès").fill("ghp_a-token-3f9a");
    await section.getByRole("button", { name: "Relier le dépôt" }).click();

    await expect.element(section.getByText("https://github.com/equipe/boutique.git")).toBeVisible();
    await expect.element(section.getByText("3f9a")).toBeVisible();
    // The state of the project, in the header, says no more that the code has no remote.
    await expect
      .element(screen.getByRole("link", { name: /^Sans dépôt distant : / }))
      .not.toBeInTheDocument();
    await expect
      .element(
        screen.getByRole("group", { name: "État du projet" }).getByRole("link", {
          name: /^Dépôt distant : https:\/\/github\.com\/equipe\/boutique\.git/,
        }),
      )
      .toBeVisible();
    expect(sent).toEqual([
      { url: "https://github.com/equipe/boutique.git", token: "ghp_a-token-3f9a" },
    ]);
  });

  it("says why the remote is refused: not empty", async () => {
    worker.use(
      repositoryOf(localRepository),
      http.put("*/projects/:projectId/repository/remote", () =>
        HttpResponse.json(
          { statusCode: 409, problem: "remote_not_empty", message: "not empty" },
          { status: 409 },
        ),
      ),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await section
      .getByRole("textbox", { name: "Adresse du dépôt" })
      .fill("https://github.com/equipe/boutique.git");
    await section.getByRole("button", { name: "Relier le dépôt" }).click();
    await expect
      .element(section.getByRole("alert"))
      .toHaveTextContent(
        "Ce dépôt n'est pas vide : donnez un dépôt vide, ou partez d'un dépôt existant.",
      );
  });

  it("asks a token for the pull requests of GitHub too, and only the push elsewhere (ADR 0029)", async () => {
    const push =
      "Droits nécessaires : lire et pousser sur ce dépôt, rien d'autre. Il est chiffré, et ne revient jamais à la page.";
    const github =
      "Droits nécessaires : lire et pousser sur ce dépôt, et ses pull requests. Sur GitHub, un jeton à grain fin avec « Contents » et « Pull requests » en lecture et écriture, rien d'autre. Il est chiffré, et ne revient jamais à la page.";
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await section
      .getByRole("group", { name: "Point de départ" })
      .getByRole("button", { name: "Relier un dépôt existant" })
      .click();
    const token = section.getByLabelText("Jeton d'accès");
    await expect.element(token).toHaveAccessibleDescription(push);
    const address = section.getByRole("textbox", { name: "Adresse du dépôt" });
    await address.fill("https://github.com/equipe/boutique.git");
    await expect.element(token).toHaveAccessibleDescription(github);
    await address.fill("https://gitlab.com/equipe/boutique.git");
    await expect
      .element(token)
      .toHaveAccessibleDescription(
        "Droits nécessaires : lire et pousser sur ce dépôt, et ses merge requests. Sur GitLab, un jeton avec la portée « api » ; un jeton de projet la limite à ce dépôt, avec un rôle qui peut fusionner dans ses branches protégées. Il est chiffré, et ne revient jamais à la page.",
      );
    // Any other host is known once linked: the push alone until then.
    await address.fill("https://git.example.com/equipe/boutique.git");
    await expect.element(token).toHaveAccessibleDescription(push);
    await screen.unmount();

    // A new token, for the host recognized.
    worker.use(repositoryOf(linkedRepository));
    const linked = await renderApp(repositoryTab);
    await linked.getByRole("button", { name: "Remplacer le jeton" }).click();
    await expect
      .element(linked.getByLabelText("Nouveau jeton"))
      .toHaveAccessibleDescription(github);
    await linked.unmount();

    worker.use(
      repositoryOf({
        ...linkedRepository,
        remote: { ...linkedRepository.remote!, host: { kind: "forgejo", chosen: false } },
      }),
    );
    const forgejo = await renderApp(repositoryTab);
    await forgejo.getByRole("button", { name: "Remplacer le jeton" }).click();
    await expect
      .element(forgejo.getByLabelText("Nouveau jeton"))
      .toHaveAccessibleDescription(
        "Droits nécessaires : lire et pousser sur ce dépôt, et ses pull requests. Sur Forgejo, un jeton avec la portée « repository » en lecture et écriture, rien d'autre. Il est chiffré, et ne revient jamais à la page.",
      );
  });

  it("replaces the token, and says when the remote refuses the new one", async () => {
    let tries = 0;
    worker.use(
      repositoryOf(linkedRepository),
      http.put("*/projects/:projectId/repository/token", () => {
        tries += 1;
        return tries === 1
          ? HttpResponse.json(
              { statusCode: 424, problem: "remote_auth", message: "refused" },
              { status: 424 },
            )
          : HttpResponse.json({
              ...linkedRepository,
              remote: { ...linkedRepository.remote!, tokenHint: "77aa" },
            });
      }),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await section.getByRole("button", { name: "Remplacer le jeton" }).click();
    await section.getByLabelText("Nouveau jeton").fill("ghp_wrong-0000");
    await section.getByRole("button", { name: "Remplacer", exact: true }).click();
    await expect
      .element(section.getByRole("alert"))
      .toHaveTextContent(
        "Le dépôt distant refuse le jeton : il doit pouvoir lire et pousser sur ce dépôt.",
      );
    await section.getByLabelText("Nouveau jeton").fill("ghp_right-77aa");
    await section.getByRole("button", { name: "Remplacer", exact: true }).click();
    await expect.element(section.getByText("77aa")).toBeVisible();
    await expect.element(section.getByLabelText("Nouveau jeton")).not.toBeInTheDocument();
  });

  it("says what serves the remote, and where its merge requests are made (ADR 0029)", async () => {
    const hostOf = (host: NonNullable<Repository["remote"]>["host"]) => ({
      ...linkedRepository,
      remote: { ...linkedRepository.remote!, host },
    });
    let repository = hostOf({ kind: "github", chosen: false });
    worker.use(http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)));
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    const host = section.getByRole("definition").filter({ hasText: /^GitHub ·/ });
    await expect
      .element(host)
      .toHaveTextContent(
        "GitHub · reconnu Ses demandes de fusion sont celles de GitHub : l'outil les lit, les ouvre et les fusionne là-bas.",
      );
    await screen.unmount();

    repository = hostOf({ kind: "gitlab", chosen: false });
    const gitlab = await renderApp(repositoryTab);
    await expect
      .element(gitlab.getByRole("definition").filter({ hasText: /^GitLab ·/ }))
      .toHaveTextContent(
        "GitLab · reconnu Ses demandes de fusion sont celles de GitLab : l'outil les lit, les ouvre et les fusionne là-bas.",
      );
    await gitlab.unmount();

    repository = hostOf({ kind: "git", chosen: true });
    const again = await renderApp(repositoryTab);
    const git = again.getByRole("definition").filter({ hasText: /^Serveur git/ });
    await expect
      .element(git)
      .toHaveTextContent(
        "Serveur git sans interface · choisi L'outil tient ses demandes de fusion, puis pousse la branche fusionnée.",
      );
    await again.unmount();

    // Not reached at the link: recognized at its first merge request, or by hand.
    repository = hostOf(null);
    const unknown = await renderApp(repositoryTab);
    await expect
      .element(
        unknown.getByText("Pas encore reconnu : il le sera à sa première demande de fusion."),
      )
      .toBeVisible();
  });

  it("corrects the host by hand, and recognizes it again from the address (ADR 0029)", async () => {
    const sent: unknown[] = [];
    worker.use(
      repositoryOf(linkedRepository),
      http.put("*/projects/:projectId/repository/host", async ({ request }) => {
        const body = (await request.json()) as { host: string };
        sent.push(body);
        return body.host === "auto"
          ? HttpResponse.json(
              { statusCode: 424, problem: "remote_unreachable", message: "unreachable" },
              { status: 424 },
            )
          : HttpResponse.json({
              ...linkedRepository,
              remote: { ...linkedRepository.remote!, host: { kind: body.host, chosen: true } },
            });
      }),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await section.getByRole("button", { name: "Corriger l'hébergeur" }).click();
    const choice = section.getByRole("combobox", { name: "Hébergeur" });
    await expect.element(choice).toHaveValue("github");
    await choice.selectOptions("Gitea");
    await section.getByRole("button", { name: "Enregistrer l'hébergeur" }).click();

    const gitea =
      "Gitea · choisi Ses demandes de fusion sont celles de Gitea : l'outil les lit, les ouvre et les fusionne là-bas.";
    await expect
      .element(section.getByRole("definition").filter({ hasText: /^Gitea ·/ }))
      .toHaveTextContent(gitea);
    await expect.element(choice).not.toBeInTheDocument();

    await section.getByRole("button", { name: "Corriger l'hébergeur" }).click();
    await section
      .getByRole("combobox", { name: "Hébergeur" })
      .selectOptions("Le reconnaître depuis l'adresse");
    await section.getByRole("button", { name: "Enregistrer l'hébergeur" }).click();
    await expect
      .element(section.getByRole("alert"))
      .toHaveTextContent("Le dépôt distant ne répond pas : vérifiez son adresse.");
    // Refused: the choice stays as it was.
    await expect
      .element(section.getByRole("definition").filter({ hasText: /^Gitea ·/ }))
      .toHaveTextContent(gitea);
    expect(sent).toEqual([{ host: "gitea" }, { host: "auto" }]);
  });

  it("sets the convention of the titles of commits, and refuses a regular expression that does not read (ADR 0020)", async () => {
    const sent: unknown[] = [];
    worker.use(
      repositoryOf(linkedRepository),
      http.put("*/projects/:projectId/repository/commit-convention", async ({ request }) => {
        const body = await request.json();
        sent.push(body);
        return HttpResponse.json({ ...linkedRepository, commitConvention: body });
      }),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    const form = section.getByRole("form", { name: "Convention des commits" });
    await expect
      .element(form.getByRole("button", { name: "Aucune" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect.element(form.getByRole("button", { name: "Enregistrer" })).toBeDisabled();

    await form.getByRole("button", { name: "Expression régulière" }).click();
    await form.getByRole("textbox", { name: "Expression régulière" }).fill("([A-Z]");
    await form.getByRole("button", { name: "Enregistrer" }).click();
    await expect.element(form.getByText("Cette expression régulière ne se lit pas")).toBeVisible();
    expect(sent).toEqual([]);

    await form.getByRole("textbox", { name: "Expression régulière" }).fill("^\\[[A-Z]+-\\d+\\] ");
    await form.getByRole("button", { name: "Enregistrer" }).click();
    await expect.element(form.getByRole("status")).toHaveTextContent("Enregistré.");
    expect(sent).toEqual([{ kind: "pattern", pattern: "^\\[[A-Z]+-\\d+\\] " }]);

    await form.getByRole("button", { name: "Conventional Commits" }).click();
    await expect.element(form.getByText(/type\(portée\): description/)).toBeVisible();
    await form.getByRole("button", { name: "Enregistrer" }).click();
    await expect.poll(() => sent.at(-1)).toEqual({ kind: "conventional" });
  });

  it("fetches the remote now", async () => {
    let fetches = 0;
    worker.use(
      repositoryOf(linkedRepository),
      http.post("*/projects/:projectId/repository/fetch", () => {
        fetches += 1;
        return HttpResponse.json({
          ...linkedRepository,
          workspace: {
            defaultBranch: "main",
            branches: [
              ...linkedRepository.workspace!.branches,
              { name: "staging", head: "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432" },
            ],
          },
        });
      }),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await section.getByRole("button", { name: "Récupérer maintenant" }).click();
    await expect
      .element(section.getByRole("list").getByText("staging", { exact: true }))
      .toBeVisible();
    expect(fetches).toBe(1);
  });

  it("creates a branch from another", async () => {
    const sent: unknown[] = [];
    let repository = linkedRepository;
    worker.use(
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
      http.post("*/projects/:projectId/repository/branches", async ({ request }) => {
        sent.push(await request.json());
        repository = {
          ...linkedRepository,
          workspace: {
            defaultBranch: "main",
            branches: [
              { name: "feature/commandes", head: linkedRepository.workspace!.branches[0]!.head },
              ...linkedRepository.workspace!.branches,
            ],
          },
        };
        return HttpResponse.json(
          {
            name: "feature/commandes",
            head: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b",
            pushed: true,
          },
          { status: 201 },
        );
      }),
    );
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await section.getByRole("textbox", { name: "Nouvelle branche" }).fill("feature/commandes");
    await section.getByRole("button", { name: "Créer la branche" }).click();
    await expect
      .element(section.getByRole("list").getByText("feature/commandes", { exact: true }))
      .toBeVisible();
    await expect
      .element(section.getByRole("textbox", { name: "Nouvelle branche" }))
      .toHaveValue("");
    expect(sent).toEqual([{ name: "feature/commandes", from: "main" }]);
  });

  describe("deleting a branch (K32)", () => {
    const FEATURE = "2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c";
    const MAIN = localRepository.workspace!.branches[0]!;
    const withBranches = (repository: Repository, ...names: string[]): Repository => ({
      ...repository,
      workspace: {
        defaultBranch: "main",
        branches: [MAIN, ...names.map((name) => ({ name, head: FEATURE }))],
      },
    });
    const deletion = (more: Partial<BranchDeletion> = {}): BranchDeletion => ({
      branch: "feature/orders",
      head: FEATURE,
      commits: { total: 0, items: [] },
      drafts: 0,
      requests: [],
      ...more,
    });
    const commit = (subject: string) => ({
      sha: FEATURE,
      parents: [],
      author: { name: "Ada", email: "ada@example.com" },
      date: "2026-12-15T07:00:00.000Z",
      subject,
    });

    /** Serves a repository with `feature/orders` and `dev`, the branch of Local, and its deletion. */
    function serve(repository: Repository, answer: BranchDeletion) {
      const sent: unknown[] = [];
      let there = withBranches(repository, "dev", "feature/orders");
      worker.use(
        getListProjectsMockHandler({
          projects: [
            {
              ...project,
              environments: [
                { ...project.environments[0]!, branch: "dev" },
                { ...project.environments[1]!, branch: null },
              ],
            },
          ],
        }),
        http.get("*/projects/:projectId/repository", () => HttpResponse.json(there)),
        http.get("*/projects/:projectId/repository/branches/deletion", ({ request }) =>
          new URL(request.url).searchParams.get("branch") === "feature/orders"
            ? HttpResponse.json(answer)
            : HttpResponse.json({}, { status: 404 }),
        ),
        http.post("*/projects/:projectId/repository/branches/delete", async ({ request }) => {
          sent.push(await request.json());
          there = withBranches(repository, "dev");
          return HttpResponse.json({
            name: "feature/orders",
            head: FEATURE,
            pushed: repository.remote !== null,
          });
        }),
      );
      return sent;
    }

    it("deletes a merged one on a plain yes, the default branch and an environment's kept", async () => {
      const sent = serve(localRepository, deletion());
      const screen = await renderApp(repositoryTab);
      const list = screen
        .getByRole("region", { name: "Dépôt" })
        .getByRole("list", { name: "Branches", exact: true });
      const button = list.getByRole("button", { name: "Supprimer la branche feature/orders" });
      await expect.element(button).toBeVisible();
      expect(list.getByRole("button", { name: /^Supprimer la branche/ }).elements()).toHaveLength(
        1,
      );
      await button.click();

      const dialog = screen.getByRole("alertdialog", {
        name: "Supprimer la branche feature/orders ?",
      });
      await expect
        .element(dialog.getByText("Rien ne se perd : ses commits sont tous sur une autre branche."))
        .toBeVisible();
      expect(dialog.getByRole("textbox").query()).toBeNull();
      // It has no remote: nothing is said of one.
      expect(dialog.getByText(/dépôt distant/).query()).toBeNull();
      await dialog.getByRole("button", { name: "Supprimer la branche" }).click();

      await expect.element(list.getByText("feature/orders")).not.toBeInTheDocument();
      await expect
        .element(screen.getByRole("heading", { name: "Branches", exact: true }))
        .toHaveFocus();
      expect(sent).toEqual([{ name: "feature/orders", expected: FEATURE, unmerged: false }]);
    });

    it("asks the name of one whose commits would be lost, and says its drafts and the remote", async () => {
      const sent = serve(
        linkedRepository,
        deletion({
          commits: { total: 3, items: [commit("feat: les commandes"), commit("feat: le panier")] },
          drafts: 2,
        }),
      );
      const screen = await renderApp(repositoryTab);
      await screen.getByRole("button", { name: "Supprimer la branche feature/orders" }).click();
      const dialog = screen.getByRole("alertdialog");
      await expect
        .element(
          dialog.getByText("3 commits ne sont sur aucune autre branche : ils seront perdus."),
        )
        .toBeVisible();
      await expect.element(dialog.getByText("feat: les commandes")).toBeVisible();
      await expect.element(dialog.getByText("Et 1 de plus.")).toBeVisible();
      await expect
        .element(
          dialog.getByText(
            "2 brouillons y sont gardés : l'éditeur propose ensuite de les déplacer vers une autre branche, ou de les abandonner.",
          ),
        )
        .toBeVisible();
      await expect
        .element(dialog.getByText("Elle est supprimée du dépôt distant aussi."))
        .toBeVisible();

      const confirm = dialog.getByRole("button", { name: "Supprimer la branche" });
      await expect.element(confirm).toBeDisabled();
      await dialog.getByRole("textbox", { name: /tapez le nom de la branche/ }).fill("feature");
      await expect.element(confirm).toBeDisabled();
      await dialog
        .getByRole("textbox", { name: /tapez le nom de la branche/ })
        .fill("feature/orders");
      await confirm.click();
      await expect.element(dialog).not.toBeInTheDocument();
      expect(sent).toEqual([{ name: "feature/orders", expected: FEATURE, unmerged: true }]);
    });

    it("sends to the open merge request that uses it, and says why the server refused", async () => {
      serve(localRepository, deletion({ requests: [4] }));
      const used = await renderApp(repositoryTab);
      await used.getByRole("button", { name: "Supprimer la branche feature/orders" }).click();
      await expect
        .element(
          used.getByText(
            "La demande de fusion #4 est ouverte sur cette branche : fusionnez-la ou fermez-la d'abord.",
          ),
        )
        .toBeVisible();
      expect(
        used.getByRole("alertdialog").getByRole("button", { name: "Supprimer la branche" }).query(),
      ).toBeNull();
      await used.unmount();

      serve(linkedRepository, deletion());
      worker.use(
        http.post("*/projects/:projectId/repository/branches/delete", () =>
          HttpResponse.json(
            { statusCode: 424, problem: "remote_refused", message: "pre-receive hook declined" },
            { status: 424 },
          ),
        ),
      );
      const refused = await renderApp(repositoryTab);
      await refused.getByRole("button", { name: "Supprimer la branche feature/orders" }).click();
      const dialog = refused.getByRole("alertdialog");
      await dialog.getByRole("button", { name: "Supprimer la branche" }).click();
      await expect
        .element(dialog.getByRole("alert"))
        .toHaveTextContent(
          "Le dépôt distant a refusé : ses règles (une protection, un hook) disent pourquoi. Rien n'a changé.",
        );
    });
  });

  it("lines « Créer la branche » up with the fields beside it", async () => {
    worker.use(repositoryOf(linkedRepository));
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    const button = section.getByRole("button", { name: "Créer la branche" });
    await expect.element(button).toBeVisible();

    const name = section.getByRole("textbox", { name: "Nouvelle branche" }).element();
    const from = section.getByRole("combobox", { name: "Partir de" }).element();
    const field = name.getBoundingClientRect();
    for (const control of [from, button.element()]) {
      const box = control.getBoundingClientRect();
      expect(box.top).toBeCloseTo(field.top, 0);
      expect(box.bottom).toBeCloseTo(field.bottom, 0);
    }
  });

  it("still shows the remote while the executor does not answer", async () => {
    worker.use(repositoryOf({ ...linkedRepository, workspace: null }));
    const screen = await renderApp(repositoryTab);
    const section = screen.getByRole("region", { name: "Dépôt" });
    await expect.element(section.getByText("https://github.com/equipe/boutique.git")).toBeVisible();
    await expect
      .element(
        section.getByText(
          "Le serveur d'exécution ne répond pas : les branches ne se lisent pas pour l'instant.",
        ),
      )
      .toBeVisible();
    await expect.element(section.getByRole("button", { name: "Réessayer" })).toBeVisible();
  });
});

describe("the branches of the environments", () => {
  it("shows the branch of each environment and its protection, set in its form", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...boutique,
            environments: boutique.environments.map((environment) =>
              environment.name === "Production"
                ? { ...environment, branch: "main", protected: true }
                : environment,
            ),
          },
        ],
      }),
    );
    const screen = await renderApp(repositoryTab);
    const table = screen.getByRole("table", { name: "Branches des environnements" });
    await expect.element(table.getByRole("row", { name: /Production main oui/ })).toBeVisible();
    await expect.element(table.getByRole("row", { name: /Local — non/ })).toBeVisible();
    await expect
      .element(table.getByRole("link", { name: "Modifier Production" }))
      .toHaveAttribute("href", "/projects/boutique/environments/production/settings");
  });

  it("says which branch the repository does not have, made by the first promotion (ADR 0029)", async () => {
    const production = boutique.environments.find(
      (environment) => environment.slug === "production",
    )!;
    const withBranches = {
      ...boutique,
      environments: [
        ...boutique.environments.map((environment) =>
          environment.slug === "production"
            ? { ...environment, branch: "main", protected: true }
            : { ...environment, branch: "dev" },
        ),
        {
          ...production,
          id: "01a2779a-9615-7593-806a-c15dbea57c00",
          slug: "staging",
          name: "Staging",
          branch: "staging",
          protected: true,
        },
      ],
    };
    const branches = (...names: string[]) =>
      names.map((name) => ({ name, head: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b" }));
    let repository: Repository = {
      ...localRepository,
      workspace: { defaultBranch: "main", branches: branches("main", "dev") },
    };
    worker.use(
      getListProjectsMockHandler({ projects: [withBranches] }),
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
    );
    const screen = await renderApp(repositoryTab);
    const table = screen.getByRole("table", { name: "Branches des environnements" });
    const branchOf = (screen: { getByRole: typeof table.getByRole }, name: string) =>
      screen
        .getByRole("table", { name: "Branches des environnements" })
        .getByRole("row")
        .filter({ hasText: name })
        .getByRole("cell")
        .nth(1);
    await expect
      .element(branchOf(screen, "Staging"))
      .toHaveTextContent("staging absente : créée à la première promotion");
    await expect.element(table.getByRole("row", { name: /Production main oui/ })).toBeVisible();
    expect(table.getByText(/absente/).elements()).toHaveLength(1);
    await screen.unmount();

    // A host the tool mirrors: its first promotion makes the branch there.
    repository = { ...linkedRepository, workspace: repository.workspace };
    const github = await renderApp(repositoryTab);
    await expect
      .element(branchOf(github, "Staging"))
      .toHaveTextContent("staging absente : créée à la première promotion");
    await github.unmount();

    // A host not recognized yet: who makes the promotion is not known.
    repository = {
      ...linkedRepository,
      remote: { ...linkedRepository.remote!, host: null },
      workspace: repository.workspace,
    };
    const linked = await renderApp(repositoryTab);
    await expect.element(branchOf(linked, "Staging")).toHaveTextContent("staging absente du dépôt");
    await linked.unmount();

    // The executor does not answer: what the repository has is not known, nothing is said.
    repository = { ...localRepository, workspace: null };
    const down = await renderApp(repositoryTab);
    await expect
      .element(down.getByText("Le serveur d'exécution ne répond pas", { exact: false }))
      .toBeVisible();
    expect(down.getByText(/absente/).query()).toBeNull();
  });
});
