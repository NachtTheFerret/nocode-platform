import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";
import { userEvent } from "vitest/browser";

import {
  getAddEnvironmentMockHandler,
  getDeleteEnvironmentMockHandler,
  getListProjectsMockHandler,
  getSaveEnvironmentMockHandler,
  getTestConnectionMockHandler,
} from "#src/api/generated/api.msw";
import type { Environment, Project } from "#src/api/generated/api.schemas";
import { LOCAL, MAIN_API, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const KEY = "a-key-of-the-admin-api-for-the-tests-only";
const SITE = "0198f0b2-0000-7000-8000-0000000000b1";

/** Boutique, its API and a site; Local deploys both, Production its API only. */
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
const local = boutique.environments[0]!;

/** The environment the API answers it made: Staging, its API and its site. */
const staging: Environment = {
  id: "0198f0b2-0000-7000-8000-0000000000b2",
  slug: "staging",
  name: "Staging",
  icon: null,
  color: null,
  branch: null,
  protected: false,
  deployedByTool: false,
  readByBrowser: false,
  createdAt: "2026-11-12T09:00:00.000Z",
  deployments: [
    {
      applicationId: MAIN_API,
      url: "https://staging-api.boutique.example",
      keySetAt: "2026-11-12T09:00:00.000Z",
    },
    { applicationId: SITE, url: "https://staging.boutique.example", keySetAt: null },
  ],
};

const worker = mockApi(
  getListProjectsMockHandler({ projects: [boutique] }),
  // Every address answers as the application it is meant for.
  getTestConnectionMockHandler(({ request }) =>
    request
      .clone()
      .json()
      .then((body: { type: string }) =>
        body.type === "web"
          ? { state: "up", http: { status: 200 }, ms: 12 }
          : { state: "up", self: "api", revision: 2, ms: 84 },
      ),
  ),
  http.get("*/projects/:projectId/environments/:environmentId/*", () =>
    HttpResponse.json(
      { statusCode: 502, problem: "unreachable", message: "not in the test" },
      { status: 502 },
    ),
  ),
);

type Screen = Awaited<ReturnType<typeof renderApp>>;

/** Staging, its API and its site at their addresses. */
async function fillStaging(screen: Screen) {
  await screen.getByRole("textbox", { name: "Nom" }).fill("Staging");
  await screen
    .getByRole("textbox", { name: "Adresse" })
    .first()
    .fill("https://staging-api.boutique.example");
  await screen.getByLabelText("Clé d'administration").fill(KEY);
  await screen
    .getByRole("textbox", { name: "Adresse" })
    .nth(1)
    .fill("https://staging.boutique.example");
}

/**
 * Every connection test held until `release()`, then answered as the application it is meant
 * for; `answered` counts those that did.
 */
function holdTests() {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  onTestFinished(() => release());
  const tests = { answered: 0, release: () => release() };
  worker.use(
    getTestConnectionMockHandler(async ({ request }) => {
      const body = (await request.json()) as { type: string };
      await held;
      tests.answered += 1;
      return body.type === "web"
        ? { state: "up", http: { status: 200 }, ms: 12 }
        : { state: "up", self: "api", revision: 2, ms: 84 };
    }),
  );
  return tests;
}

/** Leaves the form by its « Annuler » while its tests are held, then lets them answer. */
async function leaveWhileTesting(screen: Screen, submit: string, away: string) {
  const tests = holdTests();
  await screen.getByRole("button", { name: submit }).click();
  await expect.element(screen.getByText("Test des connexions…")).toBeVisible();

  await screen.getByRole("link", { name: "Annuler" }).click();
  await expect.poll(() => screen.router.state.location.pathname).toBe(away);
  tests.release();
  await expect.poll(() => tests.answered).toBe(2);
  // What would come after the answers: a request, a move.
  await new Promise((resolve) => setTimeout(resolve, 200));
}

describe("a new environment", () => {
  // In StrictMode, as in dev: React mounts the form twice, and it still opens what it made.
  it("tests each application, then makes it in one request and opens it", async () => {
    const tested: unknown[] = [];
    const sent: unknown[] = [];
    let projects = [boutique];
    worker.use(
      getListProjectsMockHandler(() => ({ projects })),
      getTestConnectionMockHandler(async ({ request }) => {
        const body = (await request.json()) as { type: string };
        tested.push(body);
        return body.type === "web"
          ? { state: "up", http: { status: 200 }, ms: 12 }
          : { state: "up", self: "api", revision: 2, ms: 84 };
      }),
      getAddEnvironmentMockHandler(async ({ request }) => {
        sent.push(await request.json());
        projects = [{ ...boutique, environments: [...boutique.environments, staging] }];
        return staging;
      }),
    );
    const screen = await renderApp("/projects/boutique/environments/new", { strict: true });
    await expect
      .element(screen.getByRole("heading", { name: "Nouvel environnement", level: 1 }))
      .toBeVisible();

    await fillStaging(screen);
    await screen.getByRole("button", { name: "Créer l'environnement" }).click();

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/boutique/environments/staging");
    expect(tested).toEqual([
      { type: "api", url: "https://staging-api.boutique.example", key: KEY },
      { type: "web", url: "https://staging.boutique.example" },
    ]);
    expect(sent).toEqual([
      {
        name: "Staging",
        slug: "staging",
        icon: null,
        color: null,
        branch: null,
        protected: false,
        deployedByTool: false,
        readByBrowser: false,
        deployments: [
          {
            application: MAIN_API,
            deployed: true,
            url: "https://staging-api.boutique.example",
            key: KEY,
          },
          { application: SITE, deployed: true, url: "https://staging.boutique.example" },
        ],
      },
    ]);
  });

  it("makes Dev, which the tool deploys: no address, no key, no test", async () => {
    const tested: unknown[] = [];
    const sent: unknown[] = [];
    const dev = { ...staging, name: "Dev", slug: "dev", deployedByTool: true };
    worker.use(
      getTestConnectionMockHandler(async ({ request }) => {
        tested.push(await request.json());
        return { state: "up", self: "api", revision: 2, ms: 84 };
      }),
      getAddEnvironmentMockHandler(async ({ request }) => {
        sent.push(await request.json());
        return dev;
      }),
    );
    const screen = await renderApp("/projects/boutique/environments/new");
    await screen.getByRole("textbox", { name: "Nom" }).fill("Dev");
    await screen.getByRole("switch", { name: "Déployé par l'outil" }).click();

    await expect.element(screen.getByRole("textbox", { name: "Adresse" })).not.toBeInTheDocument();
    await expect
      .element(screen.getByText("adresse et clé données à l'enregistrement"))
      .toBeVisible();
    await expect.element(screen.getByText("pas encore déployée par l'outil")).toBeVisible();
    await expect
      .element(screen.getByRole("textbox", { name: "Branche du dépôt" }))
      .toHaveAttribute("placeholder", "dev");
    await screen.getByRole("button", { name: "Créer l'environnement" }).click();

    await expect.poll(() => sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ name: "Dev", deployedByTool: true, deployments: [] });
    expect(tested).toEqual([]);
  });

  it("makes Local, which this browser reads: addresses on the machine, no key, no test", async () => {
    const tested: unknown[] = [];
    const sent: unknown[] = [];
    worker.use(
      getTestConnectionMockHandler(async ({ request }) => {
        tested.push(await request.json());
        return { state: "up", self: "api", revision: 2, ms: 84 };
      }),
      getAddEnvironmentMockHandler(async ({ request }) => {
        sent.push(await request.json());
        return { ...staging, name: "Mon poste", slug: "mon-poste", readByBrowser: true };
      }),
    );
    const screen = await renderApp("/projects/boutique/environments/new");
    await screen.getByRole("textbox", { name: "Nom" }).fill("Mon poste");
    await screen.getByRole("switch", { name: "Sur votre machine" }).click();

    await expect.element(screen.getByLabelText("Clé d'administration")).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: /Tester la connexion/ }).first())
      .not.toBeInTheDocument();
    const address = screen.getByRole("textbox", { name: "Adresse" }).first();
    await expect.element(address).toHaveAttribute("placeholder", "http://localhost:3000");
    await address.fill("http://localhost:3000");
    await screen.getByRole("textbox", { name: "Adresse" }).nth(1).fill("http://localhost:5173");
    // Dev and Local are apart.
    await screen.getByRole("switch", { name: "Déployé par l'outil" }).click();
    await expect
      .element(screen.getByRole("switch", { name: "Sur votre machine" }))
      .not.toBeChecked();
    await screen.getByRole("switch", { name: "Sur votre machine" }).click();
    await expect
      .element(screen.getByRole("switch", { name: "Déployé par l'outil" }))
      .not.toBeChecked();
    await screen.getByRole("button", { name: "Créer l'environnement" }).click();

    await expect.poll(() => sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      name: "Mon poste",
      readByBrowser: true,
      deployedByTool: false,
      deployments: [
        { application: MAIN_API, deployed: true, url: "http://localhost:3000" },
        { application: SITE, deployed: true, url: "http://localhost:5173" },
      ],
    });
    expect(JSON.stringify(sent[0])).not.toContain('"key"');
    expect(tested).toEqual([]);
  });

  it("proposes its identifier from its name until one is typed", async () => {
    const screen = await renderApp("/projects/boutique/environments/new");
    const identifier = screen.getByRole("textbox", { name: "Identifiant" });

    await screen.getByRole("textbox", { name: "Nom" }).fill("Pré-production");
    await expect.element(identifier).toHaveValue("pre-production");
    await identifier.fill("preprod");
    await screen.getByRole("textbox", { name: "Nom" }).fill("Pré-production 2");

    await expect.element(identifier).toHaveValue("preprod");
  });

  it("asks before saving what does not answer, and saves it only when told to", async () => {
    let posts = 0;
    worker.use(
      getTestConnectionMockHandler(async ({ request }) => {
        const body = (await request.json()) as { type: string };
        return body.type === "web"
          ? { state: "up", http: { status: 200 }, ms: 12 }
          : { state: "refused", message: "The admin API refuses this key (HTTP 401)", ms: 30 };
      }),
      getAddEnvironmentMockHandler(() => {
        posts += 1;
        return staging;
      }),
    );
    const screen = await renderApp("/projects/boutique/environments/new");
    await fillStaging(screen);

    await screen.getByRole("button", { name: "Créer l'environnement" }).click();
    const dialog = screen.getByRole("alertdialog", { name: "Enregistrer quand même ?" });
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByText(/^API principale : Échec · Clé refusée/)).toBeVisible();
    expect(dialog.element().textContent).not.toContain("Site");
    await dialog.getByRole("button", { name: "Revenir au formulaire" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(posts).toBe(0);
    // The test is kept: saving again does not test again, it asks again.
    await expect
      .element(screen.getByRole("status").filter({ hasText: "Testez chaque application" }))
      .toHaveTextContent("Testez chaque application : 1 échec.");

    await screen.getByRole("button", { name: "Créer l'environnement" }).click();
    await screen.getByRole("button", { name: "Enregistrer quand même" }).click();

    await expect.poll(() => posts).toBe(1);
  });

  it("says what is wrong by each field, without asking the server", async () => {
    let posts = 0;
    worker.use(
      getAddEnvironmentMockHandler(() => {
        posts += 1;
        return staging;
      }),
    );
    const screen = await renderApp("/projects/boutique/environments/new");
    await screen.getByRole("textbox", { name: "Identifiant" }).fill("new");
    await screen.getByRole("textbox", { name: "Adresse" }).first().fill("ftp://api.example");

    await screen.getByRole("button", { name: "Créer l'environnement" }).click();

    await expect.element(screen.getByText("Donnez un nom à l'environnement")).toBeVisible();
    await expect
      .element(screen.getByText("Cet identifiant est pris par une page de la console"))
      .toBeVisible();
    // The address typed wrong, and the one left empty.
    await expect
      .poll(() => screen.getByText("Une adresse en http:// ou https://").elements().length)
      .toBe(2);
    await expect.element(screen.getByText("La clé ADMIN_API_KEY du .env de l'API")).toBeVisible();
    // The first field that says why takes the focus.
    await expect.element(screen.getByRole("textbox", { name: "Nom" })).toHaveFocus();
    expect(posts).toBe(0);
  });

  it("says a name the project already has, and keeps what is typed", async () => {
    worker.use(
      http.post("*/projects/:projectId/environments", () =>
        HttpResponse.json(
          { statusCode: 409, message: "The project has an environment named Staging" },
          { status: 409 },
        ),
      ),
    );
    const screen = await renderApp("/projects/boutique/environments/new");
    await fillStaging(screen);

    await screen.getByRole("button", { name: "Créer l'environnement" }).click();

    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Ce projet a déjà un environnement de ce nom.");
    await expect.element(screen.getByRole("textbox", { name: "Nom" })).toHaveValue("Staging");
  });

  it("leaves an application out, which it neither tests nor asks a key of", async () => {
    const sent: unknown[] = [];
    worker.use(
      getAddEnvironmentMockHandler(async ({ request }) => {
        sent.push(await request.json());
        return staging;
      }),
    );
    const screen = await renderApp("/projects/boutique/environments/new");
    await screen.getByRole("textbox", { name: "Nom" }).fill("Staging");
    await screen.getByRole("switch", { name: "API principale : Déployée dans Staging" }).click();
    await screen.getByRole("textbox", { name: "Adresse" }).fill("https://staging.boutique.example");

    await screen.getByRole("button", { name: "Créer l'environnement" }).click();

    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toMatchObject({
      deployments: [
        { application: MAIN_API, deployed: false },
        { application: SITE, deployed: true, url: "https://staging.boutique.example" },
      ],
    });
  });

  it("freezes what is typed while it tests the connections, its switches included", async () => {
    const tests = holdTests();
    worker.use(getAddEnvironmentMockHandler(() => staging));
    const screen = await renderApp("/projects/boutique/environments/new");
    await fillStaging(screen);

    await screen.getByRole("button", { name: "Créer l'environnement" }).click();

    await expect.element(screen.getByText("Test des connexions…")).toBeVisible();
    await expect.element(screen.getByRole("textbox", { name: "Nom" })).toBeDisabled();
    await expect.element(screen.getByRole("textbox", { name: "Adresse" }).first()).toBeDisabled();
    await expect.element(screen.getByLabelText("Clé d'administration")).toBeDisabled();
    await expect
      .element(screen.getByRole("button", { name: "Créer l'environnement" }))
      .toBeDisabled();
    // Base UI draws a switch as a span, which the fieldset does not reach: each is off itself.
    for (const name of [
      "Protégé",
      "Déployé par l'outil",
      "Sur votre machine",
      "API principale : Déployée dans Staging",
    ]) {
      await expect
        .element(screen.getByRole("switch", { name }))
        .toHaveAttribute("aria-disabled", "true");
    }
    tests.release();
    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/boutique/environments/staging");
  });

  it("sends nothing once the viewer leaves while it tests, and leaves them where they went", async () => {
    let posts = 0;
    worker.use(
      getAddEnvironmentMockHandler(() => {
        posts += 1;
        return staging;
      }),
    );
    const screen = await renderApp("/projects/boutique/environments/new");
    await fillStaging(screen);

    await leaveWhileTesting(screen, "Créer l'environnement", "/projects/boutique");

    expect(posts).toBe(0);
    expect(screen.router.state.location.pathname).toBe("/projects/boutique");
  });

  it("still makes it from a link of before identifiers, which the page writes again", async () => {
    let posts = 0;
    worker.use(
      getAddEnvironmentMockHandler(() => {
        posts += 1;
        return staging;
      }),
    );
    const screen = await renderApp(`/projects/${boutique.id}/environments/new`);
    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/boutique/environments/new");
    await fillStaging(screen);

    await screen.getByRole("button", { name: "Créer l'environnement" }).click();

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe("/projects/boutique/environments/staging");
    expect(posts).toBe(1);
  });

  it.each([
    {
      made: "Dev",
      answer: {
        statusCode: 409,
        message: "The project has an environment that the tool deploys already",
      },
      said: "Ce projet a déjà un environnement déployé par l'outil : un seul par projet.",
    },
    {
      made: "Dev",
      answer: {
        statusCode: 409,
        message: "Dev needs the repository of the project: give it its code first",
      },
      said: "L'outil ne déploie cet environnement qu'avec le dépôt du projet : créez d'abord le dépôt dans les réglages du projet.",
    },
    {
      made: "Dev",
      answer: {
        statusCode: 503,
        problem: "dev_unavailable",
        message: "DEV_DATABASE_URL is not set",
      },
      said: "Le serveur d'exécution n'a pas de base pour Dev : réglez DEV_DATABASE_URL et DEV_VALKEY_URL.",
    },
    {
      made: "Dev",
      answer: { statusCode: 503, problem: "executor_unavailable", message: "down" },
      said: "Le serveur d'exécution ne répond pas : réessayez dans un instant.",
    },
    {
      made: "Local",
      answer: {
        statusCode: 409,
        message: "The project has an environment that the browser reads already",
      },
      said: "Ce projet a déjà un environnement sur votre machine : un seul par projet.",
    },
  ])("says in its words what only the server knows: $said", async ({ made, answer, said }) => {
    worker.use(
      http.post("*/projects/:projectId/environments", () =>
        HttpResponse.json(answer, { status: answer.statusCode }),
      ),
    );
    const screen = await renderApp("/projects/boutique/environments/new");
    await screen.getByRole("textbox", { name: "Nom" }).fill(made);
    if (made === "Dev") {
      await screen.getByRole("switch", { name: "Déployé par l'outil" }).click();
    } else {
      await screen.getByRole("switch", { name: "Sur votre machine" }).click();
      await screen.getByRole("textbox", { name: "Adresse" }).first().fill("http://localhost:3000");
      await screen.getByRole("textbox", { name: "Adresse" }).nth(1).fill("http://localhost:5173");
    }

    await screen.getByRole("button", { name: "Créer l'environnement" }).click();

    await expect.element(screen.getByRole("alert")).toHaveTextContent(said);
    await expect.element(screen.getByRole("textbox", { name: "Nom" })).toHaveValue(made);
  });
});

describe("the settings of an environment", () => {
  const settings = "/projects/boutique/environments/local/settings";

  it("says the key it keeps without showing it, and its identifier fixed", async () => {
    const screen = await renderApp(settings);

    await expect
      .element(screen.getByRole("heading", { name: "Modifier l'environnement Local", level: 1 }))
      .toBeVisible();
    await expect.element(screen.getByText(/^Clé enregistrée/)).toBeVisible();
    await expect
      .element(screen.getByText(/scellée le 10\/11\/2026 : elle ne se lit plus/))
      .toBeVisible();
    await expect
      .element(screen.getByText("L'identifiant ne change plus : il est dans les adresses."))
      .toBeVisible();
    expect(screen.getByRole("textbox", { name: "Identifiant" }).elements()).toEqual([]);
    expect(document.querySelector("input[type=password]")).toBeNull();
    await expect
      .element(screen.getByRole("textbox", { name: "Adresse" }).first())
      .toHaveValue("http://localhost:3000");
  });

  it("tests an API with the key it keeps, by where it is kept", async () => {
    const tested: unknown[] = [];
    worker.use(
      getTestConnectionMockHandler(async ({ request }) => {
        tested.push(await request.json());
        return { state: "up", self: "api", revision: 2, ms: 84 };
      }),
    );
    const screen = await renderApp(settings);

    await screen.getByRole("button", { name: "Tester la connexion d'API principale" }).click();

    await expect
      .element(screen.getByText("Répond · se présente comme api · révision 2 · 84 ms"))
      .toBeVisible();
    expect(tested).toEqual([
      {
        type: "api",
        url: "http://localhost:3000",
        stored: { projectId: boutique.id, environmentId: LOCAL, applicationId: MAIN_API },
      },
    ]);
  });

  it("saves without the key it keeps, empties nothing it shows, and stays", async () => {
    const sent: unknown[] = [];
    worker.use(
      getSaveEnvironmentMockHandler(async ({ request }) => {
        sent.push(await request.json());
        return { ...local, name: "Local 2" };
      }),
    );
    const screen = await renderApp(settings);
    await screen.getByRole("textbox", { name: "Nom" }).fill("Local 2");

    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByText("Enregistré.")).toBeVisible();
    expect(sent).toEqual([
      {
        name: "Local 2",
        icon: null,
        color: null,
        branch: null,
        protected: false,
        deployedByTool: false,
        readByBrowser: false,
        deployments: [
          { application: MAIN_API, deployed: true, url: "http://localhost:3000" },
          { application: SITE, deployed: true, url: "http://localhost:5173" },
        ],
      },
    ]);
    expect(screen.router.state.location.pathname).toBe(settings);
  });

  it("saves the branch it runs, and protects it", async () => {
    const sent: unknown[] = [];
    worker.use(
      getSaveEnvironmentMockHandler(async ({ request }) => {
        sent.push(await request.json());
        return { ...local, branch: "main", protected: true };
      }),
    );
    const screen = await renderApp(settings);
    await screen.getByRole("textbox", { name: "Branche du dépôt" }).fill("main");
    await screen.getByRole("switch", { name: "Protégé" }).click();
    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByText("Enregistré.")).toBeVisible();
    expect(sent).toEqual([expect.objectContaining({ branch: "main", protected: true })]);
  });

  it("saves nothing once the viewer leaves while it tests, and leaves them where they went", async () => {
    let puts = 0;
    worker.use(
      getSaveEnvironmentMockHandler(() => {
        puts += 1;
        return local;
      }),
    );
    const screen = await renderApp(settings);
    await screen.getByRole("textbox", { name: "Nom" }).fill("Local 2");

    await leaveWhileTesting(screen, "Enregistrer", "/projects/boutique/environments/local");

    expect(puts).toBe(0);
    expect(screen.router.state.location.pathname).toBe("/projects/boutique/environments/local");
  });

  it("still saves from a link of before identifiers, which the page writes again", async () => {
    let puts = 0;
    worker.use(
      getSaveEnvironmentMockHandler(() => {
        puts += 1;
        return { ...local, name: "Local 2" };
      }),
    );
    const screen = await renderApp(`/projects/${boutique.id}/environments/${local.id}/settings`);
    await expect.poll(() => screen.router.state.location.pathname).toBe(settings);
    await screen.getByRole("textbox", { name: "Nom" }).fill("Local 2");

    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByText("Enregistré.")).toBeVisible();
    expect(puts).toBe(1);
  });

  it("refuses a branch name git would read otherwise", async () => {
    let puts = 0;
    worker.use(
      getSaveEnvironmentMockHandler(() => {
        puts += 1;
        return local;
      }),
    );
    const screen = await renderApp(settings);
    await screen.getByRole("textbox", { name: "Branche du dépôt" }).fill("main..old");
    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByText(/^Pas de « \.\. », de partie vide/)).toBeVisible();
    expect(puts).toBe(0);
  });

  it("asks the key again for a new address, and sends neither before it is given", async () => {
    let puts = 0;
    worker.use(
      getSaveEnvironmentMockHandler(() => {
        puts += 1;
        return local;
      }),
    );
    const screen = await renderApp(settings);

    await screen.getByRole("textbox", { name: "Adresse" }).first().fill("http://localhost:4000");

    await expect
      .element(screen.getByText(/Une nouvelle adresse demande la clé à nouveau/))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Tester la connexion d'API principale" }))
      .toBeDisabled();
    await screen.getByRole("button", { name: "Enregistrer" }).click();
    await expect.element(screen.getByLabelText("Clé d'administration")).toHaveFocus();
    expect(puts).toBe(0);

    // Back to its own address, the kept key goes with it again.
    await screen.getByRole("textbox", { name: "Adresse" }).first().fill("http://localhost:3000/");
    await expect.element(screen.getByText(/^Clé enregistrée/)).toBeVisible();
  });

  it("replaces a key it keeps, or keeps it after all", async () => {
    const sent: unknown[] = [];
    worker.use(
      getSaveEnvironmentMockHandler(async ({ request }) => {
        sent.push(await request.json());
        return { ...local, deployments: local.deployments.map((d) => ({ ...d })) };
      }),
    );
    const screen = await renderApp(settings);

    await screen.getByRole("button", { name: "Remplacer la clé d'API principale" }).click();
    await expect.element(screen.getByLabelText("Clé d'administration")).toHaveValue("");
    await screen
      .getByRole("button", { name: "Annuler : garder la clé enregistrée d'API principale" })
      .click();
    await expect.element(screen.getByText(/^Clé enregistrée/)).toBeVisible();

    await screen.getByRole("button", { name: "Remplacer la clé d'API principale" }).click();
    await screen.getByLabelText("Clé d'administration").fill(KEY);
    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByText("Enregistré.")).toBeVisible();
    expect(sent).toMatchObject([
      { deployments: [{ application: MAIN_API, url: "http://localhost:3000", key: KEY }, {}] },
    ]);
    // Sealed: its field is gone, emptied.
    expect(document.querySelector("input[type=password]")).toBeNull();
  });

  it("lists what each test said, each a link to its application", async () => {
    worker.use(
      getTestConnectionMockHandler(async ({ request }) => {
        const body = (await request.json()) as { type: string };
        return body.type === "web"
          ? { state: "up", http: { status: 200 }, ms: 12 }
          : { state: "refused", message: "refused", ms: 30 };
      }),
    );
    const screen = await renderApp(settings);
    const check = screen.getByRole("region", { name: "Vérifier" });
    const [api, site] = [check.getByRole("listitem").nth(0), check.getByRole("listitem").nth(1)];
    await expect.element(api.getByText("à tester")).toBeVisible();

    await screen.getByRole("button", { name: "Tester la connexion d'API principale" }).click();
    await screen.getByRole("button", { name: "Tester la connexion de Site" }).click();

    await expect.element(api.getByText("Échec : clé refusée")).toBeVisible();
    await expect.element(site.getByText("répond")).toBeVisible();
    await expect
      .element(check.getByRole("link", { name: "Site" }))
      .toHaveAttribute("href", "/projects/boutique/environments/local/settings#site");
  });

  it("marks Production as protected, which the next lot will act on", async () => {
    const screen = await renderApp("/projects/boutique/environments/production/settings");

    const guard = screen.getByRole("switch", { name: "Environnement protégé" });
    await expect.element(guard).toHaveAttribute("aria-disabled", "true");
    await expect.element(guard).toBeChecked();
    await screen.getByRole("textbox", { name: "Nom" }).fill("Recette");
    await expect.element(guard).not.toBeChecked();
  });
});

describe("the deletion of an environment", () => {
  const settings = "/projects/boutique/environments/production/settings";

  it("says what the tool forgets, then wants the name typed exactly, then deletes it", async () => {
    let deleted = 0;
    let projects = [boutique];
    worker.use(
      getListProjectsMockHandler(() => ({ projects })),
      getDeleteEnvironmentMockHandler(() => {
        deleted += 1;
        projects = [{ ...boutique, environments: [local] }];
      }),
    );
    const screen = await renderApp(settings);

    await screen.getByRole("button", { name: "Supprimer l'environnement…" }).click();
    const dialog = screen.getByRole("alertdialog", {
      name: "Supprimer l'environnement Production ?",
    });
    await expect.element(dialog.getByText("son adresse (API principale)")).toBeVisible();
    await expect
      .element(dialog.getByText("la clé d'administration enregistrée (API principale)"))
      .toBeVisible();
    await expect
      .element(dialog.getByText("Pour le recréer, il faudra saisir les clés à nouveau."))
      .toBeVisible();
    await dialog.getByRole("button", { name: "Je veux supprimer Production" }).click();

    const name = dialog.getByRole("textbox", { name: "Nom de l'environnement" });
    await expect.element(name).toHaveFocus();
    await expect.element(dialog.getByText("Tapez Production, avec sa majuscule.")).toBeVisible();
    const remove = dialog.getByRole("button", { name: "Supprimer Production" });
    await name.fill("production");
    await expect.element(remove).toBeDisabled();
    await name.fill("Production");
    await remove.click();

    await expect.poll(() => screen.router.state.location.pathname).toBe("/projects/boutique");
    expect(deleted).toBe(1);
    await expect.element(screen.getByRole("heading", { name: "Boutique", level: 1 })).toHaveFocus();
    expect(screen.getByRole("heading", { name: "Production" }).elements()).toEqual([]);
  });

  it("gives the focus back to its button when it is cancelled, at either step", async () => {
    const screen = await renderApp(settings);
    const open = screen.getByRole("button", { name: "Supprimer l'environnement…" });

    await open.click();
    await userEvent.keyboard("{Escape}");
    await expect.element(open).toHaveFocus();

    await open.click();
    await screen.getByRole("button", { name: "Je veux supprimer Production" }).click();
    await screen.getByRole("button", { name: "Annuler" }).last().click();
    await expect.element(open).toHaveFocus();
    expect(screen.getByRole("alertdialog").elements()).toEqual([]);
  });

  it("takes an environment already gone (404) for deleted", async () => {
    worker.use(
      http.delete("*/projects/:projectId/environments/:environmentId", () =>
        HttpResponse.json({ statusCode: 404, message: "No such environment" }, { status: 404 }),
      ),
    );
    const screen = await renderApp(settings);

    await screen.getByRole("button", { name: "Supprimer l'environnement…" }).click();
    await screen.getByRole("button", { name: "Je veux supprimer Production" }).click();
    await screen.getByRole("textbox", { name: "Nom de l'environnement" }).fill("Production");
    await screen.getByRole("button", { name: "Supprimer Production" }).click();

    await expect.poll(() => screen.router.state.location.pathname).toBe("/projects/boutique");
  });

  it("says why it could not delete it, and stays", async () => {
    worker.use(
      http.delete("*/projects/:projectId/environments/:environmentId", () =>
        HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 }),
      ),
    );
    const screen = await renderApp(settings);

    await screen.getByRole("button", { name: "Supprimer l'environnement…" }).click();
    await screen.getByRole("button", { name: "Je veux supprimer Production" }).click();
    await screen.getByRole("textbox", { name: "Nom de l'environnement" }).fill("Production");
    await screen.getByRole("button", { name: "Supprimer Production" }).click();

    await expect
      .element(screen.getByRole("alertdialog").getByRole("alert"))
      .toHaveTextContent("La suppression a échoué : down");
    expect(screen.router.state.location.pathname).toBe(settings);
  });
});
