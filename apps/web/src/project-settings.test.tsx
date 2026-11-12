import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";

import {
  getAddApplicationMockHandler,
  getDeleteApplicationMockHandler,
  getDeleteProjectMockHandler,
  getListProjectsMockHandler,
  getRenameProjectMockHandler,
} from "#src/api/generated/api.msw";
import type { Project } from "#src/api/generated/api.schemas";
import { LOCAL, MAIN_API, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const SITE = "0198f0b2-0000-7000-8000-0000000000c1";

/** Boutique, its API (deployed in Local and Production) and a site (deployed in Local). */
const boutique: Project = {
  ...project,
  applications: [
    ...project.applications,
    { id: SITE, slug: "site", name: "Site", type: "web", group: null },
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

describe("the settings of a project", () => {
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
    expect(sent).toEqual([{ name: "Boutique en ligne", icon: null, color: null }]);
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

  it("says where each application is deployed, its identifier and type fixed", async () => {
    const screen = await renderApp(settings);
    const api = screen.getByRole("form", { name: "API principale" });
    const site = screen.getByRole("form", { name: "Site" });

    await expect.element(api.getByText("api · API")).toBeVisible();
    await expect.element(api.getByText("déployée dans Local, Production")).toBeVisible();
    await expect.element(site.getByText("déployée dans Local")).toBeVisible();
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
        const filed = { id: MAIN_API, slug: "api", type: "api" as const, ...body };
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
        const renamed = { id: MAIN_API, slug: "api", type: "api" as const, name, group: null };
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

  it("adds an application, its identifier proposed by its name", async () => {
    const sent: unknown[] = [];
    let projects = [boutique];
    worker.use(
      getListProjectsMockHandler(() => ({ projects })),
      getAddApplicationMockHandler(async ({ request }) => {
        const body = (await request.json()) as {
          slug: string;
          name: string;
          type: "api";
          group: null;
        };
        sent.push(body);
        const application = { id: "0198f0b2-0000-7000-8000-0000000000c2", ...body };
        projects = [{ ...boutique, applications: [...boutique.applications, application] }];
        return application;
      }),
    );
    const screen = await renderApp(settings);
    const form = screen.getByRole("form", { name: "Ajouter une application" });

    await form.getByRole("textbox", { name: "Nom" }).fill("Expéditions");
    await expect
      .element(form.getByRole("textbox", { name: "Identifiant" }))
      .toHaveValue("expeditions");
    await form.getByRole("textbox", { name: "Identifiant" }).fill("shipping");
    await form.getByRole("button", { name: "Ajouter" }).click();

    await expect.element(screen.getByRole("form", { name: "Expéditions" })).toBeVisible();
    await expect
      .element(
        form.getByText(/^Expéditions est ajoutée\. Aucun environnement ne la déploie encore/),
      )
      .toBeVisible();
    expect(sent).toEqual([{ name: "Expéditions", slug: "shipping", type: "api", group: null }]);
    await expect.element(form.getByRole("textbox", { name: "Nom" })).toHaveValue("");
  });

  it("says an identifier another application has", async () => {
    worker.use(
      http.post("*/projects/:projectId/applications", () =>
        HttpResponse.json(
          { statusCode: 409, message: "The project has an application whose identifier is site" },
          { status: 409 },
        ),
      ),
    );
    const screen = await renderApp(settings);
    const form = screen.getByRole("form", { name: "Ajouter une application" });

    await form.getByRole("textbox", { name: "Nom" }).fill("Site 2");
    await form.getByRole("textbox", { name: "Identifiant" }).fill("site");
    await form.getByRole("button", { name: "Ajouter" }).click();

    await expect
      .element(form.getByRole("alert"))
      .toHaveTextContent("Ce projet a déjà une application de cet identifiant.");
    await expect.element(form.getByRole("textbox", { name: "Nom" })).toHaveValue("Site 2");
  });

  it("adds none past twelve", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...boutique,
            applications: Array.from({ length: 12 }, (_, index) => ({
              id: `0198f0b2-0000-7000-8000-0000000001${String(index).padStart(2, "0")}`,
              slug: `app-${index}`,
              name: `Application ${index}`,
              type: "web" as const,
              group: null,
            })),
          },
        ],
      }),
    );
    const screen = await renderApp(settings);

    await expect.element(screen.getByText(/^Ce projet a ses 12 applications/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Ajouter" }).elements()).toEqual([]);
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
