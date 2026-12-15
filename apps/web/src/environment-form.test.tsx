import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";

import {
  getListProjectsMockHandler,
  getSaveEnvironmentMockHandler,
  getTestConnectionMockHandler,
} from "#src/api/generated/api.msw";
import type { Environment, Project } from "#src/api/generated/api.schemas";
import { MAIN_API, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const KEY = "a-key-of-the-admin-api-for-the-tests-only";
const SITE = "0198f0b2-0000-7000-8000-0000000000b1";

/** An environment of Boutique as the project made it: deploying nothing yet. */
function fixed(
  id: string,
  slug: string,
  name: string,
  rest: Partial<Environment> & Pick<Environment, "branch">,
): Environment {
  return {
    id: `0198f0b2-0000-7000-8000-0000000000${id}`,
    slug,
    name,
    icon: null,
    color: null,
    protected: false,
    deployedByTool: false,
    readByBrowser: false,
    createdAt: "2026-11-10T09:00:00.000Z",
    deployments: [],
    ...rest,
  };
}

const local = fixed("c1", "local", "Local", { color: "green", branch: "dev", readByBrowser: true });
const dev = fixed("c2", "dev", "Dev", { color: "teal", branch: "dev", deployedByTool: true });
const staging = fixed("c3", "staging", "Staging", {
  color: "slate",
  branch: "staging",
  protected: true,
});
/** Production, given its API with its key, and its site. */
const production = fixed("c4", "production", "Production", {
  branch: "main",
  protected: true,
  deployments: [
    {
      applicationId: MAIN_API,
      url: "https://api.boutique.example",
      keySetAt: "2026-11-10T09:01:00.000Z",
    },
    { applicationId: SITE, url: "https://boutique.example", keySetAt: null },
  ],
});

/** Boutique, its API and a site, with the four environments it came with (ADR 0020). */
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
  environments: [local, dev, staging, production],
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

const settingsOf = (environment: Environment) =>
  `/projects/boutique/environments/${environment.slug}/settings`;

/** Staging given its API and its site, at their addresses. */
async function fillStaging(screen: Screen) {
  await screen.getByRole("switch", { name: "API principale : Déployée dans Staging" }).click();
  await screen
    .getByRole("textbox", { name: "Adresse" })
    .first()
    .fill("https://staging-api.boutique.example");
  await screen.getByLabelText("Clé d'administration").fill(KEY);
  await screen.getByRole("switch", { name: "Site : Déployée dans Staging" }).click();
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
async function leaveWhileTesting(screen: Screen, away: string) {
  const tests = holdTests();
  await screen.getByRole("button", { name: "Enregistrer" }).click();
  await expect.element(screen.getByText("Test des connexions…")).toBeVisible();

  await screen.getByRole("link", { name: "Annuler" }).click();
  await expect.poll(() => screen.router.state.location.pathname).toBe(away);
  tests.release();
  await expect.poll(() => tests.answered).toBe(2);
  // What would come after the answers: a request, a move.
  await new Promise((resolve) => setTimeout(resolve, 200));
}

describe("an environment of the project", () => {
  it("says what it is, its identifier fixed, and offers neither to delete it nor to add one", async () => {
    const screen = await renderApp(settingsOf(production));

    await expect
      .element(
        screen.getByRole("heading", { name: "Modifier l'environnement Production", level: 1 }),
      )
      .toBeVisible();
    await expect.element(screen.getByText("Déployé par vous,")).toBeVisible();
    await expect.element(screen.getByText("production", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByText("L'identifiant ne change pas : il est dans les adresses."))
      .toBeVisible();
    expect(screen.getByRole("textbox", { name: "Identifiant" }).elements()).toEqual([]);
    expect(screen.getByRole("button", { name: /Supprimer/ }).elements()).toEqual([]);
    expect(screen.getByRole("switch", { name: "Déployé par l'outil" }).elements()).toEqual([]);
    expect(screen.getByRole("switch", { name: "Sur votre machine" }).elements()).toEqual([]);
  });

  it("has no page to add an environment", async () => {
    const screen = await renderApp("/projects/boutique/environments/new");

    await expect
      .element(screen.getByRole("heading", { name: "Environnement introuvable", level: 1 }))
      .toBeVisible();
    expect(screen.getByRole("textbox", { name: "Nom" }).elements()).toEqual([]);
  });
});

describe("the first settings of Staging", () => {
  // In StrictMode, as in dev: React mounts the form twice, and it still sends it once.
  it("tests each application, then saves it in one request and stays", async () => {
    const tested: unknown[] = [];
    const sent: unknown[] = [];
    worker.use(
      getTestConnectionMockHandler(async ({ request }) => {
        const body = (await request.json()) as { type: string };
        tested.push(body);
        return body.type === "web"
          ? { state: "up", http: { status: 200 }, ms: 12 }
          : { state: "up", self: "api", revision: 2, ms: 84 };
      }),
      getSaveEnvironmentMockHandler(async ({ request }) => {
        sent.push(await request.json());
        return staging;
      }),
    );
    const screen = await renderApp(settingsOf(staging), { strict: true });
    await expect.element(screen.getByText("Aucune application déployée.")).toBeVisible();

    await fillStaging(screen);
    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByText("Enregistré.")).toBeVisible();
    expect(tested).toEqual([
      { type: "api", url: "https://staging-api.boutique.example", key: KEY },
      { type: "web", url: "https://staging.boutique.example" },
    ]);
    expect(sent).toEqual([
      {
        name: "Staging",
        icon: null,
        color: "slate",
        branch: "staging",
        protected: true,
        // One key for the environment (ADR 0022), not one beside each address.
        key: KEY,
        deployments: [
          {
            application: MAIN_API,
            deployed: true,
            url: "https://staging-api.boutique.example",
          },
          { application: SITE, deployed: true, url: "https://staging.boutique.example" },
        ],
      },
    ]);
    expect(screen.router.state.location.pathname).toBe(settingsOf(staging));
  });

  it("asks before saving what does not answer, and saves it only when told to", async () => {
    let puts = 0;
    worker.use(
      getTestConnectionMockHandler(async ({ request }) => {
        const body = (await request.json()) as { type: string };
        return body.type === "web"
          ? { state: "up", http: { status: 200 }, ms: 12 }
          : { state: "refused", message: "The admin API refuses this key (HTTP 401)", ms: 30 };
      }),
      getSaveEnvironmentMockHandler(() => {
        puts += 1;
        return staging;
      }),
    );
    const screen = await renderApp(settingsOf(staging));
    await fillStaging(screen);

    await screen.getByRole("button", { name: "Enregistrer" }).click();
    const dialog = screen.getByRole("alertdialog", { name: "Enregistrer quand même ?" });
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByText(/^API principale : Échec · Clé refusée/)).toBeVisible();
    expect(dialog.element().textContent).not.toContain("Site");
    await dialog.getByRole("button", { name: "Revenir au formulaire" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(puts).toBe(0);
    // The test is kept: saving again does not test again, it asks again.
    await expect
      .element(screen.getByRole("status").filter({ hasText: "Testez chaque application" }))
      .toHaveTextContent("Testez chaque application : 1 échec.");

    await screen.getByRole("button", { name: "Enregistrer" }).click();
    await screen.getByRole("button", { name: "Enregistrer quand même" }).click();

    await expect.poll(() => puts).toBe(1);
  });

  it("says what is wrong by each field, without asking the server", async () => {
    let puts = 0;
    worker.use(
      getSaveEnvironmentMockHandler(() => {
        puts += 1;
        return staging;
      }),
    );
    const screen = await renderApp(settingsOf(staging));
    await screen.getByRole("textbox", { name: "Nom" }).fill("");
    await screen
      .getByRole("switch", { name: "API principale : Déployée dans cet environnement" })
      .click();
    await screen.getByRole("textbox", { name: "Adresse" }).first().fill("ftp://api.example");
    await screen.getByRole("switch", { name: "Site : Déployée dans cet environnement" }).click();

    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByText("Donnez un nom à l'environnement")).toBeVisible();
    // The address typed wrong, and the one left empty.
    await expect
      .poll(() => screen.getByText("Une adresse en http:// ou https://").elements().length)
      .toBe(2);
    await expect.element(screen.getByText("La clé ADMIN_API_KEY du .env des API")).toBeVisible();
    // The first field that says why takes the focus.
    await expect.element(screen.getByRole("textbox", { name: "Nom" })).toHaveFocus();
    expect(puts).toBe(0);
  });

  it("says a name the project already has, and keeps what is typed", async () => {
    worker.use(
      http.put("*/projects/:projectId/environments/:environmentId", () =>
        HttpResponse.json(
          { statusCode: 409, message: "The project has an environment named Production" },
          { status: 409 },
        ),
      ),
    );
    const screen = await renderApp(settingsOf(staging));
    await screen.getByRole("textbox", { name: "Nom" }).fill("Production");

    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Ce projet a déjà un environnement de ce nom.");
    await expect.element(screen.getByRole("textbox", { name: "Nom" })).toHaveValue("Production");
  });

  it("leaves an application out, which it neither tests nor asks a key of", async () => {
    const tested: unknown[] = [];
    const sent: unknown[] = [];
    worker.use(
      getTestConnectionMockHandler(async ({ request }) => {
        tested.push(await request.json());
        return { state: "up", http: { status: 200 }, ms: 12 };
      }),
      getSaveEnvironmentMockHandler(async ({ request }) => {
        sent.push(await request.json());
        return staging;
      }),
    );
    const screen = await renderApp(settingsOf(staging));
    await screen.getByRole("switch", { name: "Site : Déployée dans Staging" }).click();
    await screen.getByRole("textbox", { name: "Adresse" }).fill("https://staging.boutique.example");

    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toMatchObject({
      deployments: [
        { application: MAIN_API, deployed: false },
        { application: SITE, deployed: true, url: "https://staging.boutique.example" },
      ],
    });
    expect(tested).toEqual([{ type: "web", url: "https://staging.boutique.example" }]);
    expect(screen.getByLabelText("Clé d'administration").elements()).toEqual([]);
  });

  it("freezes what is typed while it tests the connections, its switches included", async () => {
    const tests = holdTests();
    worker.use(getSaveEnvironmentMockHandler(() => staging));
    const screen = await renderApp(settingsOf(staging));
    await fillStaging(screen);

    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByText("Test des connexions…")).toBeVisible();
    await expect.element(screen.getByRole("textbox", { name: "Nom" })).toBeDisabled();
    await expect.element(screen.getByRole("textbox", { name: "Adresse" }).first()).toBeDisabled();
    await expect.element(screen.getByLabelText("Clé d'administration")).toBeDisabled();
    await expect.element(screen.getByRole("button", { name: "Enregistrer" })).toBeDisabled();
    // Base UI draws a switch as a span, which the fieldset does not reach: each is off itself.
    for (const name of [
      "Protégé",
      "API principale : Déployée dans Staging",
      "Site : Déployée dans Staging",
    ]) {
      await expect
        .element(screen.getByRole("switch", { name }))
        .toHaveAttribute("aria-disabled", "true");
    }
    tests.release();
    await expect.element(screen.getByText("Enregistré.")).toBeVisible();
  });

  it("saves the branch it runs, and whether it is protected", async () => {
    const sent: unknown[] = [];
    worker.use(
      getSaveEnvironmentMockHandler(async ({ request }) => {
        sent.push(await request.json());
        return { ...staging, branch: "recette", protected: false };
      }),
    );
    const screen = await renderApp(settingsOf(staging));
    await expect
      .element(screen.getByRole("textbox", { name: "Branche du dépôt" }))
      .toHaveValue("staging");
    await expect.element(screen.getByRole("switch", { name: "Protégé" })).toBeChecked();
    await screen.getByRole("textbox", { name: "Branche du dépôt" }).fill("recette");
    await screen.getByRole("switch", { name: "Protégé" }).click();
    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByText("Enregistré.")).toBeVisible();
    expect(sent).toEqual([expect.objectContaining({ branch: "recette", protected: false })]);
  });
});

describe("Dev and Local", () => {
  it("shows the addresses of Dev as the tool's, and sends none: no address, no key, no test", async () => {
    const tested: unknown[] = [];
    const sent: unknown[] = [];
    worker.use(
      getTestConnectionMockHandler(async ({ request }) => {
        tested.push(await request.json());
        return { state: "up", self: "api", revision: 2, ms: 84 };
      }),
      getSaveEnvironmentMockHandler(async ({ request }) => {
        sent.push(await request.json());
        return { ...dev, name: "Intégration" };
      }),
    );
    const screen = await renderApp(settingsOf(dev));
    await expect.element(screen.getByText("Déployé par l'outil.")).toBeVisible();
    await expect.element(screen.getByRole("textbox", { name: "Adresse" })).not.toBeInTheDocument();
    await expect
      .element(screen.getByText("adresse et clé données à l'enregistrement"))
      .toBeVisible();
    await expect.element(screen.getByText("pas encore déployée par l'outil")).toBeVisible();
    await expect
      .element(screen.getByRole("textbox", { name: "Branche du dépôt" }))
      .toHaveValue("dev");

    await screen.getByRole("textbox", { name: "Nom" }).fill("Intégration");
    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByText("Enregistré.")).toBeVisible();
    expect(sent).toEqual([
      {
        name: "Intégration",
        icon: null,
        color: "teal",
        branch: "dev",
        protected: false,
        deployments: [],
      },
    ]);
    expect(tested).toEqual([]);
  });

  it("keeps the addresses of Local on this machine: no key, no test", async () => {
    const tested: unknown[] = [];
    const sent: unknown[] = [];
    worker.use(
      getTestConnectionMockHandler(async ({ request }) => {
        tested.push(await request.json());
        return { state: "up", self: "api", revision: 2, ms: 84 };
      }),
      getSaveEnvironmentMockHandler(async ({ request }) => {
        sent.push(await request.json());
        return local;
      }),
    );
    const screen = await renderApp(settingsOf(local));
    await expect.element(screen.getByText("Sur votre machine.")).toBeVisible();
    await screen.getByRole("switch", { name: "API principale : Déployée dans Local" }).click();
    await screen.getByRole("switch", { name: "Site : Déployée dans Local" }).click();

    await expect.element(screen.getByLabelText("Clé d'administration")).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: /Tester la connexion/ }).first())
      .not.toBeInTheDocument();
    const address = screen.getByRole("textbox", { name: "Adresse" }).first();
    await expect.element(address).toHaveAttribute("placeholder", "http://localhost:3000");
    await address.fill("http://localhost:3000");
    await screen.getByRole("textbox", { name: "Adresse" }).nth(1).fill("http://localhost:5173");
    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.poll(() => sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      name: "Local",
      deployments: [
        { application: MAIN_API, deployed: true, url: "http://localhost:3000" },
        { application: SITE, deployed: true, url: "http://localhost:5173" },
      ],
    });
    expect(JSON.stringify(sent[0])).not.toContain('"key"');
    expect(tested).toEqual([]);
  });

  it.each([
    {
      answer: {
        statusCode: 503,
        problem: "dev_unavailable",
        message: "DEV_DATABASE_URL is not set",
      },
      said: "Le serveur d'exécution n'a pas de base pour Dev : réglez DEV_DATABASE_URL et DEV_VALKEY_URL.",
    },
    {
      answer: { statusCode: 503, problem: "executor_unavailable", message: "down" },
      said: "Le serveur d'exécution ne répond pas : réessayez dans un instant.",
    },
    {
      answer: {
        statusCode: 409,
        message: "The form is out of date: the applications of the project changed meanwhile",
      },
      said: "Les applications du projet ont changé entre-temps : rechargez la page pour les voir.",
    },
  ])("says in its words what only the server knows: $said", async ({ answer, said }) => {
    worker.use(
      http.put("*/projects/:projectId/environments/:environmentId", () =>
        HttpResponse.json(answer, { status: answer.statusCode }),
      ),
    );
    const screen = await renderApp(settingsOf(dev));
    // Another branch: the tool deploys Dev again as it is saved.
    await screen.getByRole("textbox", { name: "Branche du dépôt" }).fill("dev-2");

    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByRole("alert")).toHaveTextContent(said);
    await expect
      .element(screen.getByRole("textbox", { name: "Branche du dépôt" }))
      .toHaveValue("dev-2");
  });
});

describe("the settings of an environment the tool reads", () => {
  const settings = settingsOf(production);

  it("says the key it keeps without showing it", async () => {
    const screen = await renderApp(settings);

    await expect.element(screen.getByText(/^Clé enregistrée/)).toBeVisible();
    await expect
      .element(screen.getByText(/scellée le 10\/11\/2026 : elle ne se lit plus/))
      .toBeVisible();
    expect(document.querySelector("input[type=password]")).toBeNull();
    await expect
      .element(screen.getByRole("textbox", { name: "Adresse" }).first())
      .toHaveValue("https://api.boutique.example");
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
        url: "https://api.boutique.example",
        stored: { projectId: boutique.id, environmentId: production.id, applicationId: MAIN_API },
      },
    ]);
  });

  it("saves without the key it keeps, empties nothing it shows, and stays", async () => {
    const sent: unknown[] = [];
    worker.use(
      getSaveEnvironmentMockHandler(async ({ request }) => {
        sent.push(await request.json());
        return { ...production, name: "Prod" };
      }),
    );
    const screen = await renderApp(settings);
    await screen.getByRole("textbox", { name: "Nom" }).fill("Prod");

    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByText("Enregistré.")).toBeVisible();
    expect(sent).toEqual([
      {
        name: "Prod",
        icon: null,
        color: null,
        branch: "main",
        protected: true,
        deployments: [
          { application: MAIN_API, deployed: true, url: "https://api.boutique.example" },
          { application: SITE, deployed: true, url: "https://boutique.example" },
        ],
      },
    ]);
    expect(screen.router.state.location.pathname).toBe(settings);
  });

  it("saves nothing once the viewer leaves while it tests, and leaves them where they went", async () => {
    let puts = 0;
    worker.use(
      getSaveEnvironmentMockHandler(() => {
        puts += 1;
        return production;
      }),
    );
    const screen = await renderApp(settings);
    await screen.getByRole("textbox", { name: "Nom" }).fill("Prod");

    await leaveWhileTesting(screen, "/projects/boutique/environments/production");

    expect(puts).toBe(0);
    expect(screen.router.state.location.pathname).toBe(
      "/projects/boutique/environments/production",
    );
  });

  it("still saves from a link of before identifiers, which the page writes again", async () => {
    let puts = 0;
    worker.use(
      getSaveEnvironmentMockHandler(() => {
        puts += 1;
        return { ...production, name: "Prod" };
      }),
    );
    const screen = await renderApp(
      `/projects/${boutique.id}/environments/${production.id}/settings`,
    );
    await expect.poll(() => screen.router.state.location.pathname).toBe(settings);
    await screen.getByRole("textbox", { name: "Nom" }).fill("Prod");

    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByText("Enregistré.")).toBeVisible();
    expect(puts).toBe(1);
  });

  it("refuses a branch name git would read otherwise", async () => {
    let puts = 0;
    worker.use(
      getSaveEnvironmentMockHandler(() => {
        puts += 1;
        return production;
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
        return production;
      }),
    );
    const screen = await renderApp(settings);

    await screen
      .getByRole("textbox", { name: "Adresse" })
      .first()
      .fill("https://api2.boutique.example");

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
    await screen
      .getByRole("textbox", { name: "Adresse" })
      .first()
      .fill("https://api.boutique.example/");
    await expect.element(screen.getByText(/^Clé enregistrée/)).toBeVisible();
  });

  it("replaces a key it keeps, or keeps it after all", async () => {
    const sent: unknown[] = [];
    worker.use(
      getSaveEnvironmentMockHandler(async ({ request }) => {
        sent.push(await request.json());
        return { ...production, deployments: production.deployments.map((d) => ({ ...d })) };
      }),
    );
    const screen = await renderApp(settings);

    await screen.getByRole("button", { name: "Remplacer la clé de l'environnement" }).click();
    await expect.element(screen.getByLabelText("Clé d'administration")).toHaveValue("");
    await screen.getByRole("button", { name: "Annuler : garder la clé enregistrée" }).click();
    await expect.element(screen.getByText(/^Clé enregistrée/)).toBeVisible();

    await screen.getByRole("button", { name: "Remplacer la clé de l'environnement" }).click();
    await screen.getByLabelText("Clé d'administration").fill(KEY);
    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByText("Enregistré.")).toBeVisible();
    expect(sent).toMatchObject([
      {
        key: KEY,
        deployments: [{ application: MAIN_API, url: "https://api.boutique.example" }, {}],
      },
    ]);
    // Sealed: its field is gone, emptied.
    expect(document.querySelector("input[type=password]")).toBeNull();
  });

  it("asks one key for the APIs of an environment, again for a new address (ADR 0022)", async () => {
    const BILLING = "0198f0b2-0000-7000-8000-0000000000b2";
    const tested: unknown[] = [];
    const sent: unknown[] = [];
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...boutique,
            applications: [
              ...boutique.applications,
              {
                id: BILLING,
                slug: "billing",
                name: "Facturation",
                type: "api",
                group: null,
                missingSince: null,
                upcoming: false,
              },
            ],
          },
        ],
      }),
      getTestConnectionMockHandler(async ({ request }) => {
        tested.push(await request.json());
        return { state: "up", self: null, revision: 2, ms: 84 };
      }),
      getSaveEnvironmentMockHandler(async ({ request }) => {
        sent.push(await request.json());
        return production;
      }),
    );
    const screen = await renderApp(settings);
    // The key the tool keeps goes to the address of the API it was given for.
    await expect.element(screen.getByText(/^Clé enregistrée/)).toBeVisible();

    await screen.getByRole("switch", { name: "Facturation : Déployée dans Production" }).click();
    await screen
      .getByRole("textbox", { name: "Adresse" })
      .nth(2)
      .fill("https://billing.boutique.example");
    // A new address: the key is asked again, in its one field, and the test waits for it.
    await expect
      .element(screen.getByText(/Une nouvelle adresse demande la clé à nouveau/))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Tester la connexion de Facturation" }))
      .toBeDisabled();
    expect(screen.getByLabelText("Clé d'administration").elements()).toHaveLength(1);

    await screen.getByLabelText("Clé d'administration").fill(KEY);
    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(screen.getByText("Enregistré.")).toBeVisible();
    // Both APIs tested with the key typed; it goes once, with the environment.
    expect(tested).toEqual(
      expect.arrayContaining([
        { type: "api", url: "https://api.boutique.example", key: KEY },
        { type: "api", url: "https://billing.boutique.example", key: KEY },
      ]),
    );
    expect(sent).toMatchObject([
      {
        key: KEY,
        deployments: [
          { application: MAIN_API, url: "https://api.boutique.example" },
          {},
          { application: BILLING, url: "https://billing.boutique.example" },
        ],
      },
    ]);
    expect(JSON.stringify((sent[0] as { deployments: unknown }).deployments)).not.toContain(KEY);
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
      .toHaveAttribute("href", `${settings}#site`);
  });

  // A second switch, « Environnement protégé », greyed as still to come, said what the first does
  // since the actions on the runs (ADR 0028): the two were taken for one another (test of
  // 2026-12-15, K33).
  it("has one switch that protects an environment, which says all it does (K33)", async () => {
    const screen = await renderApp(settings);
    const guard = screen.getByRole("switch", { name: /protégé/i });
    await expect
      .element(guard)
      .toHaveAccessibleDescription(
        "Sa branche s'ouvre en lecture seule dans l'éditeur, et l'outil n'y commite pas. Une action sur ses runs ou ses workflows, ou une fusion dans sa branche, demande de taper son nom. Pour Staging et Production.",
      );
    expect(guard.elements()).toHaveLength(1);
    expect(screen.getByText("À venir").query()).toBeNull();
  });
});
