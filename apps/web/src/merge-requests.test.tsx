import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it, onTestFinished } from "vitest";
import { page, userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type {
  BranchComparison,
  Job,
  MergeConflict,
  MergeConflicts,
  MergeRequest,
  Project,
  Repository,
} from "#src/api/generated/api.schemas";
import { getPreferences, setPreferences } from "#src/lib/preferences";
import { linkedRepository, localRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const [local, production] = project.environments as [
  Project["environments"][number],
  Project["environments"][number],
];

/** The four environments of a project (ADR 0020), `staging` not made yet. */
const boutique: Project = {
  ...project,
  environments: [
    { ...local, branch: "dev" },
    {
      ...production,
      id: "0198f0b2-0000-7000-8000-0000000000d1",
      slug: "dev",
      name: "Dev",
      branch: "dev",
      deployedByTool: true,
    },
    {
      ...production,
      id: "0198f0b2-0000-7000-8000-0000000000d2",
      slug: "staging",
      name: "Staging",
      branch: "staging",
      protected: true,
    },
    { ...production, branch: "main", protected: true },
  ],
};

const MAIN_HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const DEV_HEAD = "aa11bb22cc33dd44ee55ff66aa77bb88cc99dd00";
const FEATURE_HEAD = "bb11cc22dd33ee44ff55aa66bb77cc88dd99ee00";
const ADA = { name: "Ada Lovelace", email: "ada@example.com" };

const repository: Repository = {
  ...localRepository,
  workspace: {
    defaultBranch: "main",
    branches: [
      { name: "main", head: MAIN_HEAD },
      { name: "dev", head: DEV_HEAD },
      { name: "feature/panier", head: FEATURE_HEAD },
    ],
  },
};

const request = (number: number, more: Partial<MergeRequest> = {}): MergeRequest => ({
  number,
  title: "Promouvoir dev vers Staging",
  source: "dev",
  target: "staging",
  state: "open",
  author: ADA,
  createdAt: "2026-12-15T08:00:00.000Z",
  mergedAt: null,
  closedAt: null,
  merge: null,
  ...more,
});

const comparison = (more: Partial<BranchComparison> = {}): BranchComparison => ({
  source: { name: "dev", head: DEV_HEAD },
  target: { name: "staging", head: null },
  base: null,
  state: "absent",
  conflicts: [],
  commits: {
    total: 2,
    items: [
      {
        sha: DEV_HEAD,
        parents: [MAIN_HEAD],
        author: ADA,
        date: "2026-12-15T07:00:00.000Z",
        subject: "feat: les commandes",
      },
      {
        sha: MAIN_HEAD,
        parents: [],
        author: ADA,
        date: "2026-12-14T07:00:00.000Z",
        subject: "chore: le socle",
      },
    ],
  },
  files: {
    total: 3,
    items: [
      { path: "apps/api/src/orders.ts", status: "added" },
      { path: "README.md", status: "modified" },
      { path: "apps/api/src/old.ts", status: "deleted" },
    ],
  },
  migrations: [
    {
      path: "packages/db/migrations/20261215080000_orders/migration.sql",
      warnings: [
        {
          kind: "drop_column",
          path: "packages/db/migrations/20261215080000_orders/migration.sql",
          table: "orders",
          column: "note",
        },
      ],
    },
    {
      path: "packages/db/migrations/20261215090000_seed/migration.sql",
      warnings: [],
      unread: true,
    },
  ],
  ...more,
});

const refused = (status: number, problem: string) =>
  HttpResponse.json({ statusCode: status, problem, message: problem }, { status });

const worker = mockApi(
  getListProjectsMockHandler({ projects: [boutique] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/merge-requests/:number/migration-check", () =>
    HttpResponse.json({ state: "passed" }),
  ),
);

const LIST = "/projects/boutique/merge-requests";

describe("the merge requests of a project (ADR 0029)", () => {
  it("lists them under the overview of the project, the open ones first", async () => {
    worker.use(
      http.get("*/projects/:projectId/merge-requests", () =>
        HttpResponse.json({
          requests: [
            request(3),
            request(2, {
              title: "Corriger le panier",
              source: "feature/panier",
              target: "dev",
              state: "merged",
              mergedAt: "2026-12-14T10:00:00.000Z",
              merge: { by: ADA, commit: DEV_HEAD, method: "fast_forward" },
            }),
            request(1, { title: "Essai", state: "closed", closedAt: "2026-12-13T10:00:00.000Z" }),
          ],
        }),
      ),
    );
    const screen = await renderApp("/projects/boutique");
    await screen
      .getByRole("navigation", { name: "Navigation" })
      .getByRole("link", { name: "Demandes de fusion" })
      .click();

    await expect
      .element(screen.getByRole("heading", { name: "Demandes de fusion", level: 1 }))
      .toBeVisible();
    const rows = screen.getByRole("table", { name: "Demandes de fusion" }).getByRole("row");
    await expect
      .element(rows.nth(1).getByRole("link", { name: "#3 Promouvoir dev vers Staging" }))
      .toHaveAttribute("href", "/projects/boutique/merge-requests/3");
    await expect.element(rows.nth(1)).toMatchTextContent(/dev → staging.*Ada Lovelace.*Ouverte$/);
    await expect.element(rows.nth(2)).toMatchTextContent(/feature\/panier → dev.*Fusionnée$/);
    await expect.element(rows.nth(3)).toMatchTextContent(/^#1 Essai.*Fermée$/);
    expect(rows.elements()).toHaveLength(4);
  });

  describe("its filters", () => {
    const three = [
      request(3),
      request(2, {
        title: "Corriger le panier",
        source: "feature/panier",
        target: "dev",
        state: "merged",
        mergedAt: "2026-12-14T10:00:00.000Z",
        merge: { by: ADA, commit: DEV_HEAD, method: "fast_forward" },
      }),
      request(1, {
        title: "Essai",
        state: "closed",
        author: { name: "Grace Hopper", email: "grace@example.com" },
        closedAt: "2026-12-13T10:00:00.000Z",
      }),
    ];
    const listed = (requests: MergeRequest[]) =>
      worker.use(
        http.get("*/projects/:projectId/merge-requests", () => HttpResponse.json({ requests })),
      );
    type Screen = Awaited<ReturnType<typeof renderApp>>;
    const titles = (screen: Screen) =>
      screen
        .getByRole("table", { name: "Demandes de fusion" })
        .getByRole("rowheader")
        .elements()
        .map((cell) => cell.textContent);

    it("keeps a state, a target and words, and says them in the address", async () => {
      listed(three);
      const screen = await renderApp(LIST);
      await screen.getByRole("button", { name: "Fusionnées 1" }).click();
      await expect.poll(() => titles(screen)).toEqual(["#2 Corriger le panier"]);
      expect(screen.router.state.location.search).toEqual({ state: "merged" });

      await screen.getByRole("button", { name: "Toutes 3" }).click();
      await screen.getByRole("combobox", { name: "Cible" }).selectOptions("staging");
      await expect
        .poll(() => titles(screen))
        .toEqual(["#3 Promouvoir dev vers Staging", "#1 Essai"]);

      const bar = screen.getByRole("combobox", { name: "Chercher une demande de fusion" });
      await bar.fill("grace");
      await expect.poll(() => titles(screen)).toEqual(["#1 Essai"]);
      expect(screen.router.state.location.search).toEqual({ target: "staging", q: "grace" });

      await bar.fill("#3");
      await expect.poll(() => titles(screen)).toEqual(["#3 Promouvoir dev vers Staging"]);
    });

    it("reads a state typed in the bar, in either language, and says one it does not know", async () => {
      listed(three);
      const screen = await renderApp(LIST);
      const bar = screen.getByRole("combobox", { name: "Chercher une demande de fusion" });
      await bar.fill("state:closed");
      await userEvent.keyboard("{Enter}");
      await expect.poll(() => titles(screen)).toEqual(["#1 Essai"]);
      await expect
        .element(screen.getByRole("list", { name: "Conditions" }))
        .toMatchTextContent("état:fermée");

      await bar.fill("état:perdue");
      await userEvent.keyboard("{Enter}");
      await expect.element(screen.getByRole("alert")).toMatchTextContent(/perdue/);
    });

    it("opens on those of its address, and takes them away when nothing matches", async () => {
      listed(three);
      const screen = await renderApp(`${LIST}?state=open&target=main`);
      await expect
        .element(screen.getByText("Aucune demande ne répond à ces filtres", { exact: false }))
        .toBeVisible();
      // A branch no request goes into keeps its option, to be let go.
      await expect.element(screen.getByRole("combobox", { name: "Cible" })).toHaveValue("main");
      await screen.getByRole("button", { name: "Retirer les filtres" }).click();
      await expect.poll(() => titles(screen)).toHaveLength(3);
      expect(screen.router.state.location.search).toEqual({});
    });

    it("shows a card for each on a phone", async () => {
      await page.viewport(390, 800);
      onTestFinished(() => page.viewport(1280, 800));
      listed(three);
      const screen = await renderApp(LIST);
      const cards = screen.getByRole("list", { name: "Demandes de fusion" }).getByRole("listitem");
      await expect
        .element(cards.nth(0))
        .toMatchTextContent(/^#3 Promouvoir dev vers StagingOuvertedev → stagingouverte par Ada/);
      expect(cards.elements()).toHaveLength(3);
      expect(screen.getByRole("table").query()).toBeNull();
    });
  });

  it("says a list that could not be read, and reads it again", async () => {
    let down = true;
    worker.use(
      http.get("*/projects/:projectId/merge-requests", () =>
        down ? refused(503, "unavailable") : HttpResponse.json({ requests: [request(3)] }),
      ),
    );
    const screen = await renderApp(LIST);
    await expect
      .element(screen.getByRole("alert"))
      .toMatchTextContent(/Les demandes n'ont pas pu se lire/);
    down = false;
    await screen.getByRole("button", { name: "Réessayer" }).click();
    await expect.element(screen.getByRole("table", { name: "Demandes de fusion" })).toBeVisible();
  });

  it("says the project has no repository yet", async () => {
    const read: Repository = { ...localRepository, createdAt: null, workspace: null };
    let listed = 0;
    worker.use(
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/merge-requests", () => {
        listed += 1;
        return HttpResponse.json({ requests: [] });
      }),
    );
    const none = await renderApp(LIST);
    await expect
      .element(none.getByText("Ce projet n'a pas encore de dépôt", { exact: false }))
      .toBeVisible();
    await expect
      .element(none.getByRole("link", { name: "Créer le dépôt" }))
      .toHaveAttribute("href", "/projects/boutique/settings?tab=repository");
    expect(listed).toBe(0);
  });

  it("opens one filled as the promotion of dev, by the author of the console, then shows it", async () => {
    const sent: unknown[] = [];
    worker.use(
      http.get("*/projects/:projectId/merge-requests", () => HttpResponse.json({ requests: [] })),
      http.post("*/projects/:projectId/merge-requests", async ({ request: posted }) => {
        sent.push(await posted.json());
        return HttpResponse.json(request(3), { status: 201 });
      }),
      http.get("*/projects/:projectId/merge-requests/3", () => HttpResponse.json(request(3))),
      http.get("*/projects/:projectId/merge-requests/3/comparison", () =>
        HttpResponse.json(comparison()),
      ),
    );
    setPreferences({ author: ADA });
    const screen = await renderApp(LIST, { keepPreferences: true });
    await expect
      .element(screen.getByText("Aucune demande de fusion", { exact: false }))
      .toBeVisible();
    await screen.getByRole("button", { name: "Nouvelle demande" }).click();

    const dialog = screen.getByRole("dialog", { name: "Nouvelle demande de fusion" });
    await expect.element(dialog.getByRole("combobox", { name: "Source" })).toHaveValue("dev");
    const target = dialog.getByRole("combobox", { name: "Cible" });
    await expect.element(target).toHaveValue("staging");
    // The branch of Staging is not made yet: the merge makes it. Short in the list, which cut it
    // (test of 2026-12-15, K28), and said under the field.
    await expect
      .element(target.getByRole("option", { name: "staging (à créer)" }))
      .toBeInTheDocument();
    await expect.element(target).toHaveAccessibleDescription("La fusion crée cette branche.");
    await expect
      .element(dialog.getByRole("textbox", { name: "Titre" }))
      .toHaveValue("Promouvoir dev vers Staging");
    await expect
      .element(dialog.getByRole("textbox", { name: "Auteur" }))
      .toHaveValue("Ada Lovelace");
    await dialog.getByRole("button", { name: "Ouvrir la demande" }).click();

    await expect
      .element(screen.getByRole("heading", { name: "Promouvoir dev vers Staging #3", level: 1 }))
      .toBeVisible();
    expect(screen.router.state.location.pathname).toBe("/projects/boutique/merge-requests/3");
    expect(sent).toEqual([
      { title: "Promouvoir dev vers Staging", source: "dev", target: "staging", author: ADA },
    ]);
  });

  it("offers the title of a promotion in the language of the console", async () => {
    worker.use(
      http.get("*/projects/:projectId/merge-requests", () => HttpResponse.json({ requests: [] })),
    );
    setPreferences({ language: "en" });
    const screen = await renderApp(LIST, { keepPreferences: true });
    await screen.getByRole("button", { name: "New request" }).click();
    await expect
      .element(screen.getByRole("dialog").getByRole("textbox", { name: "Title" }))
      .toHaveValue("Promote dev to Staging");
  });

  // Opened on the promotion of dev, then changed to other branches: the request kept
  // « Promouvoir dev vers Staging » for a title (test of 2026-12-15, K28).
  it("offers the title of the branches chosen until one is typed (K28)", async () => {
    worker.use(
      http.get("*/projects/:projectId/merge-requests", () => HttpResponse.json({ requests: [] })),
    );
    const screen = await renderApp(LIST);
    await screen.getByRole("button", { name: "Nouvelle demande" }).click();
    const dialog = screen.getByRole("dialog", { name: "Nouvelle demande de fusion" });
    const title = dialog.getByRole("textbox", { name: "Titre" });
    const source = dialog.getByRole("combobox", { name: "Source" });
    await expect.element(title).toHaveValue("Promouvoir dev vers Staging");
    await source.selectOptions("feature/panier");
    await expect.element(title).toHaveValue("Fusionner feature/panier dans staging");
    await dialog.getByRole("combobox", { name: "Cible" }).selectOptions("main");
    await expect.element(title).toHaveValue("Fusionner feature/panier dans main");
    await dialog.getByRole("combobox", { name: "Cible" }).selectOptions("staging");
    await source.selectOptions("dev");
    await expect.element(title).toHaveValue("Promouvoir dev vers Staging");

    await title.fill("Livrer le panier");
    await source.selectOptions("feature/panier");
    await dialog.getByRole("combobox", { name: "Cible" }).selectOptions("main");
    await expect.element(title).toHaveValue("Livrer le panier");
  });

  it("says that a title is missing", async () => {
    worker.use(
      http.get("*/projects/:projectId/merge-requests", () => HttpResponse.json({ requests: [] })),
    );
    setPreferences({ author: ADA });
    const screen = await renderApp(LIST, { keepPreferences: true });
    await screen.getByRole("button", { name: "Nouvelle demande" }).click();
    const dialog = screen.getByRole("dialog", { name: "Nouvelle demande de fusion" });
    await dialog.getByRole("textbox", { name: "Titre" }).fill("");
    await dialog.getByRole("button", { name: "Ouvrir la demande" }).click();
    await expect.element(dialog.getByText("Donnez un titre à la demande")).toBeVisible();
  });

  it("refuses a branch into itself, and links the request that already merges the same branches", async () => {
    let posts = 0;
    worker.use(
      http.get("*/projects/:projectId/merge-requests", () =>
        HttpResponse.json({
          requests: [request(1, { title: "Livrer", source: "feature/panier", target: "main" })],
        }),
      ),
      http.post("*/projects/:projectId/merge-requests", () => {
        posts += 1;
        return refused(409, "merge_request_exists");
      }),
    );
    const screen = await renderApp(LIST);
    await screen.getByRole("button", { name: "Nouvelle demande" }).click();
    const dialog = screen.getByRole("dialog", { name: "Nouvelle demande de fusion" });
    await dialog.getByRole("combobox", { name: "Source" }).selectOptions("feature/panier");
    await dialog.getByRole("combobox", { name: "Cible" }).selectOptions("feature/panier");
    await dialog.getByRole("textbox", { name: "Titre" }).fill("Livrer le panier");
    await dialog.getByRole("textbox", { name: "Auteur" }).fill("Ada Lovelace");
    await dialog.getByRole("textbox", { name: "E-mail de l'auteur" }).fill("ada@example.com");
    await dialog.getByRole("button", { name: "Ouvrir la demande" }).click();
    await expect
      .element(dialog.getByText("La source et la cible sont deux branches différentes"))
      .toBeVisible();
    expect(posts).toBe(0);

    await dialog.getByRole("combobox", { name: "Cible" }).selectOptions("main");
    await dialog.getByRole("button", { name: "Ouvrir la demande" }).click();
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("Une demande ouverte fait déjà entrer feature/panier dans main : #1.");
    await expect
      .element(dialog.getByRole("link", { name: "#1" }))
      .toHaveAttribute("href", "/projects/boutique/merge-requests/1");
    // What the author typed is kept for the next commit or request.
    expect(getPreferences().author).toEqual(ADA);
  });

  it("says whose request it is once opening one recognized its host", async () => {
    let read: Repository = {
      ...repository,
      remote: {
        url: "https://git.example.com/equipe/boutique.git",
        tokenHint: "3f9a",
        tokenSetAt: null,
        host: null,
      },
    };
    const opened = request(12, { url: "https://git.example.com/equipe/boutique/pulls/12" });
    worker.use(
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/merge-requests", () => HttpResponse.json({ requests: [] })),
      http.post("*/projects/:projectId/merge-requests", () => {
        // Recognized on the way: a Gitea, which opens it.
        read = { ...read, remote: { ...read.remote!, host: { kind: "gitea", chosen: false } } };
        return HttpResponse.json(opened, { status: 201 });
      }),
      http.get("*/projects/:projectId/merge-requests/12", () => HttpResponse.json(opened)),
    );
    setPreferences({ author: ADA });
    const screen = await renderApp(LIST, { keepPreferences: true });
    await screen.getByRole("button", { name: "Nouvelle demande" }).click();
    await screen
      .getByRole("dialog", { name: "Nouvelle demande de fusion" })
      .getByRole("button", { name: "Ouvrir la demande" })
      .click();

    await expect
      .element(screen.getByRole("link", { name: "Ouvrir sur Gitea" }))
      .toHaveAttribute("href", opened.url!);
  });
});

describe("a merge request (ADR 0029)", () => {
  const PAGE = "/projects/boutique/merge-requests/3";

  it("shows what it brings: its commits, its files and its migrations, each in a tab", async () => {
    const reads: string[] = [];
    worker.use(
      http.get("*/projects/:projectId/repository/file", ({ request: asked }) => {
        const query = new URL(asked.url).searchParams;
        reads.push(`${query.get("path")} ${query.get("commit")}`);
        return HttpResponse.json({
          branch: "dev",
          path: query.get("path"),
          sha: "c".repeat(40),
          size: 48,
          encoding: "utf8",
          content: 'ALTER TABLE "orders" DROP COLUMN "note";\n',
        });
      }),
      http.get("*/projects/:projectId/merge-requests/3", () => HttpResponse.json(request(3))),
      http.get("*/projects/:projectId/merge-requests/3/comparison", () =>
        HttpResponse.json(comparison()),
      ),
    );
    const screen = await renderApp(PAGE);
    await expect
      .element(screen.getByRole("heading", { name: "Promouvoir dev vers Staging #3", level: 1 }))
      .toBeVisible();
    await expect
      .element(
        screen.getByText(
          "La cible n'existe pas encore : la fusion la crée au dernier commit de la source.",
        ),
      )
      .toBeVisible();

    const commits = screen.getByRole("tab", { name: "Commits 2" });
    await expect.element(commits).toHaveAttribute("aria-selected", "true");
    const panel = screen.getByRole("tabpanel");
    await expect.element(panel.getByText("feat: les commandes")).toBeVisible();
    await expect.element(panel.getByText("aa11bb2")).toBeVisible();

    await screen.getByRole("tab", { name: "Fichiers 3" }).click();
    await expect.poll(() => screen.router.state.location.search).toEqual({ tab: "files" });
    await expect
      .element(screen.getByRole("tabpanel").getByRole("link", { name: "apps/api/src/orders.ts" }))
      .toHaveAttribute(
        "href",
        "/projects/boutique/editor?branch=dev&path=apps%2Fapi%2Fsrc%2Forders.ts",
      );
    await expect
      .element(screen.getByRole("tabpanel").getByRole("listitem").filter({ hasText: "old.ts" }))
      .toHaveTextContent("Supprimé apps/api/src/old.ts Changements de apps/api/src/old.ts");
    expect(
      screen.getByRole("tabpanel").getByRole("link", { name: "apps/api/src/old.ts" }).query(),
    ).toBeNull();

    await screen.getByRole("tab", { name: "Migrations 2" }).click();
    const migrations = screen.getByRole("tabpanel");
    await expect.element(migrations.getByText("orders.note", { exact: true })).toBeVisible();
    await expect
      .element(migrations.getByText(": supprimée, avec ses valeurs", { exact: false }))
      .toBeVisible();
    await expect
      .element(migrations.getByText("Trop grande pour être lue : ouvrez-la avant de fusionner."))
      .toBeVisible();
    // Its statements, read at the head of the source: what is read before promoting (test of
    // 2026-12-15, K30). Not of the one too large to be read.
    await expect
      .element(migrations.getByText('ALTER TABLE "orders" DROP COLUMN "note";'))
      .toBeVisible();
    expect(reads).toEqual([
      `packages/db/migrations/20261215080000_orders/migration.sql ${DEV_HEAD}`,
    ]);
  });

  // A merged request had no tab left: what went to Staging could not be read (test of 2026-12-15,
  // K28).
  it("shows what a merged request brought, its files open on the target (K28)", async () => {
    const merged = request(3, {
      state: "merged",
      mergedAt: "2026-12-15T09:00:00.000Z",
      merge: { by: ADA, commit: DEV_HEAD, method: "created" },
    });
    worker.use(
      http.get("*/projects/:projectId/merge-requests/3", () => HttpResponse.json(merged)),
      http.get("*/projects/:projectId/merge-requests/3/comparison", () =>
        HttpResponse.json(comparison()),
      ),
    );
    // The tab of the checks was the one open: those of a source still to merge.
    const screen = await renderApp(`${PAGE}?tab=checks`);
    const tabs = screen.getByRole("tablist", { name: "Ce que la fusion a apporté" });
    await expect
      .element(tabs.getByRole("tab", { name: "Commits 2" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByText("feat: les commandes")).toBeVisible();
    expect(tabs.getByRole("tab", { name: "Vérifications" }).query()).toBeNull();
    expect(screen.getByRole("button", { name: "Fusionner" }).query()).toBeNull();

    await tabs.getByRole("tab", { name: "Fichiers 3" }).click();
    const link = screen.getByRole("link", { name: "apps/api/src/orders.ts" });
    await expect.element(link).toBeVisible();
    expect(new URL(link.element().getAttribute("href")!, location.origin).search).toContain(
      "branch=staging",
    );
    await tabs.getByRole("tab", { name: "Migrations 2" }).click();
    await expect.element(screen.getByText("orders.note")).toBeVisible();
  });

  it("offers to delete the branch a request merged, never an environment's (K32)", async () => {
    const merged = (source: string, target: string) =>
      request(3, {
        source,
        target,
        state: "merged",
        mergedAt: "2026-12-15T09:00:00.000Z",
        merge: { by: ADA, commit: DEV_HEAD, method: "fast_forward" },
      });
    let shown = merged("feature/panier", "dev");
    const sent: unknown[] = [];
    let branches = repository.workspace!.branches;
    worker.use(
      http.get("*/projects/:projectId/repository", () =>
        HttpResponse.json({ ...repository, workspace: { defaultBranch: "main", branches } }),
      ),
      http.get("*/projects/:projectId/merge-requests/3", () => HttpResponse.json(shown)),
      http.get("*/projects/:projectId/merge-requests/3/comparison", () =>
        HttpResponse.json(comparison()),
      ),
      http.get("*/projects/:projectId/repository/branches/deletion", () =>
        HttpResponse.json({
          branch: "feature/panier",
          head: FEATURE_HEAD,
          commits: { total: 0, items: [] },
          drafts: 0,
          requests: [],
        }),
      ),
      http.post("*/projects/:projectId/repository/branches/delete", async ({ request: asked }) => {
        sent.push(await asked.json());
        branches = branches.filter((branch) => branch.name !== "feature/panier");
        return HttpResponse.json({ name: "feature/panier", head: FEATURE_HEAD, pushed: false });
      }),
    );
    const screen = await renderApp(PAGE);
    const button = screen.getByRole("button", { name: "Supprimer la branche feature/panier" });
    await button.click();
    const dialog = screen.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "Supprimer la branche" }).click();
    // The dialog hides what is behind it: gone first, then nothing is offered any more.
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(button).not.toBeInTheDocument();
    expect(sent).toEqual([{ name: "feature/panier", expected: FEATURE_HEAD, unmerged: false }]);
    await screen.unmount();

    shown = merged("dev", "staging");
    const ofDev = await renderApp(PAGE);
    await expect.element(ofDev.getByText("feat: les commandes")).toBeVisible();
    expect(ofDev.getByRole("button", { name: /^Supprimer la branche/ }).query()).toBeNull();
  });

  it("says why what a merged request brought cannot be read any more (K28)", async () => {
    const merged = request(3, {
      state: "merged",
      mergedAt: "2026-12-15T09:00:00.000Z",
      merge: { by: ADA, commit: DEV_HEAD, method: "fast_forward" },
    });
    let problem = "merge_not_kept";
    worker.use(
      http.get("*/projects/:projectId/merge-requests/3", () => HttpResponse.json(merged)),
      http.get("*/projects/:projectId/merge-requests/3/comparison", () =>
        refused(problem === "not_found" ? 404 : 409, problem),
      ),
    );
    const before = await renderApp(PAGE);
    await expect
      .element(
        before.getByText(
          "Cette demande a été fusionnée avant que l'outil ne garde ce qu'une fusion apporte.",
        ),
      )
      .toBeVisible();
    await before.unmount();

    problem = "not_found";
    const rewritten = await renderApp(PAGE);
    await expect
      .element(
        rewritten.getByText(
          "Les commits de cette fusion ne sont plus dans le dépôt : son historique a été réécrit.",
        ),
      )
      .toBeVisible();
  });

  it("merges into Staging once its name is typed, recalling the migrations that touch its rows", async () => {
    const sent: unknown[] = [];
    let read = request(3);
    worker.use(
      http.get("*/projects/:projectId/merge-requests/3", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/merge-requests/3/comparison", () =>
        HttpResponse.json(
          read.state === "open" ? comparison() : comparison({ state: "up_to_date" }),
        ),
      ),
      http.post("*/projects/:projectId/merge-requests/3/merge", async ({ request: posted }) => {
        sent.push(await posted.json());
        read = request(3, {
          state: "merged",
          mergedAt: "2026-12-15T09:00:00.000Z",
          merge: { by: ADA, commit: DEV_HEAD, method: "created" },
        });
        return HttpResponse.json(read);
      }),
    );
    setPreferences({ author: ADA });
    const screen = await renderApp(PAGE, { keepPreferences: true });
    await screen.getByRole("button", { name: "Fusionner", exact: true }).click();

    const dialog = screen.getByRole("alertdialog", { name: "Fusionner dev dans staging ?" });
    await expect.element(dialog).toMatchTextContent(/orders\.note : supprimée, avec ses valeurs/);
    const confirm = dialog.getByRole("button", { name: "Fusionner", exact: true });
    await expect.element(confirm).toBeDisabled();
    await dialog.getByRole("textbox", { name: /tapez le nom de l'environnement/ }).fill("staging");
    await expect.element(confirm).toBeDisabled();
    await dialog.getByRole("textbox", { name: /tapez le nom de l'environnement/ }).fill("Staging");
    await confirm.click();

    await expect.element(screen.getByText("Fusionnée", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByText(/^Fusionnée par Ada Lovelace/))
      .toMatchTextContent(/la branche staging a été créée à son commit · aa11bb2/);
    expect(screen.getByRole("button", { name: "Fusionner", exact: true }).query()).toBeNull();
    expect(sent).toEqual([{ expected: { source: DEV_HEAD, target: null }, author: ADA }]);
  });

  // Merged into production without a word: the editor said it of the same deletion (test of
  // 2026-12-16, eighth pass).
  it("names the applications the merge takes away from the target, deleted or moved", async () => {
    const [application] = project.applications;
    const { name, slug } = application!;
    let files: BranchComparison["files"]["items"] = [
      { path: `apps/${slug}/package.json`, status: "deleted" },
    ];
    worker.use(
      http.get("*/projects/:projectId/merge-requests/3", () => HttpResponse.json(request(3))),
      http.get("*/projects/:projectId/merge-requests/3/comparison", () =>
        HttpResponse.json(comparison({ files: { total: files.length, items: files } })),
      ),
    );
    const opened = async () => {
      const screen = await renderApp(PAGE);
      await screen.getByRole("button", { name: "Fusionner", exact: true }).click();
      return { screen, dialog: screen.getByRole("alertdialog", { name: /^Fusionner dev/ }) };
    };
    const said = new RegExp(`La fusion retire apps/${slug}/package\\.json.*l'application ${name}`);

    const first = await opened();
    await expect.element(first.dialog).toMatchTextContent(said);
    await first.screen.unmount();

    files = [
      { path: "apps/elsewhere/package.json", status: "renamed", from: `apps/${slug}/package.json` },
    ];
    const second = await opened();
    await expect.element(second.dialog).toMatchTextContent(said);
    await second.screen.unmount();

    // Changed only, as a new dependency does: nothing goes.
    files = [{ path: `apps/${slug}/package.json`, status: "modified" }];
    const third = await opened();
    await expect.element(third.dialog).toMatchTextContent(/dans staging/);
    await expect.element(third.dialog).not.toMatchTextContent(/La fusion retire/);
  });

  it("reads the branches again when one moved, and merges a branch of no environment on a plain yes", async () => {
    let compared = 0;
    let merges = 0;
    worker.use(
      http.get("*/projects/:projectId/merge-requests/4", () =>
        HttpResponse.json(
          request(4, { title: "Le panier", source: "feature/panier", target: "dev" }),
        ),
      ),
      http.get("*/projects/:projectId/merge-requests/4/comparison", () => {
        compared += 1;
        return HttpResponse.json(
          comparison({
            source: { name: "feature/panier", head: FEATURE_HEAD },
            target: { name: "dev", head: DEV_HEAD },
            base: MAIN_HEAD,
            state: "merge",
            migrations: [],
          }),
        );
      }),
      http.post("*/projects/:projectId/merge-requests/4/merge", () => {
        merges += 1;
        return merges === 1
          ? refused(409, "branch_moved")
          : HttpResponse.json(
              request(4, {
                title: "Le panier",
                source: "feature/panier",
                target: "dev",
                state: "merged",
                mergedAt: "2026-12-15T09:00:00.000Z",
                merge: {
                  by: ADA,
                  commit: "cc11dd22ee33ff44aa55bb66cc77dd88ee99ff00",
                  method: "merge_commit",
                },
              }),
            );
      }),
    );
    setPreferences({ author: ADA });
    const screen = await renderApp("/projects/boutique/merge-requests/4", {
      keepPreferences: true,
    });
    await expect
      .element(screen.getByText("Un commit de fusion réunit les deux branches", { exact: false }))
      .toBeVisible();
    await screen.getByRole("button", { name: "Fusionner", exact: true }).click();
    const dialog = screen.getByRole("dialog", { name: "Fusionner feature/panier dans dev ?" });
    expect(dialog.getByRole("textbox", { name: /tapez le nom/ }).query()).toBeNull();
    await dialog.getByRole("button", { name: "Fusionner", exact: true }).click();
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        "Une des branches a changé depuis la lecture : la page les a relues, vérifiez avant de fusionner de nouveau.",
      );
    await expect.poll(() => compared).toBe(2);

    await dialog.getByRole("button", { name: "Fusionner", exact: true }).click();
    await expect
      .element(screen.getByText(/^Fusionnée par Ada Lovelace/))
      .toMatchTextContent(/un commit de fusion · cc11dd2/);
  });

  it("reads the branches again once the tool committed the migration of the source, and says it meanwhile (M1)", async () => {
    const AFTER_HEAD = "ee11ff22aa33bb44cc55dd66ee77ff88aa99bb00";
    const LAST_HEAD = "ff11aa22bb33cc44dd55ee66ff77aa88bb99cc00";
    const migration = "packages/db/migrations/20261216080000_tool/migration.sql";
    const job = (kind: Job["kind"], more: Partial<Job>): Job => ({
      id: `0198f0b2-0000-7000-8000-0000000000${kind === "checks" ? "f1" : "f2"}`,
      kind,
      branch: "tool-update",
      commit: null,
      status: "queued",
      createdAt: "2026-12-16T08:00:00.000Z",
      startedAt: null,
      endedAt: null,
      steps: [],
      ...more,
    });
    // The request opens on the commit of the update; its migration is being written.
    let head = FEATURE_HEAD;
    let jobs = [job("checks", {}), job("migrations", { status: "running" })];
    const merged: unknown[] = [];
    worker.use(
      http.get("*/projects/:projectId/repository", () =>
        HttpResponse.json({
          ...repository,
          workspace: {
            defaultBranch: "main",
            branches: [
              { name: "dev", head: DEV_HEAD },
              { name: "tool-update", head },
            ],
          },
        }),
      ),
      http.get("*/projects/:projectId/repository/jobs", () => HttpResponse.json({ jobs })),
      http.get("*/projects/:projectId/merge-requests/4", () =>
        HttpResponse.json(request(4, { source: "tool-update", target: "dev" })),
      ),
      http.get("*/projects/:projectId/merge-requests/4/comparison", () =>
        HttpResponse.json(
          comparison({
            source: { name: "tool-update", head },
            target: { name: "dev", head: DEV_HEAD },
            base: DEV_HEAD,
            state: "fast_forward",
            migrations: head === FEATURE_HEAD ? [] : [{ path: migration, warnings: [] }],
            ...(head === FEATURE_HEAD && { unwritten: "writing" }),
          }),
        ),
      ),
      http.post("*/projects/:projectId/merge-requests/4/merge", async ({ request: posted }) => {
        merged.push(await posted.json());
        return refused(409, "remote_refused");
      }),
    );
    setPreferences({ author: ADA });
    const screen = await renderApp("/projects/boutique/merge-requests/4", {
      keepPreferences: true,
    });
    const writing = screen.getByText(
      "L'outil met à jour les migrations de tool-update : la fusion attend qu'il ait fini, et la page se relira toute seule.",
    );
    await expect.element(writing).toBeVisible();
    await expect.element(screen.getByRole("tab", { name: "Migrations 0" })).toBeVisible();
    const merge = screen.getByRole("button", { name: "Fusionner", exact: true });
    await expect.element(merge).toBeDisabled();

    head = AFTER_HEAD;
    jobs = [
      job("checks", { status: "running", commit: AFTER_HEAD }),
      job("migrations", { status: "passed", commit: FEATURE_HEAD }),
    ];

    await expect
      .element(screen.getByRole("tab", { name: "Migrations 1" }), { timeout: 8000 })
      .toBeVisible();
    await expect.element(writing).not.toBeInTheDocument();

    // Moved again where the merge is confirmed: said there, and it takes what is read now.
    await merge.click();
    const dialog = screen.getByRole("dialog", { name: "Fusionner tool-update dans dev ?" });
    await expect.element(dialog).toBeVisible();
    expect(dialog.getByRole("alert").query()).toBeNull();
    head = LAST_HEAD;
    jobs = [job("checks", { status: "running", commit: LAST_HEAD })];
    await expect
      .element(dialog.getByRole("alert"), { timeout: 8000 })
      .toHaveTextContent(
        "Une des branches vient de changer : la page les a relues, vérifiez avant de fusionner.",
      );
    await dialog.getByRole("button", { name: "Fusionner", exact: true }).click();
    await expect.element(dialog.getByRole("alert")).toMatchTextContent(/refusé/);
    expect(merged).toEqual([{ expected: { source: LAST_HEAD, target: DEV_HEAD }, author: ADA }]);
    await dialog.getByRole("button", { name: "Retour" }).click();

    await screen.getByRole("tab", { name: "Vérifications" }).click();
    await expect.element(screen.getByText(/^Vérification de ff11aa2 en cours/)).toBeVisible();
  });

  it("holds a promotion whose migration could not be written, and says where to write it (N1)", async () => {
    // The job that writes it ends while the page is open: no branch moves.
    let failed = false;
    worker.use(
      http.get("*/projects/:projectId/repository/jobs", () =>
        HttpResponse.json({
          jobs: [
            {
              id: "0198f0b2-0000-7000-8000-0000000000f3",
              kind: "migrations",
              branch: "dev",
              commit: DEV_HEAD,
              status: failed ? "failed" : "running",
              createdAt: "2026-12-16T08:00:00.000Z",
              startedAt: "2026-12-16T08:00:00.000Z",
              endedAt: failed ? "2026-12-16T08:00:10.000Z" : null,
              steps: [],
            } satisfies Job,
          ],
        }),
      ),
      http.get("*/projects/:projectId/merge-requests/3", () => HttpResponse.json(request(3))),
      http.get("*/projects/:projectId/merge-requests/3/comparison", () =>
        HttpResponse.json(comparison({ unwritten: failed ? "failed" : "writing" })),
      ),
    );
    const screen = await renderApp(PAGE);
    await expect
      .element(screen.getByText("L'outil met à jour les migrations de dev", { exact: false }))
      .toBeVisible();
    failed = true;

    await expect
      .element(screen.getByText("Il manque une migration", { exact: false }), { timeout: 8000 })
      .toHaveTextContent(
        "Il manque une migration : sur dev, celle du dernier changement de tables n'a pas pu s'écrire. Une fois fusionné, le code lirait ce que la base de la branche staging n'a pas. Staging est protégé : la fusion attend cette migration.",
      );
    await expect
      .element(screen.getByRole("link", { name: "Écrire la migration dans l'éditeur, sur dev" }))
      .toHaveAttribute("href", "/projects/boutique/editor?branch=dev&migration=true");
    await expect
      .element(screen.getByRole("button", { name: "Fusionner", exact: true }))
      .toBeDisabled();
  });

  it("stops waiting once the migration is written, whichever of the jobs and the comparison is read first (N1)", async () => {
    let reads = 0;
    worker.use(
      // Over already when they are read.
      http.get("*/projects/:projectId/repository/jobs", () => HttpResponse.json({ jobs: [] })),
      http.get("*/projects/:projectId/merge-requests/3", () => HttpResponse.json(request(3))),
      http.get("*/projects/:projectId/merge-requests/3/comparison", () => {
        reads += 1;
        return HttpResponse.json(comparison(reads < 3 ? { unwritten: "writing" } : {}));
      }),
    );
    const screen = await renderApp(PAGE);
    const merge = screen.getByRole("button", { name: "Fusionner", exact: true });
    await expect.element(merge).toBeDisabled();

    await expect.element(merge, { timeout: 8000 }).toBeEnabled();
  });

  // The dialog went away without a word, as after a merge (test of 2026-12-16, O2).
  it("keeps the dialog open on a commit that comes meanwhile, and says what the merge waits for (O2)", async () => {
    const WRITTEN = "ee11ff22aa33bb44cc55dd66ee77ff88aa99bb00";
    const merged: unknown[] = [];
    let now = comparison();
    worker.use(
      // Over already when they are read: the comparison alone says what it waits for.
      http.get("*/projects/:projectId/repository/jobs", () => HttpResponse.json({ jobs: [] })),
      http.get("*/projects/:projectId/merge-requests/3", () => HttpResponse.json(request(3))),
      http.get("*/projects/:projectId/merge-requests/3/comparison", () => HttpResponse.json(now)),
      http.post("*/projects/:projectId/merge-requests/3/merge", async ({ request: posted }) => {
        merged.push(((await posted.json()) as { expected: unknown }).expected);
        if (merged.length > 1) return HttpResponse.json(request(3, { state: "merged" }));
        now = comparison({ source: { name: "dev", head: MAIN_HEAD }, unwritten: "writing" });
        return refused(409, "migration_writing");
      }),
    );
    setPreferences({ author: ADA });
    const screen = await renderApp(PAGE, { keepPreferences: true });
    await screen.getByRole("button", { name: "Fusionner", exact: true }).click();
    const dialog = screen.getByRole("alertdialog", { name: "Fusionner dev dans staging ?" });
    await dialog.getByRole("textbox", { name: /tapez le nom de l'environnement/ }).fill("Staging");
    const confirm = dialog.getByRole("button", { name: "Fusionner", exact: true });
    await confirm.click();

    await expect
      .element(dialog.getByRole("status"))
      .toHaveTextContent(
        "L'outil met à jour les migrations de dev : la fusion attend qu'il ait fini, et la page se relira toute seule.",
      );
    await expect.element(confirm).toBeDisabled();

    now = comparison({ source: { name: "dev", head: WRITTEN } });
    await expect.element(confirm, { timeout: 8000 }).toBeEnabled();
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        "Une des branches vient de changer : la page les a relues, vérifiez avant de fusionner.",
      );
    await confirm.click();

    await expect.element(dialog).not.toBeInTheDocument();
    expect(merged).toEqual([
      { source: DEV_HEAD, target: null },
      { source: WRITTEN, target: null },
    ]);
  });

  it("keeps the dialog open on what can no longer be merged, and says why (O2)", async () => {
    let now = comparison();
    worker.use(
      http.get("*/projects/:projectId/merge-requests/3", () => HttpResponse.json(request(3))),
      http.get("*/projects/:projectId/merge-requests/3/comparison", () => HttpResponse.json(now)),
      http.post("*/projects/:projectId/merge-requests/3/merge", () => {
        now = comparison({ state: "conflicts", conflicts: ["README.md"] });
        return refused(409, "merge_conflict");
      }),
    );
    setPreferences({ author: ADA });
    const screen = await renderApp(PAGE, { keepPreferences: true });
    const merge = screen.getByRole("button", { name: "Fusionner", exact: true });
    await merge.click();
    const dialog = screen.getByRole("alertdialog", { name: "Fusionner dev dans staging ?" });
    await dialog.getByRole("textbox", { name: /tapez le nom de l'environnement/ }).fill("Staging");
    const confirm = dialog.getByRole("button", { name: "Fusionner", exact: true });
    await confirm.click();

    await expect.element(dialog.getByText(/réglez leurs conflits ici/)).toBeVisible();
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("Des fichiers changent des deux côtés : la fusion n'a rien écrit.");
    await expect.element(confirm).toBeDisabled();
    await dialog.getByRole("button", { name: "Retour" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(merge).toBeDisabled();
  });

  it("lets it merge into a branch no protected environment runs, saying it where it is confirmed (N1)", async () => {
    worker.use(
      http.get("*/projects/:projectId/merge-requests/4", () =>
        HttpResponse.json(request(4, { source: "feature/panier", target: "dev" })),
      ),
      http.get("*/projects/:projectId/merge-requests/4/comparison", () =>
        HttpResponse.json(
          comparison({
            source: { name: "feature/panier", head: FEATURE_HEAD },
            target: { name: "dev", head: DEV_HEAD },
            state: "merge",
            migrations: [],
            unwritten: "failed",
          }),
        ),
      ),
      http.post("*/projects/:projectId/merge-requests/4/merge", () =>
        refused(409, "migration_unwritten"),
      ),
    );
    setPreferences({ author: ADA });
    const screen = await renderApp("/projects/boutique/merge-requests/4", {
      keepPreferences: true,
    });
    await screen.getByRole("button", { name: "Fusionner", exact: true }).click();
    const dialog = screen.getByRole("dialog", { name: "Fusionner feature/panier dans dev ?" });
    await expect
      .element(dialog.getByText("Il manque une migration", { exact: false }))
      .toHaveTextContent(
        "Il manque une migration : sur feature/panier, celle du dernier changement de tables n'a pas pu s'écrire. Une fois fusionné, le code lirait ce que la base de la branche dev n'a pas.",
      );
    await dialog.getByRole("button", { name: "Fusionner", exact: true }).click();
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        "La migration du dernier changement de tables manque encore : écrivez-la dans l'éditeur, puis recommencez.",
      );
  });

  it("cannot merge a conflict or what the target already has, and closes", async () => {
    let state: BranchComparison["state"] = "conflicts";
    let read = request(3);
    worker.use(
      http.get("*/projects/:projectId/merge-requests/3", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/merge-requests/3/comparison", () =>
        HttpResponse.json(
          comparison({
            target: { name: "staging", head: MAIN_HEAD },
            base: MAIN_HEAD,
            state,
            conflicts: state === "conflicts" ? ["apps/api/src/orders.ts"] : [],
          }),
        ),
      ),
      http.post("*/projects/:projectId/merge-requests/3/close", () => {
        read = request(3, { state: "closed", closedAt: "2026-12-15T09:00:00.000Z" });
        return HttpResponse.json(read);
      }),
    );
    const screen = await renderApp(PAGE);
    await expect
      .element(screen.getByText("Des fichiers changent des deux côtés", { exact: false }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("list", { name: "Fichiers en conflit" }))
      .toHaveTextContent("apps/api/src/orders.ts");
    await expect
      .element(screen.getByRole("button", { name: "Fusionner", exact: true }))
      .toBeDisabled();
    await screen.unmount();

    state = "up_to_date";
    const again = await renderApp(PAGE);
    await expect
      .element(again.getByText("La cible a déjà tout ce que la source apporte : rien à fusionner."))
      .toBeVisible();
    await expect
      .element(again.getByRole("button", { name: "Fusionner", exact: true }))
      .toBeDisabled();

    await again.getByRole("button", { name: "Fermer", exact: true }).click();
    await again
      .getByRole("dialog", { name: "Fermer la demande #3 ?" })
      .getByRole("button", { name: "Fermer la demande" })
      .click();
    await expect.element(again.getByText("Fermée", { exact: true })).toBeVisible();
    expect(again.getByRole("button", { name: "Fermer", exact: true }).query()).toBeNull();
  });

  it("warns of a migration that will not apply once merged, and lets it merge all the same (K29)", async () => {
    const ours = "packages/db/migrations/20261215080000_orders/migration.sql";
    let unwritten: BranchComparison["unwritten"];
    let answer: () => Response = () =>
      HttpResponse.json({
        state: "failed",
        on: "target",
        path: ours,
        message: 'column "note" of relation "customers" already exists',
      });
    worker.use(
      http.get("*/projects/:projectId/merge-requests/3", () => HttpResponse.json(request(3))),
      http.get("*/projects/:projectId/merge-requests/3/comparison", () =>
        HttpResponse.json(comparison({ unwritten })),
      ),
      http.get("*/projects/:projectId/merge-requests/3/migration-check", () => answer()),
    );
    const failing = await renderApp(PAGE);
    const text = new RegExp(
      `^La migration ${ours} ne s'appliquera pas à la base de la branche staging : « column "note" of relation "customers" already exists »\\.`,
    );
    const warning = failing.getByText(text);
    await expect.element(warning).toBeVisible();
    // Said again before the merge, which it does not forbid.
    await failing.getByRole("button", { name: "Fusionner", exact: true }).click();
    const dialog = failing.getByRole("alertdialog");
    await expect.element(dialog.getByText(text)).toBeVisible();
    await dialog.getByRole("textbox", { name: /tapez le nom de l'environnement/ }).fill("Staging");
    await expect
      .element(dialog.getByRole("button", { name: "Fusionner", exact: true }))
      .toBeEnabled();
    await failing.unmount();

    answer = () =>
      HttpResponse.json({ state: "failed", on: "new", path: ours, message: "no such column" });
    const fresh = await renderApp(PAGE);
    await expect
      .element(
        fresh.getByText(/s'applique à la base de la branche staging, mais pas à une base neuve/),
      )
      .toBeVisible();
    await fresh.unmount();

    answer = () => HttpResponse.json({ state: "passed" });
    const passing = await renderApp(`${PAGE}?tab=migrations`);
    await expect
      .element(
        passing.getByText(
          "Rejouées sur une base vide après celles de staging, elles s'appliquent toutes.",
        ),
      )
      .toBeVisible();
    await passing.unmount();

    // Not « toutes », under the sentence that says one is missing (test of 2026-12-16).
    unwritten = "failed";
    const lacking = await renderApp(`${PAGE}?tab=migrations`);
    await expect
      .element(
        lacking.getByText(
          "Rejouées sur une base vide après celles de staging, celles-ci s'appliquent toutes. Il en manque une : sur dev, celle du dernier changement de tables n'a pas pu s'écrire.",
        ),
      )
      .toBeVisible();
    await lacking.unmount();
    unwritten = undefined;

    answer = () =>
      HttpResponse.json({ state: "unknown", path: ours, message: "It could not be read" });
    const unknown = await renderApp(`${PAGE}?tab=migrations`);
    await expect
      .element(unknown.getByText(/^Elles n'ont pas pu être vérifiées : le rejeu s'arrête à/))
      .toBeVisible();
    await unknown.unmount();

    answer = () => refused(503, "dev_unavailable");
    const unchecked = await renderApp(`${PAGE}?tab=migrations`);
    await expect
      .element(unchecked.getByText(/^Elles n'ont pas pu être vérifiées\. Le serveur d'exécution/))
      .toBeVisible();
  });

  it("asks no check of migrations when the merge brings none, or cannot be made (K29)", async () => {
    let asked = 0;
    let compared = comparison({ migrations: [] });
    worker.use(
      http.get("*/projects/:projectId/merge-requests/3", () => HttpResponse.json(request(3))),
      http.get("*/projects/:projectId/merge-requests/3/comparison", () =>
        HttpResponse.json(compared),
      ),
      http.get("*/projects/:projectId/merge-requests/3/migration-check", () => {
        asked += 1;
        return HttpResponse.json({ state: "none" });
      }),
    );
    const none = await renderApp(`${PAGE}?tab=migrations`);
    await expect.element(none.getByText("Aucune migration que la cible n'ait pas.")).toBeVisible();
    await none.unmount();
    compared = comparison({ state: "conflicts", conflicts: ["README.md"] });
    const conflict = await renderApp(`${PAGE}?tab=migrations`);
    await expect.element(conflict.getByText("orders.note")).toBeVisible();
    expect(asked).toBe(0);
  });

  describe("settling conflicts (K27)", () => {
    const ORDERS = "apps/api/src/orders.ts";
    const OLD = "apps/api/src/old.ts";
    const LOGO = "apps/web/public/logo.png";
    const TEXTS: Record<string, Omit<MergeConflict, "path">> = {
      [ORDERS]: {
        base: "export const rate = 1;\n",
        source: "export const rate = 2;\n",
        target: "export const rate = 3;\n",
        merged:
          "// Orders.\n<<<<<<< dev\nexport const rate = 2;\n=======\nexport const rate = 3;\n>>>>>>> staging\n",
      },
      [OLD]: { base: "old\n", source: "old, kept\n", target: null, merged: null },
      [LOGO]: { base: null, source: null, target: null, merged: null },
    };
    const inConflict = (more: Partial<MergeConflicts> = {}): MergeConflicts => ({
      source: { name: "dev", head: DEV_HEAD },
      target: { name: "staging", head: MAIN_HEAD },
      files: [
        {
          path: ORDERS,
          base: "text",
          source: "text",
          target: "text",
          settles: true,
          revision: "1",
        },
        { path: OLD, base: "text", source: "text", target: "absent", settles: true, revision: "1" },
        {
          path: LOGO,
          base: "binary",
          source: "binary",
          target: "binary",
          settles: true,
          revision: "1",
        },
      ],
      ...more,
    });

    /** The page of a request in conflict, until it is settled; what was sent to settle it. */
    function serve(found: () => MergeConflicts, answer?: () => Response | undefined) {
      let settled = false;
      const sent: unknown[] = [];
      worker.use(
        http.get("*/projects/:projectId/merge-requests/3", () => HttpResponse.json(request(3))),
        http.get("*/projects/:projectId/merge-requests/3/comparison", () =>
          HttpResponse.json(
            comparison({
              target: { name: "staging", head: MAIN_HEAD },
              base: MAIN_HEAD,
              state: settled ? "fast_forward" : "conflicts",
              conflicts: settled ? [] : found().files.map((file) => file.path),
            }),
          ),
        ),
        http.get("*/projects/:projectId/merge-requests/3/conflicts", () =>
          HttpResponse.json(found()),
        ),
        http.get("*/projects/:projectId/merge-requests/3/conflicts/file", ({ request: asked }) => {
          const path = new URL(asked.url).searchParams.get("path")!;
          return HttpResponse.json({ path, ...TEXTS[path]! });
        }),
        http.post(
          "*/projects/:projectId/merge-requests/3/conflicts",
          async ({ request: asked }) => {
            sent.push(await asked.json());
            const refusal = answer?.();
            if (refusal) return refusal;
            settled = true;
            return HttpResponse.json({ branch: "dev", commit: FEATURE_HEAD }, { status: 201 });
          },
        ),
      );
      return sent;
    }

    it("shows both versions of each file, keeps one or a text written, and saves them on the source", async () => {
      const sent = serve(() => inConflict());
      setPreferences({ author: ADA });
      const screen = await renderApp(PAGE, { keepPreferences: true });
      await screen.getByRole("button", { name: "Régler les conflits" }).click();
      const dialog = screen.getByRole("dialog", {
        name: "Régler les conflits entre dev et staging",
      });
      const files = dialog.getByRole("list", { name: "Conflits à régler" });
      await expect.element(files).toMatchTextContent(/Supprimé par staging, modifié par dev/);
      const save = dialog.getByRole("button", { name: "Enregistrer sur dev" });
      await expect.element(save).toBeDisabled();

      // The two versions, each from the commit the branches come from.
      await expect
        .element(dialog.getByRole("region", { name: "dev (la source)" }))
        .toMatchTextContent(/export const rate = 2;/);
      await expect
        .element(dialog.getByRole("region", { name: "staging (la cible)" }))
        .toMatchTextContent(/export const rate = 3;/);

      // Written by hand: not settled while git's marks are in it.
      await dialog.getByRole("button", { name: "Écrire le texte" }).click();
      const editor = dialog.getByRole("textbox", { name: ORDERS });
      await expect.element(editor).toMatchTextContent(/<<<<<<< dev/);
      await expect.element(files).toMatchTextContent(/Marques à retirer/);
      // Opened on the conflict, not at the top of the file (test of 2026-12-15).
      await userEvent.keyboard("ici ");
      await expect.element(editor).toMatchTextContent(/ici <<<<<<< dev/);
      await editor.click();
      await userEvent.keyboard("{Control>}a{/Control}export const rate = 5;");
      await expect.element(files).toMatchTextContent(/Texte écrit/);
      // Another version looked at: the text is there to come back to.
      await dialog.getByRole("button", { name: "Garder staging" }).click();
      await expect.element(files).toMatchTextContent(/Comme staging/);
      await dialog.getByRole("button", { name: "Écrire le texte" }).click();
      await expect.element(editor).toMatchTextContent(/export const rate = 5;/);

      await files.getByRole("button", { name: /^old\.ts/ }).click();
      await expect.element(dialog.getByText("Ce fichier y est supprimé.")).toBeVisible();
      await dialog.getByRole("button", { name: "Supprimer, comme staging" }).click();
      await expect.element(files).toMatchTextContent(/Supprimé, comme staging/);

      await files.getByRole("button", { name: /^logo\.png/ }).click();
      await expect
        .element(
          dialog.getByText("Fichier binaire, ou trop gros : il ne se montre pas ici.").first(),
        )
        .toBeVisible();
      expect(dialog.getByRole("button", { name: "Écrire le texte" }).query()).toBeNull();
      await expect.element(dialog.getByText("Réglés : 2 sur 3")).toBeVisible();
      // Closed by mistake: the choices are there when it opens again.
      await dialog.getByRole("button", { name: "Fermer" }).click();
      await screen.getByRole("button", { name: "Régler les conflits" }).click();
      await expect.element(dialog.getByText("Réglés : 2 sur 3")).toBeVisible();
      await files.getByRole("button", { name: /^logo\.png/ }).click();
      await dialog.getByRole("button", { name: "Garder dev" }).click();
      await save.click();

      await expect
        .element(screen.getByRole("button", { name: "Fusionner", exact: true }))
        .toBeEnabled();
      expect(screen.getByRole("button", { name: "Régler les conflits" }).query()).toBeNull();
      expect(sent).toEqual([
        {
          expected: { source: DEV_HEAD, target: MAIN_HEAD },
          author: ADA,
          files: [
            { path: ORDERS, content: "export const rate = 5;" },
            { path: OLD, keep: "target" },
            { path: LOGO, keep: "source" },
          ],
        },
      ]);
    });

    it("keeps the choices of the files that stayed the same when a branch moves, and asks the others again", async () => {
      let moved = false;
      const [orders, old] = inConflict().files;
      serve(
        () => inConflict({ files: [{ ...orders!, revision: moved ? "2" : "1" }, old!] }),
        () => {
          if (moved) return undefined;
          moved = true;
          return refused(409, "branch_moved");
        },
      );
      setPreferences({ author: ADA });
      const screen = await renderApp(PAGE, { keepPreferences: true });
      await screen.getByRole("button", { name: "Régler les conflits" }).click();
      const dialog = screen.getByRole("dialog");
      await dialog.getByRole("button", { name: "Garder dev" }).click();
      await dialog.getByRole("button", { name: /^old\.ts/ }).click();
      await dialog.getByRole("button", { name: "Garder dev" }).click();
      const save = dialog.getByRole("button", { name: "Enregistrer sur dev" });
      await save.click();
      await expect
        .element(dialog.getByRole("alert"))
        .toMatchTextContent(/Une des branches a changé entre-temps/);
      await expect.element(dialog.getByText("Réglés : 1 sur 2")).toBeVisible();
      await expect.element(save).toBeDisabled();
    });

    it("says the conflicts that are not of one file, and the branch of a protected environment", async () => {
      const [orders] = inConflict().files;
      serve(() => inConflict({ files: [{ ...orders!, settles: false }] }));
      const screen = await renderApp(PAGE);
      await screen.getByRole("button", { name: "Régler les conflits" }).click();
      const dialog = screen.getByRole("dialog");
      await expect
        .element(dialog.getByText(/^apps\/api\/src\/orders\.ts ne se règle pas ici/))
        .toBeVisible();
      expect(dialog.getByRole("button", { name: "Garder dev" }).query()).toBeNull();
      await expect
        .element(dialog.getByRole("button", { name: "Enregistrer sur dev" }))
        .toBeDisabled();
      await screen.unmount();

      worker.use(
        http.get("*/projects/:projectId/merge-requests/3", () =>
          HttpResponse.json(request(3, { source: "staging", target: "main" })),
        ),
      );
      const protectedOne = await renderApp(PAGE);
      await expect
        .element(protectedOne.getByText(/^staging est la branche de Staging, protégée/))
        .toBeVisible();
      expect(protectedOne.getByRole("button", { name: "Régler les conflits" }).query()).toBeNull();
    });
  });

  it("says a request the project does not have", async () => {
    let read = 0;
    worker.use(
      http.get("*/projects/:projectId/merge-requests/:number", () => {
        read += 1;
        return refused(404, "not_found");
      }),
    );
    const screen = await renderApp("/projects/boutique/merge-requests/9");
    await expect
      .element(screen.getByText("Cette demande de fusion n'existe pas dans ce projet."))
      .toBeVisible();
    await screen.unmount();

    const forged = await renderApp("/projects/boutique/merge-requests/abc");
    await expect
      .element(forged.getByText("Cette demande de fusion n'existe pas dans ce projet."))
      .toBeVisible();
    expect(read).toBe(1);
  });
});

describe("the checks of a merge request's source (ADR 0029)", () => {
  it("shows the checks of the source's last commit, runs them, and recalls a failure at the merge", async () => {
    const started: unknown[] = [];
    let jobs: Job[] = [
      // Of an older commit, and of drafts: not those of the head.
      {
        id: "0198f0b2-0000-7000-8000-0000000000e1",
        kind: "checks",
        branch: "dev",
        commit: MAIN_HEAD,
        status: "passed",
        createdAt: "2026-12-14T07:00:00.000Z",
        startedAt: "2026-12-14T07:00:00.000Z",
        endedAt: "2026-12-14T07:02:00.000Z",
        steps: [],
      },
      {
        id: "0198f0b2-0000-7000-8000-0000000000e2",
        kind: "checks",
        branch: "dev",
        commit: DEV_HEAD,
        status: "passed",
        createdAt: "2026-12-15T07:00:00.000Z",
        startedAt: "2026-12-15T07:00:00.000Z",
        endedAt: "2026-12-15T07:02:00.000Z",
        steps: [],
        drafts: { count: 2, savedAt: "2026-12-15T06:59:00.000Z" },
      },
    ];
    worker.use(
      http.get("*/projects/:projectId/merge-requests/3", () => HttpResponse.json(request(3))),
      http.get("*/projects/:projectId/merge-requests/3/comparison", () =>
        HttpResponse.json(comparison()),
      ),
      http.get("*/projects/:projectId/repository/jobs", () => HttpResponse.json({ jobs })),
      http.post("*/projects/:projectId/repository/checks", async ({ request: posted }) => {
        started.push(await posted.json());
        jobs = [
          {
            id: "0198f0b2-0000-7000-8000-0000000000e3",
            kind: "checks",
            branch: "dev",
            commit: DEV_HEAD,
            status: "failed",
            createdAt: "2026-12-15T08:00:00.000Z",
            startedAt: "2026-12-15T08:00:00.000Z",
            endedAt: "2026-12-15T08:03:00.000Z",
            steps: [
              {
                name: "checks",
                status: "failed",
                startedAt: "2026-12-15T08:01:00.000Z",
                endedAt: "2026-12-15T08:03:00.000Z",
                exitCode: 2,
                output: "src/orders.ts(3,1): error TS2322",
              },
            ],
          },
          ...jobs,
        ];
        return HttpResponse.json(jobs[0], { status: 202 });
      }),
    );
    setPreferences({ author: ADA });
    const screen = await renderApp("/projects/boutique/merge-requests/3?tab=checks", {
      keepPreferences: true,
    });
    await expect
      .element(screen.getByRole("tab", { name: "Vérifications" }))
      .toHaveAttribute("aria-selected", "true");
    const panel = screen.getByRole("tabpanel");
    await expect
      .element(panel.getByText("Le dernier commit de dev (aa11bb2) n'a pas encore été vérifié."))
      .toBeVisible();
    await panel.getByRole("button", { name: "Vérifier" }).click();

    await expect
      .element(
        panel.getByText("Les vérifications échouent sur aa11bb2 : vérifications (types, lint)."),
      )
      .toBeVisible();
    expect(started).toEqual([{ branch: "dev", drafts: false }]);
    await panel.getByRole("button", { name: "Voir le journal" }).click();
    await expect
      .element(screen.getByRole("dialog", { name: "Vérifications de dev" }))
      .toMatchTextContent(/error TS2322/);
    await userEvent.keyboard("{Escape}");

    await screen.getByRole("button", { name: "Fusionner", exact: true }).click();
    await expect
      .element(screen.getByRole("alertdialog", { name: "Fusionner dev dans staging ?" }))
      .toMatchTextContent(/Les vérifications de dev échouent sur ce commit/);
  });
});

describe("the promotion of an environment (ADR 0029)", () => {
  it("offers on Staging to promote dev, opening the request filled", async () => {
    const sent: unknown[] = [];
    worker.use(
      http.get("*/projects/:projectId/merge-requests", () => HttpResponse.json({ requests: [] })),
      http.post("*/projects/:projectId/merge-requests", async ({ request: posted }) => {
        sent.push(await posted.json());
        return HttpResponse.json(request(3), { status: 201 });
      }),
      http.get("*/projects/:projectId/merge-requests/3", () => HttpResponse.json(request(3))),
      http.get("*/projects/:projectId/merge-requests/3/comparison", () =>
        HttpResponse.json(comparison()),
      ),
    );
    setPreferences({ author: ADA });
    const screen = await renderApp("/projects/boutique/environments/staging", {
      keepPreferences: true,
    });
    const card = screen.getByRole("region", { name: "Promotion" });
    await expect
      .element(card)
      .toMatchTextContent(
        /Staging suit la branche staging, qui n'existe pas encore : la première promotion la crée\. Une promotion y fait entrer dev, la branche de Dev, par une demande de fusion\. Elle ne déploie rien\./,
      );
    await card.getByRole("button", { name: "Promouvoir dev vers Staging" }).click();

    const dialog = screen.getByRole("dialog", { name: "Nouvelle demande de fusion" });
    await expect.element(dialog.getByRole("combobox", { name: "Source" })).toHaveValue("dev");
    await expect.element(dialog.getByRole("combobox", { name: "Cible" })).toHaveValue("staging");
    await expect
      .element(dialog.getByRole("textbox", { name: "Titre" }))
      .toHaveValue("Promouvoir dev vers Staging");
    await dialog.getByRole("button", { name: "Ouvrir la demande" }).click();
    await expect
      .element(screen.getByRole("heading", { name: "Promouvoir dev vers Staging #3", level: 1 }))
      .toBeVisible();
    expect(sent).toEqual([
      { title: "Promouvoir dev vers Staging", source: "dev", target: "staging", author: ADA },
    ]);
  });

  it("links the open promotion instead, and waits on Production for staging to exist", async () => {
    worker.use(
      http.get("*/projects/:projectId/merge-requests", () =>
        HttpResponse.json({ requests: [request(3)] }),
      ),
    );
    const staging = await renderApp("/projects/boutique/environments/staging");
    await expect
      .element(
        staging
          .getByRole("region", { name: "Promotion" })
          .getByRole("link", { name: "Voir la promotion #3" }),
      )
      .toHaveAttribute("href", "/projects/boutique/merge-requests/3");
    await staging.unmount();

    const production = await renderApp("/projects/boutique/environments/production");
    const card = production.getByRole("region", { name: "Promotion" });
    await expect
      .element(
        card.getByText(
          "La branche staging n'existe pas encore : promouvez d'abord dev vers Staging.",
        ),
      )
      .toBeVisible();
    expect(card.getByRole("button").query()).toBeNull();
  });

  it("says there is nothing to promote once both branches are at one commit (K28)", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository", () =>
        HttpResponse.json({
          ...repository,
          workspace: {
            defaultBranch: "main",
            branches: [
              { name: "dev", head: DEV_HEAD },
              { name: "main", head: MAIN_HEAD },
              { name: "staging", head: DEV_HEAD },
            ],
          },
        }),
      ),
      http.get("*/projects/:projectId/merge-requests", () => HttpResponse.json({ requests: [] })),
    );
    const screen = await renderApp("/projects/boutique/environments/staging");
    const card = screen.getByRole("region", { name: "Promotion" });
    await expect
      .element(
        card.getByText("Rien à promouvoir pour l'instant : staging est au même commit que dev."),
      )
      .toBeVisible();
  });

  it("offers none on Dev", async () => {
    // What the dashboard of Dev reads besides (its deploy, its runs): not this test's.
    worker.use(
      http.get(
        "*/projects/:projectId/environments/:environmentId/*",
        () => new HttpResponse(null, { status: 404 }),
      ),
      http.get("*/projects/:projectId/hidden-stats", () => new HttpResponse(null, { status: 404 })),
    );
    const dev = await renderApp("/projects/boutique/environments/dev");
    await expect
      .element(dev.getByRole("heading", { name: "Tableau de bord", level: 1 }))
      .toBeVisible();
    expect(dev.getByRole("region", { name: "Promotion" }).query()).toBeNull();
  });
});

describe("the changes of a merge request's files (ADR 0029)", () => {
  /** The files of the repository at each commit, by path. */
  const FILES: Record<string, Record<string, string>> = {
    [MAIN_HEAD]: {
      "README.md": "# Boutique\n",
      "apps/api/src/old.ts": "export const old = 1;\n",
      "apps/api/src/basket.ts": "export const basket = [];\n",
    },
    [DEV_HEAD]: {
      "README.md": "# Boutique\n\nLes commandes.\n",
      "apps/api/src/orders.ts": "export const orders = [];\n",
      "apps/api/src/cart.ts": "export const cart = [];\n",
    },
  };
  const merging = comparison({
    target: { name: "staging", head: MAIN_HEAD },
    base: MAIN_HEAD,
    state: "fast_forward",
    files: {
      total: 4,
      items: [
        { path: "README.md", status: "modified" },
        { path: "apps/api/src/orders.ts", status: "added" },
        { path: "apps/api/src/old.ts", status: "deleted" },
        { path: "apps/api/src/cart.ts", status: "renamed", from: "apps/api/src/basket.ts" },
      ],
    },
  });

  it("shows what each file becomes, from the last commit in common to the source's head", async () => {
    const reads: string[] = [];
    worker.use(
      http.get("*/projects/:projectId/merge-requests/3", () => HttpResponse.json(request(3))),
      http.get("*/projects/:projectId/merge-requests/3/comparison", () =>
        HttpResponse.json(merging),
      ),
      http.get("*/projects/:projectId/repository/file", ({ request: asked }) => {
        const query = new URL(asked.url).searchParams;
        const [path, commit] = [query.get("path")!, query.get("commit")!];
        reads.push(`${query.get("branch")} ${path} ${commit.slice(0, 4)}`);
        const content = FILES[commit]?.[path];
        if (content === undefined) {
          return HttpResponse.json({ problem: "not_found", message: "" }, { status: 404 });
        }
        return HttpResponse.json({
          branch: "dev",
          path,
          sha: "0".repeat(40),
          size: content.length,
          commit,
          encoding: "utf-8",
          content,
        });
      }),
    );
    const screen = await renderApp("/projects/boutique/merge-requests/3?tab=files");
    const panel = screen.getByRole("tabpanel");

    const readme = panel.getByRole("button", { name: "Changements de README.md" });
    await expect.element(readme).toHaveAttribute("aria-expanded", "false");
    expect(reads).toEqual([]);
    await readme.click();
    const diff = panel.getByRole("table", { name: "Différences de README.md" });
    await expect.element(diff).toMatchTextContent(/# Boutique/);
    await expect.element(diff).toMatchTextContent(/ajoutée\s*Les commandes\./);
    await expect
      .element(panel.getByRole("button", { name: "Masquer de README.md" }))
      .toHaveAttribute("aria-expanded", "true");
    expect(reads).toEqual(["dev README.md 1a2b", "dev README.md aa11"]);

    // Added: nothing to read before it. Deleted: nothing after it. Renamed: read where it was.
    reads.length = 0;
    await panel.getByRole("button", { name: "Changements de apps/api/src/orders.ts" }).click();
    await expect
      .element(panel.getByRole("table", { name: "Différences de apps/api/src/orders.ts" }))
      .toMatchTextContent(/ajoutée\s*export const orders = \[\];/);
    await panel.getByRole("button", { name: "Changements de apps/api/src/old.ts" }).click();
    await expect
      .element(panel.getByRole("table", { name: "Différences de apps/api/src/old.ts" }))
      .toMatchTextContent(/retirée\s*export const old = 1;/);
    await panel.getByRole("button", { name: "Changements de apps/api/src/cart.ts" }).click();
    const renamed = panel.getByRole("table", { name: "Différences de apps/api/src/cart.ts" });
    await expect.element(renamed).toMatchTextContent(/retirée\s*export const basket = \[\];/);
    await expect.element(renamed).toMatchTextContent(/ajoutée\s*export const cart = \[\];/);
    expect(reads.sort()).toEqual(
      [
        "dev apps/api/src/orders.ts aa11",
        "dev apps/api/src/old.ts 1a2b",
        "dev apps/api/src/basket.ts 1a2b",
        "dev apps/api/src/cart.ts aa11",
      ].sort(),
    );

    // Hidden, then shown again: read once, their text does not change.
    await panel.getByRole("button", { name: "Masquer de README.md" }).click();
    await expect.element(diff).not.toBeInTheDocument();
    await panel.getByRole("button", { name: "Changements de README.md" }).click();
    await expect.element(diff).toBeVisible();
    expect(reads.filter((read) => read.includes("README"))).toEqual([]);
  });

  it("says a binary file, and a file that does not read, which it reads again", async () => {
    let refused = true;
    worker.use(
      http.get("*/projects/:projectId/merge-requests/3", () => HttpResponse.json(request(3))),
      http.get("*/projects/:projectId/merge-requests/3/comparison", () =>
        HttpResponse.json(
          comparison({
            files: {
              total: 2,
              items: [
                { path: "logo.png", status: "added" },
                { path: "apps/api/src/orders.ts", status: "added" },
              ],
            },
          }),
        ),
      ),
      http.get("*/projects/:projectId/repository/file", ({ request: asked }) => {
        const path = new URL(asked.url).searchParams.get("path")!;
        if (path === "logo.png") {
          return HttpResponse.json({
            branch: "dev",
            path,
            sha: "0".repeat(40),
            size: 2048,
            commit: DEV_HEAD,
            encoding: "binary",
            content: null,
          });
        }
        if (refused) {
          return HttpResponse.json(
            { problem: "executor_unavailable", message: "" },
            { status: 502 },
          );
        }
        return HttpResponse.json({
          branch: "dev",
          path,
          sha: "0".repeat(40),
          size: 26,
          commit: DEV_HEAD,
          encoding: "utf-8",
          content: "export const orders = [];\n",
        });
      }),
    );
    const screen = await renderApp("/projects/boutique/merge-requests/3?tab=files");
    const panel = screen.getByRole("tabpanel");
    await panel.getByRole("button", { name: "Changements de logo.png" }).click();
    await expect
      .element(
        panel.getByText(/^Fichier binaire \(.+\) : ses changements ne se montrent pas ici\.$/),
      )
      .toBeVisible();

    await panel.getByRole("button", { name: "Changements de apps/api/src/orders.ts" }).click();
    await expect
      .element(panel.getByText(/Les changements de ce fichier n'ont pas pu se lire\./))
      .toBeVisible();
    refused = false;
    await panel.getByRole("button", { name: "Réessayer" }).click();
    await expect
      .element(panel.getByRole("table", { name: "Différences de apps/api/src/orders.ts" }))
      .toMatchTextContent(/export const orders = \[\];/);
  });
});

describe("the pull requests of GitHub, mirrored (ADR 0029)", () => {
  /** The repository at GitHub, with the branches of the executor: no `staging` yet. */
  const github: Repository = { ...linkedRepository, workspace: repository.workspace };
  const OCTOCAT = { name: "octocat", email: "" };
  const pull = (number: number, more: Partial<MergeRequest> = {}) =>
    request(number, {
      title: "Le panier",
      source: "feature/panier",
      target: "dev",
      author: OCTOCAT,
      url: `https://github.com/equipe/boutique/pull/${number}`,
      ...more,
    });

  it("lists them, sends reviews to GitHub, and offers no target GitHub lacks", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(github)),
      http.get("*/projects/:projectId/merge-requests", () =>
        HttpResponse.json({ requests: [pull(7)] }),
      ),
    );
    const screen = await renderApp(LIST);
    await expect
      .element(
        screen.getByText(
          "Ce sont celles de GitHub, relues à chaque ouverture : les relectures et les commentaires se font là-bas.",
          { exact: false },
        ),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Ouvrir sur GitHub" }))
      .toHaveAttribute("href", "https://github.com/equipe/boutique/pulls");
    await expect
      .element(screen.getByRole("link", { name: "#7 Le panier" }))
      .toHaveAttribute("href", "/projects/boutique/merge-requests/7");
    await expect
      .element(screen.getByRole("table", { name: "Demandes de fusion" }))
      .toMatchTextContent(/feature\/panier → devoctocat/);

    // A pull request needs its target: `staging`, absent, is not one, nor the promotion into it.
    await screen.getByRole("button", { name: "Nouvelle demande" }).click();
    const dialog = screen.getByRole("dialog", { name: "Nouvelle demande de fusion" });
    await expect.element(dialog.getByRole("combobox", { name: "Source" })).toHaveValue("dev");
    await expect.element(dialog.getByRole("combobox", { name: "Cible" })).toHaveValue("main");
    expect(dialog.getByRole("option", { name: /absente/ }).query()).toBeNull();
  });

  it("shows one with its page at GitHub, merged there by its own button", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(github)),
      http.get("*/projects/:projectId/merge-requests/8", () =>
        HttpResponse.json(
          pull(8, {
            state: "merged",
            mergedAt: "2026-12-15T09:00:00.000Z",
            merge: { by: OCTOCAT, commit: DEV_HEAD, method: "host" },
          }),
        ),
      ),
    );
    const screen = await renderApp("/projects/boutique/merge-requests/8");
    await expect
      .element(screen.getByRole("link", { name: "Ouvrir sur GitHub" }))
      .toHaveAttribute("href", "https://github.com/equipe/boutique/pull/8");
    await expect
      .element(screen.getByText(/^Fusionnée par octocat/))
      .toMatchTextContent(/ : sur GitHub · aa11bb2$/);
  });

  it("says GitHub's refusal of a merge in its words, and sends a fork's request to GitHub", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(github)),
      http.get("*/projects/:projectId/merge-requests/7", () => HttpResponse.json(pull(7))),
      http.get("*/projects/:projectId/merge-requests/7/comparison", () =>
        HttpResponse.json(
          comparison({
            source: { name: "feature/panier", head: FEATURE_HEAD },
            target: { name: "dev", head: DEV_HEAD },
            base: MAIN_HEAD,
            state: "merge",
            migrations: [],
          }),
        ),
      ),
      http.post("*/projects/:projectId/merge-requests/7/merge", () =>
        HttpResponse.json(
          {
            statusCode: 409,
            problem: "host_refused",
            message: "GitHub refused: Merge commits are not allowed on this repository.",
            said: "Merge commits are not allowed on this repository.",
          },
          { status: 409 },
        ),
      ),
      http.get("*/projects/:projectId/merge-requests/9", () =>
        HttpResponse.json(pull(9, { source: "contributeur:panier" })),
      ),
      http.get("*/projects/:projectId/merge-requests/9/comparison", () =>
        refused(409, "fork_request"),
      ),
    );
    setPreferences({ author: ADA });
    const screen = await renderApp("/projects/boutique/merge-requests/7", {
      keepPreferences: true,
    });
    await screen.getByRole("button", { name: "Fusionner", exact: true }).click();
    const dialog = screen.getByRole("dialog", { name: "Fusionner feature/panier dans dev ?" });
    await dialog.getByRole("button", { name: "Fusionner", exact: true }).click();
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        "L'hébergeur a refusé la fusion : « Merge commits are not allowed on this repository. ». Rien n'est fusionné : ses règles (protection de la branche, façons de fusionner permises) se changent dans les réglages du dépôt chez lui, ou la demande s'y fusionne.",
      );
    await screen.unmount();

    const fork = await renderApp("/projects/boutique/merge-requests/9");
    await expect
      .element(
        fork.getByText(
          "Cette demande vient d'un fork : contributeur:panier est la branche d'un autre dépôt, que l'outil n'a pas. Relisez-la et fusionnez-la sur GitHub.",
        ),
      )
      .toBeVisible();
    await expect
      .element(fork.getByRole("button", { name: "Fusionner", exact: true }))
      .toBeDisabled();
  });

  it("says what GitHub refuses the token, in its words", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(github)),
      http.get("*/projects/:projectId/merge-requests", () =>
        HttpResponse.json(
          {
            statusCode: 424,
            problem: "host_forbidden",
            message: "GitHub refused the request: Resource not accessible by personal access token",
            said: "Resource not accessible by personal access token",
          },
          { status: 424 },
        ),
      ),
    );
    const screen = await renderApp(LIST);
    await expect
      .element(
        screen.getByText(
          "L'hébergeur refuse : « Resource not accessible by personal access token ». Le jeton doit pouvoir lire, ouvrir et fusionner ses demandes de fusion : remplacez-le s'il ne le peut pas.",
        ),
      )
      .toBeVisible();
  });

  it("makes at GitHub the branch Staging lacks, at the commit of dev, then offers the promotion", async () => {
    let read = github;
    const created: unknown[] = [];
    worker.use(
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(read)),
      http.get("*/projects/:projectId/merge-requests", () => HttpResponse.json({ requests: [] })),
      http.post("*/projects/:projectId/repository/branches", async ({ request: posted }) => {
        created.push(await posted.json());
        if (created.length === 1) return refused(424, "remote_auth");
        read = {
          ...read,
          workspace: {
            ...read.workspace!,
            branches: [...read.workspace!.branches, { name: "staging", head: DEV_HEAD }],
          },
        };
        return HttpResponse.json(
          { name: "staging", head: DEV_HEAD, pushed: true },
          { status: 201 },
        );
      }),
    );
    const screen = await renderApp("/projects/boutique/environments/staging");
    const card = screen.getByRole("region", { name: "Promotion" });
    await card.getByRole("button", { name: "Créer staging au commit de dev" }).click();
    await expect
      .element(card.getByRole("alert"))
      .toHaveTextContent(
        "Le dépôt distant refuse le jeton : il doit pouvoir lire et pousser sur ce dépôt.",
      );

    await card.getByRole("button", { name: "Créer staging au commit de dev" }).click();
    await expect
      .element(card.getByRole("button", { name: "Promouvoir dev vers Staging" }))
      .toBeVisible();
    expect(created).toEqual([
      { name: "staging", from: "dev" },
      { name: "staging", from: "dev" },
    ]);
  });
});

describe("the merge requests of GitLab, mirrored (ADR 0029)", () => {
  it("lists them, and sends reviews to GitLab, a server of its own included", async () => {
    const gitlab: Repository = {
      ...linkedRepository,
      remote: {
        ...linkedRepository.remote!,
        url: "https://git.example.com/equipe/web/boutique.git",
        host: { kind: "gitlab", chosen: false },
      },
      workspace: repository.workspace,
    };
    worker.use(
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(gitlab)),
      http.get("*/projects/:projectId/merge-requests", () =>
        HttpResponse.json({
          requests: [
            request(3, {
              title: "Le panier",
              source: "feature/panier",
              target: "dev",
              author: { name: "ada", email: "" },
              url: "https://git.example.com/equipe/web/boutique/-/merge_requests/3",
            }),
          ],
        }),
      ),
      http.get("*/projects/:projectId/merge-requests/3", () =>
        HttpResponse.json(
          request(3, {
            title: "Le panier",
            source: "feature/panier",
            target: "dev",
            state: "merged",
            mergedAt: "2026-12-15T09:00:00.000Z",
            merge: { by: { name: "grace", email: "" }, commit: DEV_HEAD, method: "host" },
            url: "https://git.example.com/equipe/web/boutique/-/merge_requests/3",
          }),
        ),
      ),
    );
    const screen = await renderApp(LIST);
    await expect
      .element(
        screen.getByText("Ce sont celles de GitLab, relues à chaque ouverture", { exact: false }),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Ouvrir sur GitLab" }))
      .toHaveAttribute("href", "https://git.example.com/equipe/web/boutique/-/merge_requests");
    await screen.getByRole("link", { name: "#3 Le panier" }).click();

    await expect
      .element(screen.getByRole("link", { name: "Ouvrir sur GitLab" }))
      .toHaveAttribute("href", "https://git.example.com/equipe/web/boutique/-/merge_requests/3");
    await expect
      .element(screen.getByText(/^Fusionnée par grace/))
      .toMatchTextContent(/ : sur GitLab · aa11bb2$/);
  });
});

describe("the pull requests of Gitea and Forgejo, mirrored (ADR 0029)", () => {
  it.each([
    { kind: "gitea" as const, name: "Gitea", origin: "https://git.example.com" },
    { kind: "forgejo" as const, name: "Forgejo", origin: "https://codeberg.org" },
  ])("lists those of $name, and sends reviews there", async ({ kind, name, origin }) => {
    const pulls = `${origin}/equipe/boutique/pulls`;
    const merged = request(5, {
      title: "Le panier",
      source: "feature/panier",
      target: "dev",
      state: "merged",
      mergedAt: "2026-12-15T09:00:00.000Z",
      merge: { by: { name: "grace", email: "" }, commit: DEV_HEAD, method: "host" },
      url: `${pulls}/5`,
    });
    worker.use(
      http.get("*/projects/:projectId/repository", () =>
        HttpResponse.json({
          ...linkedRepository,
          remote: {
            ...linkedRepository.remote!,
            url: `${origin}/equipe/boutique.git`,
            host: { kind, chosen: false },
          },
          workspace: repository.workspace,
        }),
      ),
      http.get("*/projects/:projectId/merge-requests", () =>
        HttpResponse.json({ requests: [merged] }),
      ),
      http.get("*/projects/:projectId/merge-requests/5", () => HttpResponse.json(merged)),
    );
    const screen = await renderApp(LIST);
    await expect
      .element(
        screen.getByText(`Ce sont celles de ${name}, relues à chaque ouverture`, { exact: false }),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: `Ouvrir sur ${name}` }))
      .toHaveAttribute("href", pulls);
    await screen.getByRole("link", { name: "#5 Le panier" }).click();

    await expect
      .element(screen.getByRole("link", { name: `Ouvrir sur ${name}` }))
      .toHaveAttribute("href", `${pulls}/5`);
    await expect
      .element(screen.getByText(/^Fusionnée par grace/))
      .toMatchTextContent(` : sur ${name} · aa11bb2`);
  });
});
