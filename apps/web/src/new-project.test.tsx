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

/** The project the API answers it made: Support and its API, no environment yet. */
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
  ],
  environments: [],
};

const editor = "/projects/support/editor";

const worker = mockApi(getListProjectsMockHandler({ projects: [project] }));

/**
 * A server that makes the project, then its repository with `repository`: what each was sent, in
 * the order they were asked.
 */
function serveCreation(
  repository: (body: unknown) => Response = () =>
    HttpResponse.json(localRepository, { status: 201 }),
) {
  const sent: { project: unknown[]; repository: unknown[]; order: string[] } = {
    project: [],
    repository: [],
    order: [],
  };
  let projects = [project];
  worker.use(
    getListProjectsMockHandler(() => ({ projects })),
    getCreateProjectMockHandler(async ({ request }) => {
      sent.order.push("project");
      sent.project.push(await request.json());
      projects = [...projects, created];
      return created;
    }),
    http.put("*/projects/:projectId/repository", async ({ request, params }) => {
      sent.order.push(`repository of ${String(params.projectId)}`);
      const body = await request.json();
      sent.repository.push(body);
      return repository(body);
    }),
  );
  return sent;
}

/** A request held until `release` is called, which the end of the test calls too. */
function held() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  onTestFinished(() => release());
  return { promise, release: () => release() };
}

describe("a new project", () => {
  // In StrictMode, as in dev: React mounts the page twice, and it still opens what it made.
  it("is made on one page from scratch, its first application named, then opens in the editor", async () => {
    const sent = serveCreation();
    const screen = await renderApp("/projects/new", { strict: true });
    await expect
      .element(screen.getByRole("heading", { name: "Nouveau projet", level: 1 }))
      .toBeVisible();
    await expect.element(screen.getByRole("radio", { name: /^Partir de zéro/ })).toBeChecked();
    await expect
      .element(screen.getByRole("textbox", { name: "Branche principale" }))
      .toHaveValue("main");
    await expect.element(screen.getByText("Dans le dossier apps/api")).toBeInTheDocument();
    await expect
      .element(
        screen.getByText(
          "Sans dépôt distant, le code ne vit que sur le serveur d'exécution. Vous pourrez en relier un dans Réglages du projet › Dépôt.",
        ),
      )
      .toBeVisible();

    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    await screen.getByRole("textbox", { name: "Première application" }).fill("API Support");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect.poll(() => screen.router.state.location.pathname).toBe(editor);
    expect(sent).toEqual({
      project: [
        { name: "Support", applications: [{ slug: "api", name: "API Support", type: "api" }] },
      ],
      repository: [{ start: "empty", defaultBranch: "main" }],
      order: ["project", `repository of ${created.id}`],
    });
    expect(screen.queryClient.getQueryData(getGetRepositoryQueryKey(created.id))).toEqual(
      localRepository,
    );
  });

  it("says what is wrong under each field, the focus on the first, and sends nothing", async () => {
    const sent = serveCreation();
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Première application" }).fill("");
    await screen.getByRole("textbox", { name: "Branche principale" }).fill("-main");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    const name = screen.getByRole("textbox", { name: "Nom du projet" });
    await expect.element(name).toHaveAttribute("aria-invalid", "true");
    await expect.element(name).toHaveFocus();
    await expect
      .element(screen.getByRole("textbox", { name: "Première application" }))
      .toHaveAttribute("aria-invalid", "true");
    await expect
      .element(
        screen.getByText(/Pas de « \.\. », de partie vide ou qui commence par « \. » ou « - »/),
      )
      .toBeVisible();
    expect(sent.order).toEqual([]);
  });

  it("folds its remote, and opens it to say what is wrong in it", async () => {
    serveCreation();
    const screen = await renderApp("/projects/new");
    const url = screen.getByRole("textbox", { name: "Adresse du dépôt" });
    expect(url.elements()).toEqual([]);

    await screen.getByText(/^Dépôt distant/).click();
    await url.fill("https://me:secret@github.com/equipe/support.git");
    await screen.getByText(/^Dépôt distant/).click();
    await expect.element(url).not.toBeInTheDocument();
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect.element(url).toBeVisible();
    await expect.element(url).toHaveFocus();
    await expect
      .element(
        screen.getByText(
          "Une adresse https, sans identifiant ni mot de passe : le jeton se donne à part",
        ),
      )
      .toBeVisible();
  });

  it("pushes a new monorepo to the empty remote it is given", async () => {
    const sent = serveCreation(() => HttpResponse.json(linkedRepository, { status: 201 }));
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    await screen.getByText(/^Dépôt distant/).click();
    await screen
      .getByRole("textbox", { name: "Adresse du dépôt" })
      .fill("https://github.com/equipe/support.git");
    await screen.getByLabelText("Jeton d'accès").fill("ghp_token-of-the-test");

    // With a remote, the code no longer lives on the execution server only.
    expect(screen.getByText(/^Sans dépôt distant/).elements()).toEqual([]);
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect.poll(() => screen.router.state.location.pathname).toBe(editor);
    expect(sent.repository).toEqual([
      {
        start: "empty",
        defaultBranch: "main",
        remote: { url: "https://github.com/equipe/support.git", token: "ghp_token-of-the-test" },
      },
    ]);
  });

  it("links an existing repository with its token, its applications read from it", async () => {
    const sent = serveCreation(() => HttpResponse.json(linkedRepository, { status: 201 }));
    const screen = await renderApp("/projects/new");
    await screen.getByRole("radio", { name: /^Relier un dépôt existant/ }).click();

    // Its branch and its applications are the repository's.
    await expect
      .element(screen.getByRole("textbox", { name: "Branche principale" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("textbox", { name: "Première application" }))
      .not.toBeInTheDocument();
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    // The address is required to start from a repository that exists.
    await screen.getByRole("button", { name: "Relier ce dépôt" }).click();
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
    await screen.getByRole("button", { name: "Relier ce dépôt" }).click();

    await expect.poll(() => screen.router.state.location.pathname).toBe(editor);
    expect(sent.project).toEqual([{ name: "Support" }]);
    expect(sent.repository).toEqual([
      {
        start: "remote",
        defaultBranch: "main",
        remote: { url: "https://github.com/equipe/support.git", token: "ghp_token-of-the-test" },
      },
    ]);
  });

  it("says a project the server refuses, and keeps what is typed", async () => {
    worker.use(
      http.post("*/projects", () =>
        HttpResponse.json({ statusCode: 503, message: "La base ne répond pas" }, { status: 503 }),
      ),
    );
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect.element(screen.getByRole("alert")).toHaveTextContent("La base ne répond pas");
    await expect
      .element(screen.getByRole("textbox", { name: "Nom du projet" }))
      .toHaveValue("Support");
    expect(screen.getByRole("heading", { name: "Premier démarrage" }).elements()).toEqual([]);
  });
});

describe("the first start of a new project", () => {
  it("says each step while it is sent, sends it once, and freezes what is typed", async () => {
    const project = held();
    let posts = 0;
    worker.use(
      getCreateProjectMockHandler(async () => {
        posts += 1;
        await project.promise;
        return created;
      }),
      http.put("*/projects/:projectId/repository", () =>
        HttpResponse.json(localRepository, { status: 201 }),
      ),
    );
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    const submit = screen.getByRole("button", { name: "Créer le projet" });
    await submit.click();

    const start = screen.getByRole("region", { name: "Premier démarrage" });
    await expect.element(start.getByText("Création du projet Support")).toBeVisible();
    await expect.element(start.getByText("En cours : Enregistrer le projet")).toBeVisible();
    await expect.element(start.getByText("À venir : Écrire le monorepo de départ")).toBeVisible();
    await expect
      .element(start.getByText("Le projet s'ouvrira dans l'éditeur à la fin."))
      .toBeVisible();
    await expect.element(submit).toBeDisabled();
    await expect.element(screen.getByRole("textbox", { name: "Nom du projet" })).toBeDisabled();
    // Base UI draws a radio as a span, which the fieldset does not reach: it is off itself.
    await expect
      .element(screen.getByRole("radio", { name: /^Relier un dépôt existant/ }))
      .toHaveAttribute("aria-disabled", "true");
    expect(posts).toBe(1);

    project.release();
    await expect.poll(() => screen.router.state.location.pathname).toBe(editor);
    expect(posts).toBe(1);
  });

  it("keeps the project it saved when its repository fails, and makes only the repository next", async () => {
    let puts = 0;
    const sent = serveCreation(() => {
      puts += 1;
      return puts === 1
        ? HttpResponse.json(
            { statusCode: 503, problem: "executor_unavailable", message: "down" },
            { status: 503 },
          )
        : HttpResponse.json(localRepository, { status: 201 });
    });
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    await screen.getByRole("button", { name: "Créer le projet" }).click();

    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent(
        "Le projet est enregistré, mais pas encore son dépôt. Le serveur d'exécution ne répond pas : réessayez dans un instant.",
      );
    const start = screen.getByRole("region", { name: "Premier démarrage" });
    await expect.element(start.getByText("Terminé : Enregistrer le projet")).toBeVisible();
    await expect.element(start.getByText("Échec : Écrire le monorepo de départ")).toBeVisible();
    await expect
      .element(
        screen.getByRole("link", { name: "créez le dépôt plus tard dans les réglages du projet" }),
      )
      .toHaveAttribute("href", "/projects/support/settings?tab=repository");
    // What is saved is asked no more: only the fields of its repository are left.
    expect(screen.getByRole("textbox", { name: "Nom du projet" }).elements()).toEqual([]);
    expect(screen.getByRole("radio").elements()).toEqual([]);
    await expect
      .element(screen.getByRole("textbox", { name: "Branche principale" }))
      .toHaveValue("main");
    await screen.getByRole("button", { name: "Créer le dépôt" }).click();

    await expect.poll(() => screen.router.state.location.pathname).toBe(editor);
    expect(sent.order).toEqual([
      "project",
      `repository of ${created.id}`,
      `repository of ${created.id}`,
    ]);
  });

  it("asks the token again where the viewer is when the remote refuses it, and sends the new one", async () => {
    const sent = serveCreation(() =>
      sent.repository.length === 1
        ? HttpResponse.json(
            {
              statusCode: 502,
              problem: "remote_auth",
              message: "The remote repository refused the token",
            },
            { status: 502 },
          )
        : HttpResponse.json(linkedRepository, { status: 201 }),
    );
    const screen = await renderApp("/projects/new");
    await screen.getByRole("radio", { name: /^Relier un dépôt existant/ }).click();
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    await screen
      .getByRole("textbox", { name: "Adresse du dépôt" })
      .fill("https://github.com/equipe/support.git");
    await screen.getByLabelText("Jeton d'accès").fill("ghp_first-token");
    await screen.getByRole("button", { name: "Relier ce dépôt" }).click();

    await expect
      .element(screen.getByRole("alert").filter({ hasText: /^Le projet est enregistré/ }))
      .toHaveTextContent(
        "Le projet est enregistré, mais pas encore son dépôt. Le dépôt distant refuse le jeton : il doit pouvoir lire et pousser sur ce dépôt.",
      );
    const token = screen.getByLabelText("Jeton d'accès");
    await expect.element(token).toHaveAttribute("aria-invalid", "true");
    await expect.element(token).toHaveFocus();
    await token.fill("ghp_second-token");
    await screen.getByRole("button", { name: "Relier ce dépôt" }).click();

    await expect.poll(() => screen.router.state.location.pathname).toBe(editor);
    expect(sent.project).toHaveLength(1);
    expect(sent.repository).toMatchObject([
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

  it("leaves the viewer where they went when they leave while the repository is made, and keeps what it made", async () => {
    const repository = held();
    let asked = false;
    worker.use(
      getCreateProjectMockHandler(() => created),
      http.put("*/projects/:projectId/repository", async () => {
        asked = true;
        await repository.promise;
        return HttpResponse.json(localRepository, { status: 201 });
      }),
    );
    const screen = await renderApp("/projects/new");
    await screen.getByRole("textbox", { name: "Nom du projet" }).fill("Support");
    await screen.getByRole("button", { name: "Créer le projet" }).click();
    await expect.poll(() => asked).toBe(true);
    await expect
      .element(
        screen
          .getByRole("region", { name: "Premier démarrage" })
          .getByText("En cours : Écrire le monorepo de départ"),
      )
      .toBeVisible();

    await screen.getByRole("link", { name: "Annuler" }).click();
    await expect.poll(() => screen.router.state.location.pathname).toBe("/");
    repository.release();

    await expect
      .poll(() => screen.queryClient.getQueryData(getGetRepositoryQueryKey(created.id)))
      .toEqual(localRepository);
    // What would come after the answer: a move to the project.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.router.state.location.pathname).toBe("/");
  });
});
