import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";

import {
  getCreateProjectMockHandler,
  getListProjectsMockHandler,
} from "#src/api/generated/api.msw";
import type { Project } from "#src/api/generated/api.schemas";
import { linkedRepository, localRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const KEY = "a-key-of-the-admin-api-for-the-tests-only";

/** The project the API answers it made: Support, its API and its site deployed in Local. */
const created: Project = {
  id: "0198f0b2-0000-7000-8000-0000000000a1",
  slug: "support",
  name: "Support",
  icon: null,
  color: null,
  createdAt: "2026-11-12T09:00:00.000Z",
  applications: [
    {
      id: "0198f0b2-0000-7000-8000-0000000000a2",
      slug: "api",
      name: "API principale",
      type: "api",
      group: null,
    },
    {
      id: "0198f0b2-0000-7000-8000-0000000000a3",
      slug: "site",
      name: "Site",
      type: "web",
      group: null,
    },
  ],
  environments: [
    {
      id: "0198f0b2-0000-7000-8000-0000000000a4",
      slug: "local",
      name: "Local",
      icon: null,
      color: null,
      branch: null,
      protected: false,
      deployedByTool: false,
      readByBrowser: false,
      createdAt: "2026-11-12T09:00:00.000Z",
      deployments: [],
    },
  ],
};

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/environments/:environmentId/*", () =>
    HttpResponse.json(
      { statusCode: 502, problem: "unreachable", message: "not in the test" },
      { status: 502 },
    ),
  ),
);

/** Fills the three steps: Support, its API and a site, Local with an address for each. */
async function fillAll(screen: Awaited<ReturnType<typeof renderApp>>) {
  await screen.getByRole("textbox", { name: "Nom" }).fill("Support");
  await screen.getByRole("button", { name: "Suivant : applications" }).click();
  await screen.getByRole("button", { name: "Ajouter une application" }).click();
  await screen.getByRole("textbox", { name: "Nom" }).nth(1).fill("Site");
  await screen
    .getByRole("group", { name: "Type de Site" })
    .getByRole("button", { name: "Web" })
    .click();
  await screen.getByRole("button", { name: "Suivant : premier environnement" }).click();
  await screen.getByRole("textbox", { name: "Adresse" }).first().fill("http://localhost:3000");
  await screen.getByLabelText("Clé d'administration").fill(KEY);
  await screen.getByRole("textbox", { name: "Adresse" }).nth(1).fill("http://localhost:5173");
}

describe("a new project", () => {
  it("is made in three steps and sent once, with its applications and its first environment", async () => {
    let projects = [project];
    const sent: unknown[] = [];
    worker.use(
      getListProjectsMockHandler(() => ({ projects })),
      getCreateProjectMockHandler(async ({ request }) => {
        sent.push(await request.json());
        projects = [...projects, created];
        return created;
      }),
    );
    const screen = await renderApp("/projects/new");
    await expect
      .element(screen.getByRole("heading", { name: "Nouveau projet", level: 1 }))
      .toBeVisible();

    await fillAll(screen);
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/support/environments/local");
    expect(sent).toEqual([
      {
        name: "Support",
        slug: "support",
        icon: null,
        color: null,
        applications: [
          { slug: "api", name: "API principale", type: "api" },
          { slug: "site", name: "Site", type: "web" },
        ],
        environment: {
          name: "Local",
          deployments: [
            { application: "api", deployed: true, url: "http://localhost:3000", key: KEY },
            { application: "site", deployed: true, url: "http://localhost:5173" },
          ],
        },
      },
    ]);
  });

  it("proposes the identifiers from the names until one is typed", async () => {
    const screen = await renderApp("/projects/new");
    const identifier = screen.getByRole("textbox", { name: "Identifiant" });

    await screen.getByRole("textbox", { name: "Nom" }).fill("Café du Port");
    await expect.element(identifier).toHaveValue("cafe-du-port");
    await identifier.fill("port");
    await screen.getByRole("textbox", { name: "Nom" }).fill("Café du Port 2");

    await expect.element(identifier).toHaveValue("port");
  });

  it("stays on a step whose fields are wrong, and says what is wrong in each", async () => {
    const screen = await renderApp("/projects/new");

    await screen.getByRole("button", { name: "Suivant : applications" }).click();
    await expect.element(screen.getByText("Donnez un nom au projet")).toBeVisible();
    await screen.getByRole("textbox", { name: "Nom" }).fill("Support");
    await screen.getByRole("textbox", { name: "Identifiant" }).fill("new");
    await screen.getByRole("button", { name: "Suivant : applications" }).click();
    await expect
      .element(screen.getByText("Cet identifiant est pris par une page de la console"))
      .toBeVisible();
    await screen.getByRole("textbox", { name: "Identifiant" }).fill("support");
    await screen.getByRole("button", { name: "Suivant : applications" }).click();

    // Two applications of one identifier.
    await screen.getByRole("button", { name: "Ajouter une application" }).click();
    await screen.getByRole("textbox", { name: "Nom" }).nth(1).fill("Autre");
    await screen.getByRole("textbox", { name: "Identifiant" }).nth(1).fill("api");
    await screen.getByRole("button", { name: "Suivant : premier environnement" }).click();

    await expect
      .element(screen.getByText("Deux applications ont le même identifiant"))
      .toBeVisible();
    await expect
      .element(screen.getByRole("heading", { name: "Applications du projet" }))
      .toBeVisible();
  });

  it("asks the key of an API it deploys, and none of a site", async () => {
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom" }).fill("Support");
    await screen.getByRole("button", { name: "Suivant : applications" }).click();
    await screen.getByRole("button", { name: "Suivant : premier environnement" }).click();

    await screen.getByRole("textbox", { name: "Adresse" }).fill("http://localhost:3000");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect
      .element(screen.getByText(/La clé ADMIN_API_KEY du .env de l'API/).first())
      .toBeVisible();
    expect(screen.router.state.location.pathname).toBe("/projects/new");
  });

  it("keeps what was typed when the server refuses it, and says why", async () => {
    worker.use(
      http.post("*/projects", () =>
        HttpResponse.json(
          { statusCode: 409, message: "The identifier support is taken" },
          { status: 409 },
        ),
      ),
    );
    const screen = await renderApp("/projects/new");

    await fillAll(screen);
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("The identifier support is taken");
    await expect
      .element(screen.getByRole("textbox", { name: "Adresse" }).first())
      .toHaveValue("http://localhost:3000");
  });

  it("sends it once, however many times it is sent while it waits", async () => {
    let posts = 0;
    let answer = () => {};
    onTestFinished(() => answer());
    worker.use(
      getCreateProjectMockHandler(async () => {
        posts += 1;
        await new Promise<void>((resolve) => {
          answer = resolve;
        });
        return created;
      }),
    );
    const screen = await renderApp("/projects/new");
    await fillAll(screen);
    const submit = screen.getByRole("button", { name: "Créer le projet" });

    await submit.click();
    await expect.element(submit).toBeDisabled();
    expect(posts).toBe(1);
  });

  it("says what answers at an address before it is saved", async () => {
    const asked: unknown[] = [];
    worker.use(
      http.post("*/connection-tests", async ({ request }) => {
        asked.push(await request.json());
        return HttpResponse.json({ state: "up", self: "api", revision: 2, ms: 84 });
      }),
    );
    const screen = await renderApp("/projects/new");
    await fillAll(screen);

    await screen.getByRole("button", { name: "Tester la connexion d'API principale" }).click();

    await expect
      .element(screen.getByText("Répond · se présente comme api · révision 2 · 84 ms"))
      .toBeVisible();
    expect(asked).toEqual([{ type: "api", url: "http://localhost:3000", key: KEY }]);
  });
});

describe("the code of a new project", () => {
  it("starts from scratch by default, and makes the repository once the project is saved", async () => {
    const order: string[] = [];
    const repository: unknown[] = [];
    worker.use(
      getCreateProjectMockHandler(() => {
        order.push("project");
        return created;
      }),
      http.put("*/projects/:projectId/repository", async ({ request, params }) => {
        order.push(`repository of ${String(params.projectId)}`);
        repository.push(await request.json());
        return HttpResponse.json(localRepository, { status: 201 });
      }),
    );
    const screen = await renderApp("/projects/new");
    await expect
      .element(screen.getByText(/le code ne vit que dans le serveur d'exécution/))
      .toBeVisible();
    await fillAll(screen);
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/support/environments/local");
    expect(order).toEqual(["project", `repository of ${created.id}`]);
    expect(repository).toEqual([{ start: "empty", defaultBranch: "main" }]);
  });

  it("links an existing repository with its token", async () => {
    const repository: unknown[] = [];
    worker.use(
      getCreateProjectMockHandler(() => created),
      http.put("*/projects/:projectId/repository", async ({ request }) => {
        repository.push(await request.json());
        return HttpResponse.json(linkedRepository, { status: 201 });
      }),
    );
    const screen = await renderApp("/projects/new");
    await screen
      .getByRole("group", { name: "Point de départ" })
      .getByRole("button", { name: "Relier un dépôt existant" })
      .click();
    await expect
      .element(screen.getByRole("textbox", { name: "Branche principale" }))
      .not.toBeInTheDocument();
    await screen.getByRole("textbox", { name: "Nom" }).fill("Support");

    // The address is required to start from a repository that exists.
    await screen.getByRole("button", { name: "Suivant : applications" }).click();
    await expect
      .element(
        screen.getByText(
          "Une adresse https, sans identifiant ni mot de passe : le jeton se donne à part",
        ),
      )
      .toBeVisible();
    await screen
      .getByRole("textbox", { name: "Adresse du dépôt" })
      .fill("https://github.com/equipe/support.git");
    await screen.getByLabelText("Jeton d'accès").fill("ghp_token-of-the-test");
    await screen.getByRole("button", { name: "Suivant : applications" }).click();
    await screen.getByRole("button", { name: "Suivant : premier environnement" }).click();
    await screen.getByRole("textbox", { name: "Adresse" }).first().fill("http://localhost:3000");
    await screen.getByLabelText("Clé d'administration").fill(KEY);
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/support/environments/local");
    expect(repository).toEqual([
      {
        start: "remote",
        defaultBranch: "main",
        remote: { url: "https://github.com/equipe/support.git", token: "ghp_token-of-the-test" },
      },
    ]);
  });

  it("refuses an address with credentials, and a branch git would refuse", async () => {
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom" }).fill("Support");
    await screen.getByRole("textbox", { name: "Branche principale" }).fill("-main");
    await screen
      .getByRole("textbox", { name: "Adresse du dépôt (facultatif)" })
      .fill("https://me:secret@github.com/equipe/support.git");
    await screen.getByRole("button", { name: "Suivant : applications" }).click();

    await expect
      .element(
        screen.getByText(/Pas de « \.\. », de partie vide ou qui commence par « \. » ou « - »/),
      )
      .toBeVisible();
    await expect
      .element(
        screen.getByText(
          "Une adresse https, sans identifiant ni mot de passe : le jeton se donne à part",
        ),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Suivant : applications" }))
      .toBeVisible();
  });

  it("keeps the project it saved when its repository fails, and makes only the repository next", async () => {
    let posts = 0;
    let puts = 0;
    worker.use(
      getCreateProjectMockHandler(() => {
        posts += 1;
        return created;
      }),
      http.put("*/projects/:projectId/repository", () => {
        puts += 1;
        return puts === 1
          ? HttpResponse.json(
              { statusCode: 503, problem: "executor_unavailable", message: "down" },
              { status: 503 },
            )
          : HttpResponse.json(localRepository, { status: 201 });
      }),
    );
    const screen = await renderApp("/projects/new");
    await fillAll(screen);
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent(
        "Le projet est enregistré, mais pas encore son dépôt. Le serveur d'exécution ne répond pas : réessayez dans un instant.",
      );
    await expect
      .element(
        screen.getByRole("link", { name: "créez le dépôt plus tard dans les réglages du projet" }),
      )
      .toHaveAttribute("href", "/projects/support/settings#depot");
    await screen.getByRole("button", { name: "Créer le dépôt" }).click();

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/support/environments/local");
    expect({ posts, puts }).toEqual({ posts: 1, puts: 2 });
  });
});
