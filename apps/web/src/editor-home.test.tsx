// The home of the editor, when no file is open (V3-accueil, P18 of the big test): the branch and
// what follows it, the changes waiting on it, the files opened last in the project, what one can
// create there, and the keys to know.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import type { DevState, Job, Project, Repository } from "#src/api/generated/api.schemas";
import { keyLabel, KEYMAP } from "#src/lib/keymap";
import { getPreferences, PREFERENCES_KEY } from "#src/lib/preferences";
import { linkedRepository, project as fixture } from "#src/test-fixtures";
import { mockApi, pollingClock, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const SHA = "a".repeat(40);
const SOON = { timeout: 5000 };

const ORDER = "apps/api/src/billing/label-order.ts";
const ADDED = "apps/api/src/billing/label-print.ts";
const SHIP = "apps/api/src/orders/ship-order.workflow.ts";
const PRODUCTS = "packages/db/src/tables/products.table.ts";

const repository: Repository = {
  ...linkedRepository,
  workspace: {
    defaultBranch: "main",
    branches: [
      { name: "main", head: HEAD },
      { name: "feature/notify", head: HEAD },
    ],
  },
};

/** Production runs main, protected or not as a test needs. */
let project: Project;
const withProduction = (isProtected: boolean): Project => ({
  ...fixture,
  environments: fixture.environments.map((environment) =>
    environment.slug === "production"
      ? { ...environment, branch: "main", protected: isProtected }
      : environment,
  ),
});

const file = (path: string) => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  type: "file" as const,
  size: 12,
});
const folder = (path: string) => ({ ...file(path), type: "folder" as const, size: null });
const trees: Record<string, ReturnType<typeof file | typeof folder>[]> = {
  "": [folder("apps"), file("README.md")],
  apps: [folder("apps/api")],
  "apps/api": [folder("apps/api/src")],
  "apps/api/src": [folder("apps/api/src/billing"), file("apps/api/src/app.module.ts")],
  "apps/api/src/billing": [file(ORDER)],
  "apps/api/src/orders": [file(SHIP)],
  "packages/db/src/tables": [file(PRODUCTS)],
};

/** The drafts of each branch, by kind. */
let drafts: Record<string, { path: string; kind: "added" | "modified" | "deleted" }[]>;
/** The executor does not answer for the drafts. */
let draftsDown: boolean;
/** The checks of the branch, the latest first, and what Dev runs. */
let checks: Job[];
let dev: DevState;
/** The executor does not answer for Dev nor the checks. */
let stateDown: boolean;
const down = () =>
  HttpResponse.json(
    { statusCode: 503, problem: "executor_unavailable", message: "The executor is down" },
    { status: 503 },
  );

/** Dev, which the tool deploys (ADR 0020). */
const DEV: Project["environments"][number] = {
  id: "0198f0b2-0000-7000-8000-0000000000d1",
  slug: "dev",
  name: "Dev",
  icon: null,
  color: null,
  branch: "main",
  protected: false,
  deployedByTool: true,
  readByBrowser: false,
  createdAt: "2026-11-15T10:00:00.000Z",
  deployments: [],
};

const worker = mockApi(
  http.get("*/projects", () => HttpResponse.json({ projects: [project] })),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", ({ request }) => {
    if (draftsDown) {
      return HttpResponse.json(
        { statusCode: 503, problem: "executor_unavailable", message: "The executor is down" },
        { status: 503 },
      );
    }
    const branch = new URL(request.url).searchParams.get("branch")!;
    return HttpResponse.json({
      branch,
      head: HEAD,
      drafts: (drafts[branch] ?? []).map((draft) => ({
        ...draft,
        base: HEAD,
        baseSha: draft.kind === "added" ? null : SHA,
        updatedAt: "2026-12-07T10:00:00.000Z",
        stale: false,
        conflicted: false,
      })),
    });
  }),
  http.get("*/projects/:projectId/repository/drafts/file", () =>
    HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 }),
  ),
  http.get("*/projects/:projectId/repository/index", () =>
    HttpResponse.json({ branch: "main", head: HEAD, truncated: false, elements: [], problems: [] }),
  ),
  http.get("*/projects/:projectId/repository/tree", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path") ?? "";
    return HttpResponse.json({ branch: "main", path, entries: trees[path] ?? [] });
  }),
  http.get("*/projects/:projectId/repository/jobs", () =>
    stateDown ? down() : HttpResponse.json({ jobs: checks }),
  ),
  http.get("*/projects/:projectId/environments/:environmentId/dev", () =>
    stateDown ? down() : HttpResponse.json(dev),
  ),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    return HttpResponse.json({
      branch: "main",
      path,
      sha: SHA,
      commit: HEAD,
      size: 12,
      encoding: "utf-8",
      content: "export {};\n",
    });
  }),
);

beforeEach(() => {
  project = withProduction(false);
  drafts = {};
  draftsDown = false;
  checks = [];
  stateDown = false;
});

const editor = "/projects/boutique/editor";

/** The home, opened with these files as the ones opened last in the project. */
function homeAfter(files: string[]) {
  localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ recentFiles: { [project.id]: files } }));
  return renderApp(editor, { keepPreferences: true });
}

describe("the home of the editor", () => {
  it("says the branch, by default and followed by Production, and changes it from its button", async () => {
    const screen = await renderApp(editor);
    const branch = screen.getByRole("region", { name: "Branche main" });
    await expect
      .element(branch.getByText("Branche par défaut du dépôt · suivie par Production"))
      .toBeVisible();

    await branch.getByRole("button", { name: "Changer de branche" }).click();
    const list = screen.getByRole("listbox", { name: "Branches" });
    await expect.element(list).toBeVisible();
    // The search field has the focus.
    await userEvent.keyboard("notify");
    await list.getByRole("option", { name: "feature/notify" }).click();
    await expect
      .poll(() => screen.router.state.location.search)
      .toEqual({
        branch: "feature/notify",
      });
    const other = screen.getByRole("region", { name: "Branche feature/notify" });
    await expect.element(other.getByText("Aucun environnement ne la suit.")).toBeVisible();
  });

  it("lists the changes waiting on the branch, opens them in Changements, and opens each file", async () => {
    drafts = {
      main: [
        { path: ORDER, kind: "modified" },
        { path: ADDED, kind: "added" },
      ],
    };
    const screen = await renderApp(editor);
    const changes = screen.getByRole("region", { name: "Changements en attente · 2" });
    const links = changes.getByRole("link");
    await expect.element(links.nth(0)).toHaveAccessibleName(/^Modifié : label-order\.ts/);
    await expect
      .element(links.nth(0).getByText("apps/api/src/billing", { exact: true }))
      .toBeVisible();
    await expect.element(links.nth(1)).toHaveAccessibleName(/^Ajouté : label-print\.ts/);

    await changes.getByRole("button", { name: "Ouvrir les changements" }).click();
    const dialog = screen.getByRole("dialog", { name: "Changements sur main" });
    await expect.element(dialog).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();

    await links.nth(1).click();
    await expect
      .poll(() => screen.router.state.location.search)
      .toEqual({
        branch: "main",
        path: ADDED,
      });
  });

  it("says the changes could not be read, rather than none", async () => {
    draftsDown = true;
    const screen = await renderApp(editor);
    const changes = screen.getByRole("region", { name: "Changements en attente", exact: true });
    await expect
      .element(changes.getByText(/^Les brouillons de la branche n'ont pas pu se lire\./), SOON)
      .toBeVisible();
    await expect.element(changes.getByText("Aucun changement en attente.")).not.toBeInTheDocument();
  });

  it("says when nothing waits on the branch, nor was opened in the project", async () => {
    const screen = await renderApp(editor);
    const changes = screen.getByRole("region", { name: "Changements en attente · 0" });
    await expect.element(changes.getByText("Aucun changement en attente.")).toBeVisible();
    await expect
      .element(changes.getByRole("button", { name: "Ouvrir les changements" }))
      .not.toBeInTheDocument();
    await expect
      .element(
        screen
          .getByRole("region", { name: "Récemment ouverts" })
          .getByText("Les fichiers que vous ouvrirez dans ce projet viendront ici."),
      )
      .toBeVisible();
  });

  it("lists the files opened in the project, the latest first", async () => {
    const screen = await renderApp(`${editor}?path=${ORDER}`);
    await expect
      .element(screen.getByRole("heading", { name: "label-order.ts", level: 1 }), SOON)
      .toBeVisible();
    await screen.getByRole("treeitem", { name: "README.md", exact: true }).click();
    await expect
      .element(screen.getByRole("heading", { name: "README.md", level: 1 }), SOON)
      .toBeVisible();
    expect(getPreferences().recentFiles[project.id]).toEqual(["README.md", ORDER]);

    screen.router.history.push(editor);
    const recent = screen.getByRole("region", { name: "Récemment ouverts" });
    const links = recent.getByRole("link");
    await expect.element(links).toHaveLength(2);
    await expect.element(links.nth(0).getByText("README.md", { exact: true })).toBeVisible();
    await expect.element(links.nth(0).getByText("racine du dépôt", { exact: true })).toBeVisible();
    await expect.element(links.nth(1).getByText("label-order.ts", { exact: true })).toBeVisible();
    await expect
      .element(links.nth(1).getByText("apps/api/src/billing", { exact: true }))
      .toBeVisible();
  });

  // Two files deleted since were listed, and led to « Ce fichier n'existe pas » (test of
  // 2026-12-13).
  it("leaves out a file opened last that the branch no longer has, unless a draft writes it", async () => {
    const added = "apps/api/src/billing/label-return.ts";
    drafts = { main: [{ path: added, kind: "added" }] };
    const screen = await homeAfter([
      "apps/api/src/billing/old-label.ts",
      added,
      "apps/api/src/legacy/orders.controller.ts",
      ORDER,
      "README.md",
    ]);
    const recent = screen.getByRole("region", { name: "Récemment ouverts" });
    const links = recent.getByRole("link");
    await expect.element(links).toHaveLength(3);
    await expect.element(links.nth(0).getByText("label-return.ts", { exact: true })).toBeVisible();
    await expect.element(links.nth(1).getByText("label-order.ts", { exact: true })).toBeVisible();
    await expect.element(links.nth(2).getByText("README.md", { exact: true })).toBeVisible();
  });

  it("names the kind of an element file opened last, and opens it", async () => {
    const screen = await homeAfter([SHIP, PRODUCTS]);
    const recent = screen.getByRole("region", { name: "Récemment ouverts" });
    const workflow = recent.getByRole("link", { name: /^ship-order\.workflow\.ts/ });
    await expect.element(workflow.getByText("Workflow", { exact: true })).toBeVisible();
    const table = recent.getByRole("link", { name: /^products\.table\.ts/ });
    await expect.element(table.getByText("Table", { exact: true })).toBeVisible();

    await table.click();
    await expect
      .poll(() => screen.router.state.location.search)
      .toEqual({
        branch: "main",
        path: PRODUCTS,
      });
  });

  it("creates a workflow, and recalls the keys to know", async () => {
    const screen = await renderApp(editor);
    await screen
      .getByRole("region", { name: "Créer" })
      .getByRole("button", { name: "Nouveau workflow" })
      .click();
    await expect.element(screen.getByRole("dialog", { name: "Nouveau workflow" })).toBeVisible();
    await userEvent.keyboard("{Escape}");

    const keys = screen.getByRole("region", { name: "Raccourcis" });
    for (const [shortcut, label] of [
      [KEYMAP.palette, "Aller à…"],
      [KEYMAP.searchFiles, "Chercher dans les fichiers"],
      [KEYMAP.shortcuts, "Tous les raccourcis"],
    ] as const) {
      await expect.element(keys.getByText(keyLabel(shortcut.keys), { exact: true })).toBeVisible();
      await expect.element(keys.getByText(label, { exact: true })).toBeVisible();
    }
  });

  // « Nouveau workflow » opened at the root of the repository, which said before anything was
  // typed to choose a folder of an application (first pass of the test of 2026-12-13).
  it("creates in the code of the first API of the project, where no folder is chosen", async () => {
    const screen = await renderApp(editor);
    await screen
      .getByRole("region", { name: "Créer" })
      .getByRole("button", { name: "Nouveau workflow" })
      .click();
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    await expect.element(dialog.getByText("Dans apps/api/src/")).toBeVisible();
    await expect.element(dialog.getByRole("textbox", { name: "Nom" })).toBeVisible();
    await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
  });

  it("creates nothing on a protected branch, nor opens its changes", async () => {
    project = withProduction(true);
    drafts = { main: [{ path: ORDER, kind: "modified" }] };
    const screen = await renderApp(editor);
    await expect
      .element(
        screen
          .getByRole("region", { name: "Branche main" })
          .getByText(
            "Branche par défaut du dépôt · suivie par Production · protégée : elle s'ouvre en lecture seule",
          ),
      )
      .toBeVisible();
    await expect
      .element(
        screen
          .getByRole("region", { name: "Créer" })
          .getByRole("button", { name: "Nouveau workflow" }),
      )
      .toBeDisabled();
    await expect
      .element(screen.getByRole("button", { name: "Ouvrir les changements" }))
      .toBeDisabled();
  });
});

describe("the state on the home of the editor", () => {
  const ENDED = "2026-12-07T09:00:00.000Z";
  const step = (name: Job["steps"][number]["name"], status: Job["steps"][number]["status"]) => ({
    name,
    status,
    startedAt: null,
    endedAt: null,
    exitCode: status === "failed" ? 1 : null,
    output: "",
  });
  const job = (kind: Job["kind"], status: Job["status"], steps: Job["steps"]): Job => ({
    id: "0198f0b2-0000-7000-8000-0000000000d2",
    kind,
    branch: "main",
    commit: "b".repeat(40),
    status,
    createdAt: ENDED,
    startedAt: ENDED,
    endedAt: status === "running" ? null : ENDED,
    steps,
  });
  const deployed = (deploy: Job | null): DevState => ({
    branch: "main",
    head: "b".repeat(40),
    commit: "b".repeat(40),
    deployedAt: ENDED,
    job: deploy,
    applications: [],
  });

  beforeEach(() => {
    project = {
      ...withProduction(false),
      environments: [...withProduction(false).environments, DEV],
    };
  });

  it("says Dev's last deployment, passed and when, the code it runs, and the checks of the branch", async () => {
    dev = deployed(job("dev", "passed", [step("checkout", "passed"), step("start", "passed")]));
    checks = [job("checks", "passed", [step("checkout", "passed"), step("checks", "passed")])];
    const screen = await renderApp(editor);
    const state = screen.getByRole("region", { name: "État" });
    await expect.element(state.getByText(/^Dernier déploiement réussi /)).toBeVisible();
    await expect.element(state.getByText(/^Fait tourner main à bbbbbbb/)).toBeVisible();
    await expect
      .element(state.getByRole("link", { name: "Ouvrir Dev" }))
      .toHaveAttribute("href", "/projects/boutique/environments/dev");
    await expect.element(state.getByText("Vérifications de main")).toBeVisible();
    await expect.element(state.getByText(/^Réussies /)).toBeVisible();
  });

  it("says at which step Dev's deployment and the checks failed, and when", async () => {
    dev = deployed(job("dev", "failed", [step("checkout", "passed"), step("build", "failed")]));
    checks = [job("checks", "failed", [step("checkout", "passed"), step("install", "failed")])];
    const screen = await renderApp(editor);
    const state = screen.getByRole("region", { name: "État" });
    await expect
      .element(state.getByText(/^Dernier déploiement en échec : construction, ./))
      .toBeVisible();
    await expect
      .element(state.getByText(/^En échec : installation \(pnpm install\), ./))
      .toBeVisible();
  });

  it("says a deployment and checks under way, at their step", async () => {
    dev = deployed(job("dev", "running", [step("checkout", "passed"), step("install", "running")]));
    checks = [job("checks", "running", [step("checkout", "passed"), step("checks", "running")])];
    const screen = await renderApp(editor);
    const state = screen.getByRole("region", { name: "État" });
    await expect
      .element(state.getByText("Déploiement en cours : installation (pnpm install)"))
      .toBeVisible();
    await expect.element(state.getByText("En cours : vérifications (types, lint)")).toBeVisible();
  });

  // A commit whose application does not start: with its file open, the checks and the migration
  // were green, and nothing said Dev still ran the code before (test of 2026-12-15, K11).
  it("says in the header, a file open, that Dev's deploy failed, and nothing once it passes (K11)", async () => {
    dev = deployed(job("dev", "failed", [step("build", "passed"), step("start", "failed")]));
    checks = [job("checks", "passed", [step("checks", "passed")])];
    const clock = pollingClock();
    const screen = await renderApp(`${editor}?branch=main&path=${encodeURIComponent(ORDER)}`);
    const header = screen.getByRole("group", { name: "État de la branche main" });
    const badge = header.getByRole("button", {
      name: "Déploiement de Dev en échec : démarrage des applications",
    });
    await expect.element(badge, SOON).toHaveTextContent("Déploiement de Dev en échec");
    await badge.click();
    const said = screen.getByRole("dialog", { name: "Déploiement de Dev" });
    await expect.element(said.getByText(/Dev fait tourner le code d'avant\./)).toBeVisible();
    await expect
      .element(said.getByRole("link", { name: "Ouvrir Dev" }))
      .toHaveAttribute("href", "/projects/boutique/environments/dev");
    await said.getByRole("button", { name: "Voir le détail" }).click();
    const detail = screen.getByRole("dialog", { name: "Déploiement de main" });
    await expect.element(detail).toBeVisible();
    await detail.getByRole("button", { name: "Fermer" }).click();

    // Deployed again, and passed: the checks alone stay.
    dev = deployed(job("dev", "passed", [step("start", "passed")]));
    clock.advance(15_000);
    await expect.element(badge, SOON).not.toBeInTheDocument();
    await expect.element(header.getByRole("button")).toHaveAccessibleName("Vérifications réussies");
  });

  it("says Dev's deploy held for want of its migration, on the home and a file open (L2)", async () => {
    dev = deployed({ ...job("dev", "failed", [step("checkout", "skipped")]), held: "migration" });
    checks = [job("checks", "passed", [step("checks", "passed")])];
    const screen = await renderApp(`${editor}?branch=main`);
    const state = screen.getByRole("region", { name: "État" });
    await expect
      .element(state.getByText(/^Déploiement retenu, .* : la migration de la base n'a pas pu/))
      .toBeVisible();

    const header = screen.getByRole("group", { name: "État de la branche main" });
    const badge = header.getByRole("button", {
      name: "Déploiement de Dev retenu : la migration de la base n'a pas pu s'écrire",
    });
    await expect.element(badge, SOON).toHaveTextContent("Déploiement de Dev retenu");
    await badge.click();
    const said = screen.getByRole("dialog", { name: "Déploiement de Dev" });
    await expect
      .element(
        said.getByText(/Dev fait tourner le code d'avant\. Il part dès qu'elle est écrite\./),
      )
      .toBeVisible();
    expect(said.getByRole("button", { name: "Voir le détail" }).query()).toBeNull();
  });

  // Undoing the change of a table did not free Dev: the migration stayed in the branch, before the
  // next ones, « Supprimer » greyed on it (test of 2026-12-15, L6).
  describe("a migration that does not apply (L6)", () => {
    const [RAYON, BACK] = ["20261215100000_rayon", "20261215110000_rayon_back"];
    const LIST = "Migrations à retirer";
    let blocking: { failed: string | null; migrations: string[]; heldBy: string | null };
    const sent: unknown[] = [];

    /** Opens the window from the badge of a deploy that stopped on it. */
    async function openRemoval() {
      sent.length = 0;
      dev = deployed(
        job("dev", "failed", [
          step("build", "passed"),
          {
            ...step("migrate", "failed"),
            output:
              `api: dist/migrate.js\nMigration ${RAYON} failed: invalid input value for enum ` +
              'articles_rayon: "boisson"\nStatement: ALTER TABLE …\n',
          },
        ]),
      );
      worker.use(
        http.get("*/projects/:projectId/repository/migrations/blocking", ({ request }) =>
          new URL(request.url).searchParams.get("branch") === "main"
            ? HttpResponse.json(blocking)
            : undefined,
        ),
        http.post("*/projects/:projectId/repository/migrations", async ({ request }) => {
          sent.push(await request.json());
          if (sent.length === 1) {
            return HttpResponse.json(
              { problem: "migrations_changed", message: "Not these any more" },
              { status: 409 },
            );
          }
          dev = deployed(job("dev", "queued", [step("checkout", "pending")]));
          return HttpResponse.json(job("migrations", "queued", [step("checkout", "pending")]), {
            status: 202,
          });
        }),
      );
      const screen = await renderApp(`${editor}?branch=main`);
      const header = screen.getByRole("group", { name: "État de la branche main" });
      const badge = header.getByRole("button", {
        name: "Déploiement de Dev en échec : migrations de la base",
      });
      await expect.element(badge, SOON).toBeVisible();
      await badge.click();
      const said = screen.getByRole("dialog", { name: "Déploiement de Dev" });
      await expect
        .element(said.getByText(/tant qu'elle est dans la branche, aucun commit ne se déploie/))
        .toMatchTextContent(`La migration ${RAYON} ne s'applique pas à la base de Dev.`);
      await said.getByRole("button", { name: "Retirer cette migration…" }).click();
      return {
        screen,
        header,
        removal: screen.getByRole("alertdialog", { name: "Retirer ce qui bloque Dev ?" }),
      };
    }

    it("lists it with those after it, removes them, and follows the deploy", async () => {
      blocking = { failed: RAYON!, migrations: [RAYON!, BACK!], heldBy: null };
      const { header, removal } = await openRemoval();
      await expect
        .element(removal.getByRole("list", { name: LIST }))
        .toHaveTextContent(`${RAYON}${BACK}`);
      await expect
        .element(removal.getByText(/^Dev n'en a rien appliqué : ses données ne bougent pas\./))
        .toBeVisible();

      const remove = removal.getByRole("button", { name: "Retirer 2 migrations" });
      await remove.click();
      await expect
        .element(removal.getByRole("alert"))
        .toMatchTextContent("Rien n'est retiré : Ces migrations ont changé depuis");
      await remove.click();
      await expect.element(removal).not.toBeInTheDocument();
      expect(sent).toEqual([
        { branch: "main", remove: [RAYON, BACK] },
        { branch: "main", remove: [RAYON, BACK] },
      ]);
      await expect
        .element(header.getByRole("button", { name: /^Déploiement de Dev en cours/ }), SOON)
        .toBeVisible();
    });

    it("removes nothing another environment may have applied, and names it", async () => {
      blocking = { failed: RAYON!, migrations: [RAYON!], heldBy: "Staging" };
      const { removal } = await openRemoval();
      await expect
        .element(removal.getByText(/a peut-être déjà appliqué une de ces migrations/))
        .toMatchTextContent("Staging a peut-être");
      await expect.element(removal.getByRole("list", { name: LIST })).toHaveTextContent(RAYON!);
      expect(removal.getByRole("button", { name: /^Retirer/ }).query()).toBeNull();
      await removal.getByRole("button", { name: "Fermer" }).click();
      await expect.element(removal).not.toBeInTheDocument();
      expect(sent).toEqual([]);
    });

    it("says there is nothing left to remove, applied since", async () => {
      blocking = { failed: null, migrations: [], heldBy: null };
      const { removal } = await openRemoval();
      await expect
        .element(removal.getByText(/^Plus rien à retirer : Dev a appliqué cette migration depuis/))
        .toBeVisible();
      expect(removal.getByRole("button", { name: /^Retirer/ }).query()).toBeNull();
    });
  });

  it("says when Dev is not deployed yet, nor the branch checked", async () => {
    dev = { ...deployed(null), commit: null, deployedAt: null };
    checks = [];
    const screen = await renderApp(editor);
    const state = screen.getByRole("region", { name: "État" });
    await expect.element(state.getByText("Pas encore déployé.")).toBeVisible();
    await expect.element(state.getByText(/^Fait tourner main · /)).toBeVisible();
    await expect
      .element(
        state.getByText(
          "Pas encore lancées : « Vérifier » les lance, sous « Non vérifiée » en haut de la page.",
        ),
      )
      .toBeVisible();
  });

  it("says Dev and the checks could not be read, rather than nothing", async () => {
    stateDown = true;
    const screen = await renderApp(editor);
    const state = screen.getByRole("region", { name: "État" });
    await expect.element(state.getByText(/^Dev n'a pas pu se lire\./), SOON).toBeVisible();
    await expect.element(state.getByText(/^Elles n'ont pas pu se lire\./), SOON).toBeVisible();
    expect(state.element().textContent).not.toContain("Pas encore");
  });

  it("says only the checks in a project without Dev", async () => {
    project = withProduction(false);
    checks = [];
    const screen = await renderApp(editor);
    const state = screen.getByRole("region", { name: "État" });
    await expect.element(state.getByText(/^Pas encore lancées/)).toBeVisible();
    expect(state.element().textContent).not.toContain("Dev");
  });
});

describe("the drafts of a branch that is gone (ADR 0019)", () => {
  const OLD = { branch: "feature/old", files: 2, updatedAt: "2026-12-07T10:00:00.000Z" };

  it("moves them to a branch of the repository, after saying why one was refused", async () => {
    let gone = [OLD];
    const asked: object[] = [];
    let refuse = true;
    worker.use(
      http.get("*/projects/:projectId/repository/drafts/gone", () =>
        HttpResponse.json({ branches: gone }),
      ),
      http.post("*/projects/:projectId/repository/drafts/rebranch", async ({ request }) => {
        asked.push((await request.json()) as object);
        if (refuse) {
          refuse = false;
          return HttpResponse.json(
            { statusCode: 409, problem: "file_exists", message: "has a draft of README.md" },
            { status: 409 },
          );
        }
        gone = [];
        return HttpResponse.json({ moved: 2 });
      }),
    );
    const screen = await renderApp(editor);
    const card = screen.getByRole("region", { name: "Brouillons d'une branche disparue" });
    await expect.element(card.getByText("feature/old")).toBeVisible();
    await expect.element(card.getByText(/^2 fichiers · enregistré/)).toBeVisible();

    await card.getByRole("button", { name: "Déplacer vers…" }).click();
    const dialog = screen.getByRole("dialog", { name: "Déplacer les brouillons de feature/old" });
    await dialog.getByRole("combobox", { name: "Vers la branche" }).selectOptions("feature/notify");
    await dialog.getByRole("button", { name: "Déplacer" }).click();
    await expect
      .element(
        dialog
          .getByRole("alert")
          .getByText(/^La branche feature\/notify a déjà un brouillon d'un de ces fichiers/),
      )
      .toBeVisible();

    await dialog.getByRole("button", { name: "Déplacer" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(asked).toEqual([
      { from: "feature/old", to: "feature/notify" },
      { from: "feature/old", to: "feature/notify" },
    ]);
    // The branch they went to opens, and the card goes with the last of them.
    await expect
      .poll(() => screen.router.state.location.search)
      .toEqual({
        branch: "feature/notify",
      });
    await expect.element(card).not.toBeInTheDocument();
  });

  it("offers no protected branch to move them to", async () => {
    project = withProduction(true);
    worker.use(
      http.get("*/projects/:projectId/repository/drafts/gone", () =>
        HttpResponse.json({ branches: [OLD] }),
      ),
    );
    const screen = await renderApp(`${editor}?branch=feature/notify`);
    await screen
      .getByRole("region", { name: "Brouillons d'une branche disparue" })
      .getByRole("button", { name: "Déplacer vers…" })
      .click();
    const branch = screen.getByRole("combobox", { name: "Vers la branche" });
    await expect.element(branch.getByRole("option", { name: "main (protégée)" })).toBeDisabled();
    await expect.element(branch).toHaveValue("feature/notify");
  });

  it("gives them up once asked, and keeps them when not", async () => {
    let gone = [OLD];
    const given: string[] = [];
    worker.use(
      http.get("*/projects/:projectId/repository/drafts/gone", () =>
        HttpResponse.json({ branches: gone }),
      ),
      http.delete("*/projects/:projectId/repository/drafts/branch", ({ request }) => {
        given.push(new URL(request.url).searchParams.get("branch")!);
        gone = [];
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const screen = await renderApp(editor);
    const card = screen.getByRole("region", { name: "Brouillons d'une branche disparue" });
    await card.getByRole("button", { name: "Abandonner" }).click();
    const asked = screen.getByRole("alertdialog", {
      name: "Abandonner les brouillons de feature/old ?",
    });
    await asked.getByRole("button", { name: "Garder les brouillons" }).click();
    await expect.element(asked).not.toBeInTheDocument();
    expect(given).toEqual([]);

    await card.getByRole("button", { name: "Abandonner" }).click();
    await screen.getByRole("button", { name: "Abandonner les brouillons" }).click();
    await expect.element(card).not.toBeInTheDocument();
    expect(given).toEqual(["feature/old"]);
  });

  it("says they could not be read, rather than none", async () => {
    worker.use(http.get("*/projects/:projectId/repository/drafts/gone", down));
    const screen = await renderApp(editor);
    await expect
      .element(
        screen.getByText(/^Les brouillons des branches disparues n'ont pas pu être lus/),
        SOON,
      )
      .toBeVisible();
  });
});
