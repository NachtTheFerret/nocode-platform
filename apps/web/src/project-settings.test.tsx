import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";

import {
  getDeleteApplicationMockHandler,
  getDeleteProjectMockHandler,
  getListProjectsMockHandler,
  getReadApplicationsMockHandler,
  getRenameProjectMockHandler,
} from "#src/api/generated/api.msw";
import type { ApplicationsRead, Project, Repository } from "#src/api/generated/api.schemas";
import { getPreferences } from "#src/lib/preferences";
import { linkedRepository, LOCAL, localRepository, MAIN_API, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const SITE = "0198f0b2-0000-7000-8000-0000000000c1";

/** Boutique, its API (deployed in Local and Production) and a site (deployed in Local). */
const boutique: Project = {
  ...project,
  applications: [
    ...project.applications,
    { id: SITE, slug: "site", name: "Site", type: "web", group: null, missingSince: null },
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

  it("says where each application is deployed, its folder and type fixed", async () => {
    const screen = await renderApp(settings);
    const api = screen.getByRole("form", { name: "API principale" });
    const site = screen.getByRole("form", { name: "Site" });

    await expect.element(api.getByText("apps/api · API")).toBeVisible();
    await expect.element(api.getByText("déployée dans Local, Production")).toBeVisible();
    await expect.element(site.getByText("déployée dans Local")).toBeVisible();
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
              },
            ],
          },
        ],
      }),
    );
    const screen = await renderApp(settings);
    await expect.element(screen.getByRole("form", { name: "Dépôt" })).toBeVisible();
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

  it("files an application in a group, proposing those of the project, and takes it out of it", async () => {
    const sent: unknown[] = [];
    let projects = [
      {
        ...boutique,
        applications: boutique.applications.map((application) =>
          application.id === MAIN_API ? application : { ...application, group: "Vitrine" },
        ),
      },
    ];
    worker.use(
      getListProjectsMockHandler(() => ({ projects })),
      http.patch("*/projects/:projectId/applications/:applicationId", async ({ request }) => {
        const body = (await request.json()) as { name: string; group: string | null };
        sent.push(body);
        const filed = {
          id: MAIN_API,
          slug: "api",
          type: "api" as const,
          missingSince: null,
          ...body,
        };
        projects = [
          {
            ...projects[0]!,
            applications: projects[0]!.applications.map((application) =>
              application.id === MAIN_API ? filed : application,
            ),
          },
        ];
        return HttpResponse.json(filed);
      }),
    );
    const screen = await renderApp(settings);
    const api = screen.getByRole("form", { name: "API principale" });
    const group = api.getByLabelText("Groupe");

    await expect.element(group).toBeVisible();
    // The groups of the project are proposed.
    const list = document.getElementById(group.element().getAttribute("list")!)!;
    expect([...list.querySelectorAll("option")].map((option) => option.value)).toEqual(["Vitrine"]);
    await group.fill(" Paiement ");
    await api.getByRole("button", { name: "Enregistrer API principale" }).click();
    await expect.element(api.getByText("Enregistré.")).toBeVisible();

    await group.fill("");
    await api.getByRole("button", { name: "Enregistrer API principale" }).click();
    await expect.poll(() => sent.length).toBe(2);

    expect(sent).toEqual([
      { name: "API principale", group: "Paiement" },
      { name: "API principale", group: null },
    ]);
  });

  it("renames an application, and says a name another one has", async () => {
    let taken = true;
    let projects = [boutique];
    worker.use(
      getListProjectsMockHandler(() => ({ projects })),
      http.patch("*/projects/:projectId/applications/:applicationId", async ({ request }) => {
        if (taken) {
          return HttpResponse.json(
            { statusCode: 409, message: "The project has an application named Site" },
            { status: 409 },
          );
        }
        const { name } = (await request.json()) as { name: string };
        const renamed = {
          id: MAIN_API,
          slug: "api",
          type: "api" as const,
          name,
          group: null,
          missingSince: null,
        };
        projects = [
          {
            ...boutique,
            applications: boutique.applications.map((application) =>
              application.id === MAIN_API ? renamed : application,
            ),
          },
        ];
        return HttpResponse.json(renamed);
      }),
    );
    const screen = await renderApp(settings);
    const api = screen.getByRole("form", { name: "API principale" });

    await api.getByRole("textbox", { name: "Nom" }).fill("Site");
    await api.getByRole("button", { name: "Enregistrer API principale" }).click();
    await expect
      .element(api.getByRole("alert"))
      .toHaveTextContent("Ce projet a déjà une application de ce nom.");

    taken = false;
    await api.getByRole("textbox", { name: "Nom" }).fill("API des commandes");
    await api.getByRole("button", { name: "Enregistrer API principale" }).click();

    await expect
      .element(screen.getByRole("form", { name: "API des commandes" }).getByText("Enregistré."))
      .toBeVisible();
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
    };
    const applications = [
      boutique.applications[0]!,
      { ...boutique.applications[1]!, missingSince: gone },
      shipping,
    ];
    const read: ApplicationsRead = {
      branch: "main",
      problem: null,
      changed: false,
      applications,
      unrecognised: [
        { folder: "docs", reason: "Pas de package.json : ce dossier n'est pas une application." },
        { folder: "shipping", reason: "Son package.json n'est pas un objet JSON." },
      ],
    };
    worker.use(
      getListProjectsMockHandler({ projects: [{ ...boutique, applications }] }),
      getReadApplicationsMockHandler(read),
    );
    const screen = await renderApp(settings);
    const api = screen.getByRole("form", { name: "API principale" });
    const site = screen.getByRole("form", { name: "Site" });
    const unread = screen.getByRole("form", { name: "Expéditions" });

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
    const others = screen.getByRole("list", { name: "Pas reconnues" });
    expect(others.getByRole("listitem").elements()).toHaveLength(1);
    await expect.element(others.getByText("apps/docs")).toBeVisible();
    await expect
      .element(others.getByText("Pas de package.json : ce dossier n'est pas une application."))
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
    };
    let projects = [boutique];
    worker.use(
      getListProjectsMockHandler(() => ({ projects })),
      getReadApplicationsMockHandler(() => {
        projects = [{ ...boutique, applications: [...boutique.applications, shipping] }];
        return {
          branch: "main",
          problem: null,
          changed: true,
          applications: projects[0]!.applications,
          unrecognised: [],
        };
      }),
    );
    const screen = await renderApp(settings);

    await expect.element(screen.getByRole("form", { name: "shipping" })).toBeVisible();
    await expect.element(screen.getByText("3 applications sur 12 au plus")).toBeVisible();
  });

  it("says the applications are as last read while the repository cannot be read again", async () => {
    worker.use(
      getReadApplicationsMockHandler({
        branch: null,
        problem: "executor_unavailable",
        changed: false,
        applications: boutique.applications,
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
    await expect.element(screen.getByRole("form", { name: "API principale" })).toBeVisible();
    expect(
      screen
        .getByRole("form", { name: "API principale" })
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
    expect(screen.getByRole("form", { name: "API principale" }).elements()).toEqual([]);
    expect(deleted).toBe(1);
  });

  it("deletes an application without saving the name typed in its row", async () => {
    let patches = 0;
    let reads = 0;
    let projects = [boutique];
    worker.use(
      getListProjectsMockHandler(() => {
        reads += 1;
        return { projects };
      }),
      http.patch("*/projects/:projectId/applications/:applicationId", () => {
        patches += 1;
        return HttpResponse.json(boutique.applications[0]);
      }),
      getDeleteApplicationMockHandler(() => {
        projects = [
          { ...boutique, applications: boutique.applications.filter(({ id }) => id !== MAIN_API) },
        ];
      }),
    );
    const screen = await renderApp(settings);
    const api = screen.getByRole("form", { name: "API principale" });
    await api.getByRole("textbox", { name: "Nom" }).fill("API des commandes");

    await screen.getByRole("button", { name: "Supprimer l'application API principale…" }).click();
    const dialog = screen.getByRole("alertdialog", {
      name: "Supprimer l'application API principale ?",
    });
    await dialog.getByRole("button", { name: "Je veux supprimer API principale" }).click();
    await dialog.getByRole("textbox", { name: "Nom de l'application" }).fill("API principale");
    const before = reads;
    await dialog.getByRole("button", { name: "Supprimer API principale" }).click();

    await expect.element(screen.getByRole("heading", { name: "Applications" })).toHaveFocus();
    // The list read again after the deletion: a request the dialog's submit sent is in by then.
    await expect.poll(() => reads).toBeGreaterThan(before);
    expect(patches).toBe(0);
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
    await section.getByRole("textbox", { name: "Branche principale" }).fill("dev");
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
    expect(sent).toEqual([{ start: "empty", defaultBranch: "dev" }]);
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

  it("replaces the token, and says when the remote refuses the new one", async () => {
    let tries = 0;
    worker.use(
      repositoryOf(linkedRepository),
      http.put("*/projects/:projectId/repository/token", () => {
        tries += 1;
        return tries === 1
          ? HttpResponse.json(
              { statusCode: 502, problem: "remote_auth", message: "refused" },
              { status: 502 },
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
});
