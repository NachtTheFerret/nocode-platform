import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";

import { getGetRepositoryQueryKey } from "#src/api/generated/api";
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
  description: "",
  tags: [],
  group: null,
  createdAt: "2026-11-12T09:00:00.000Z",
  applications: [
    {
      id: "0198f0b2-0000-7000-8000-0000000000a2",
      slug: "api",
      name: "API principale",
      type: "api",
      group: null,
      missingSince: null,
      upcoming: false,
    },
    {
      id: "0198f0b2-0000-7000-8000-0000000000a3",
      slug: "site",
      name: "Site",
      type: "web",
      group: null,
      missingSince: null,
      upcoming: false,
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
  // In StrictMode, as in dev: React mounts the page twice, and it still opens what it made.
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
    const screen = await renderApp("/projects/new", { strict: true });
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

  it("says an identifier another project has by its field, at its step, and keeps what was typed", async () => {
    const sent: { slug?: string }[] = [];
    worker.use(
      http.post("*/projects", async ({ request }) => {
        sent.push((await request.json()) as { slug?: string });
        return sent.length === 1
          ? HttpResponse.json(
              { statusCode: 409, message: "The identifier support is taken" },
              { status: 409 },
            )
          : HttpResponse.json({ ...created, slug: "support-2" }, { status: 201 });
      }),
    );
    const screen = await renderApp("/projects/new");

    await fillAll(screen);
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    const identifier = screen.getByRole("textbox", { name: "Identifiant" });
    await expect.element(screen.getByText("Un autre projet a déjà cet identifiant")).toBeVisible();
    await expect.element(identifier).toHaveAttribute("aria-invalid", "true");
    await expect.element(identifier).toHaveFocus();
    expect(screen.getByText(/is taken/).elements()).toEqual([]);
    await identifier.fill("support-2");
    await screen.getByRole("button", { name: "Suivant : applications" }).click();
    await expect.element(screen.getByRole("textbox", { name: "Nom" }).nth(1)).toHaveValue("Site");
    await screen.getByRole("button", { name: "Suivant : premier environnement" }).click();
    await expect
      .element(screen.getByRole("textbox", { name: "Adresse" }).first())
      .toHaveValue("http://localhost:3000");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/support-2/environments/local");
    expect(sent.map((body) => body.slug)).toEqual(["support", "support-2"]);
  });

  it("keeps the errors of each application with it when one before it is removed", async () => {
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom" }).fill("Support");
    await screen.getByRole("button", { name: "Suivant : applications" }).click();
    await screen.getByRole("button", { name: "Ajouter une application" }).click();
    await screen.getByRole("button", { name: "Ajouter une application" }).click();
    // The second has no name; the third an identifier that does not start with a letter.
    await screen.getByRole("textbox", { name: "Nom" }).nth(2).fill("Troisième");
    await screen.getByRole("textbox", { name: "Identifiant" }).nth(2).fill("3e");
    await screen.getByRole("button", { name: "Suivant : premier environnement" }).click();
    await expect
      .element(
        screen
          .getByRole("group", { name: "Application 2 : sans nom" })
          .getByText("Donnez un nom à l'application"),
      )
      .toBeVisible();

    await screen.getByRole("button", { name: "Retirer API principale" }).click();

    const unnamed = screen.getByRole("group", { name: "Application 1 : sans nom" });
    const third = screen.getByRole("group", { name: "Application 2 : Troisième" });
    await expect.element(unnamed.getByText("Donnez un nom à l'application")).toBeVisible();
    await expect
      .element(unnamed.getByRole("textbox", { name: "Nom" }))
      .toHaveAttribute("aria-invalid", "true");
    await expect
      .element(third.getByText("Des minuscules, des chiffres et des tirets, une lettre d'abord"))
      .toBeVisible();
    await expect
      .element(third.getByRole("textbox", { name: "Identifiant" }))
      .toHaveAttribute("aria-invalid", "true");
    await expect
      .element(third.getByRole("textbox", { name: "Nom" }))
      .not.toHaveAttribute("aria-invalid", "true");
    expect(third.getByText("Donnez un nom à l'application").elements()).toEqual([]);
  });

  it("lines the button that removes an application up with its fields", async () => {
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom" }).fill("Support");
    await screen.getByRole("button", { name: "Suivant : applications" }).click();
    const remove = screen.getByRole("button", { name: "Retirer API principale" });
    await expect.element(remove).toBeVisible();

    const field = screen.getByRole("textbox", { name: "Nom" }).first().element();
    const box = remove.element().getBoundingClientRect();
    expect(box.top).toBeCloseTo(field.getBoundingClientRect().top, 0);
    expect(box.bottom).toBeCloseTo(field.getBoundingClientRect().bottom, 0);
  });

  it("says a refused name of its first environment by its field", async () => {
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom" }).fill("Support");
    await screen.getByRole("button", { name: "Suivant : applications" }).click();
    await screen.getByRole("button", { name: "Suivant : premier environnement" }).click();
    const environment = screen.getByRole("textbox", { name: "Nom" });
    await environment.fill(" ");
    await screen.getByRole("textbox", { name: "Adresse" }).fill("http://localhost:3000");
    await screen.getByLabelText("Clé d'administration").fill(KEY);

    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect.element(screen.getByText("Donnez un nom à l'environnement")).toBeVisible();
    await expect.element(environment).toHaveAttribute("aria-invalid", "true");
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

  it("freezes what is typed while it is sent, its switches included", async () => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    onTestFinished(() => answer());
    worker.use(
      getCreateProjectMockHandler(async () => {
        await held;
        return created;
      }),
      http.put("*/projects/:projectId/repository", () =>
        HttpResponse.json(localRepository, { status: 201 }),
      ),
    );
    const screen = await renderApp("/projects/new");
    await fillAll(screen);

    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect.element(screen.getByRole("textbox", { name: "Adresse" }).first()).toBeDisabled();
    await expect.element(screen.getByLabelText("Clé d'administration")).toBeDisabled();
    await expect.element(screen.getByRole("textbox", { name: "Nom" })).toBeDisabled();
    // Base UI draws a switch as a span, which the fieldset does not reach: it is off itself.
    await expect
      .element(screen.getByRole("switch", { name: "API principale : Déployée dans Local" }))
      .toHaveAttribute("aria-disabled", "true");
    answer();
    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/support/environments/local");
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
      .toHaveAttribute("href", "/projects/support/settings?tab=repository");
    await screen.getByRole("button", { name: "Créer le dépôt" }).click();

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/support/environments/local");
    expect({ posts, puts }).toEqual({ posts: 1, puts: 2 });
  });

  it("asks the token again where the viewer is when the remote refuses it, and sends the new one", async () => {
    let posts = 0;
    const repository: unknown[] = [];
    worker.use(
      getCreateProjectMockHandler(() => {
        posts += 1;
        return created;
      }),
      http.put("*/projects/:projectId/repository", async ({ request }) => {
        repository.push(await request.json());
        return repository.length === 1
          ? HttpResponse.json(
              {
                statusCode: 502,
                problem: "remote_auth",
                message: "The remote repository refused the token",
              },
              { status: 502 },
            )
          : HttpResponse.json(linkedRepository, { status: 201 });
      }),
    );
    const screen = await renderApp("/projects/new");
    await screen
      .getByRole("group", { name: "Point de départ" })
      .getByRole("button", { name: "Relier un dépôt existant" })
      .click();
    await screen
      .getByRole("textbox", { name: "Adresse du dépôt" })
      .fill("https://github.com/equipe/support.git");
    await screen.getByLabelText("Jeton d'accès").fill("ghp_first-token");
    await fillAll(screen);
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent(
        "Le projet est enregistré, mais pas encore son dépôt. Le dépôt distant refuse le jeton : il doit pouvoir lire et pousser sur ce dépôt.",
      );
    // Its fields are here, without going back to the first step; what is saved is asked no more.
    const token = screen.getByLabelText("Jeton d'accès");
    await expect.element(token).toBeVisible();
    await expect
      .element(screen.getByRole("textbox", { name: "Adresse", exact: true }))
      .not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /revenir à/ }).elements()).toEqual([]);
    await token.fill("ghp_second-token");
    await screen.getByRole("button", { name: "Créer le dépôt" }).click();

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/support/environments/local");
    expect(posts).toBe(1);
    expect(repository).toMatchObject([
      {
        start: "remote",
        remote: { url: "https://github.com/equipe/support.git", token: "ghp_first-token" },
      },
      {
        start: "remote",
        remote: { url: "https://github.com/equipe/support.git", token: "ghp_second-token" },
      },
    ]);
  });

  it("keeps the steps shut while it is sent, then asks only the repository again", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    onTestFinished(() => release());
    let asked = false;
    worker.use(
      getCreateProjectMockHandler(() => created),
      http.put("*/projects/:projectId/repository", async () => {
        asked = true;
        await held;
        return HttpResponse.json(
          { statusCode: 503, problem: "executor_unavailable", message: "down" },
          { status: 503 },
        );
      }),
    );
    const screen = await renderApp("/projects/new");
    await fillAll(screen);
    await screen.getByRole("button", { name: "Créer le projet" }).click();
    await expect.poll(() => asked).toBe(true);

    // A step done goes back to fields that would no longer be sent.
    for (const step of ["Nom", "Applications"]) {
      await expect
        .element(screen.getByRole("button", { name: new RegExp(`^${step} : étape \\d terminée`) }))
        .toBeDisabled();
    }
    release();

    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent(
        "Le projet est enregistré, mais pas encore son dépôt. Le serveur d'exécution ne répond pas : réessayez dans un instant.",
      );
    await expect.element(screen.getByRole("heading", { name: "Code du projet" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Créer le dépôt" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Nom du projet" }).elements()).toEqual([]);
    expect(screen.getByRole("heading", { name: "Applications du projet" }).elements()).toEqual([]);
  });

  it("leaves the viewer where they went when they leave while the repository is made, and keeps what it made", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    onTestFinished(() => release());
    let asked = false;
    worker.use(
      getCreateProjectMockHandler(() => created),
      http.put("*/projects/:projectId/repository", async () => {
        asked = true;
        await held;
        return HttpResponse.json(localRepository, { status: 201 });
      }),
    );
    const screen = await renderApp("/projects/new");
    await fillAll(screen);
    await screen.getByRole("button", { name: "Créer le projet" }).click();
    await expect.poll(() => asked).toBe(true);

    await screen.getByRole("link", { name: "Annuler" }).click();
    await expect.poll(() => screen.router.state.location.pathname).toBe("/");
    release();

    await expect
      .poll(() => screen.queryClient.getQueryData(getGetRepositoryQueryKey(created.id)))
      .toEqual(localRepository);
    // What would come after the answer: a move to the project.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.router.state.location.pathname).toBe("/");
  });
});
