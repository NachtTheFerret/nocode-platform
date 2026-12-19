import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Job } from "#src/api/generated/api.schemas";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

// The lockfile of a branch, which the tool writes after a commit that changed a package.json
// (L13, L14): its badge in the editor, while it is written and when it could not be.

const HEAD = "4e1f0c2d3b5a69788796a5b4c3d2e1f001234567";
const SOON = { timeout: 5000 };
const FAILED = "Paquets en échec : pnpm-lock.yaml n'est pas à jour";

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(linkedRepository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({ branch: "main", head: HEAD, drafts: [] }),
  ),
  http.get("*/projects/:projectId/repository/index", () =>
    HttpResponse.json({ branch: "main", head: HEAD, elements: [], problems: [] }),
  ),
  http.get("*/projects/:projectId/repository/tree", () =>
    HttpResponse.json({ branch: "main", head: HEAD, path: "", entries: [] }),
  ),
);

type Status = Job["steps"][number]["status"];

/** A lockfile job, its three steps in the states given. */
function lockfile(status: Job["status"], steps: [Status, Status, Status], output = ""): Job {
  return {
    id: "0198f0b2-0000-7000-8000-0000000000bc",
    kind: "lockfile",
    branch: "main",
    commit: HEAD,
    status,
    createdAt: "2026-12-15T10:00:00.000Z",
    startedAt: "2026-12-15T10:00:00.000Z",
    endedAt: status === "running" ? null : "2026-12-15T10:01:00.000Z",
    steps: (["checkout", "lock", "commit"] as const).map((name, index) => ({
      name,
      status: steps[index]!,
      startedAt: "2026-12-15T10:00:00.000Z",
      endedAt: null,
      exitCode: steps[index] === "failed" ? 1 : null,
      output: steps[index] === "failed" ? output : "",
    })),
  };
}

const refused = () =>
  lockfile("failed", ["passed", "failed", "skipped"], "ERR_PNPM_FETCH_404 GET /nanoide: Not Found");

/** The jobs of the branch: the lockfile's as `jobs` gives them, none of the other kinds. */
function serve(jobs: () => Job[]) {
  worker.use(
    http.get("*/projects/:projectId/repository/jobs", ({ request }) =>
      HttpResponse.json({
        jobs: new URL(request.url).searchParams.get("kind") === "lockfile" ? jobs() : [],
      }),
    ),
  );
}

async function openEditor() {
  const screen = await renderApp("/projects/boutique/editor?branch=main");
  const state = screen.getByRole("group", { name: "État de la branche main" });
  await expect.element(state.getByRole("button", { name: /^Non vérifiée/ }), SOON).toBeVisible();
  return { screen, state };
}

describe("the lockfile of the branch", () => {
  it("says nothing when there is none to write, nor once it is written", async () => {
    let reads = 0;
    serve(() => {
      reads += 1;
      return [lockfile("passed", ["passed", "passed", "passed"])];
    });

    const { state } = await openEditor();

    await expect.poll(() => reads).toBeGreaterThan(0);
    await expect.element(state.getByRole("button", { name: /paquets/i })).not.toBeInTheDocument();
  });

  it("says why the checks and Dev fail when a package does not resolve, with what pnpm wrote", async () => {
    serve(() => [refused()]);
    const { screen, state } = await openEditor();

    await state.getByRole("button", { name: FAILED }).click();

    const popup = screen.getByRole("dialog", { name: "Paquets de la branche main" });
    await expect
      .element(popup.getByText(/les vérifications et Dev échouent à l'installation/))
      .toBeVisible();
    await popup.getByRole("button", { name: "Voir le détail des paquets" }).click();
    const detail = screen.getByRole("dialog", { name: "Paquets de main" });
    await expect.element(detail.getByText(/ERR_PNPM_FETCH_404 GET \/nanoide/)).toBeVisible();
    await expect.element(detail.getByText("Versions des paquets (pnpm)")).toBeVisible();
    await expect.element(detail.getByText("Commit de pnpm-lock.yaml")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(state.getByRole("button", { name: FAILED })).toHaveFocus();
  });

  it("writes it again on « Relancer », says where it is, then leaves once it is done", async () => {
    let jobs = [refused()];
    const sent: unknown[] = [];
    serve(() => jobs);
    worker.use(
      http.post("*/projects/:projectId/repository/lockfile", async ({ request }) => {
        sent.push(await request.json());
        jobs = [lockfile("running", ["passed", "running", "pending"])];
        return HttpResponse.json(jobs[0], { status: 202 });
      }),
    );
    const { screen, state } = await openEditor();
    await state.getByRole("button", { name: FAILED }).click();

    await screen.getByRole("button", { name: "Relancer la mise à jour des paquets" }).click();

    await expect
      .element(screen.getByRole("status").filter({ hasText: "pnpm-lock.yaml" }), SOON)
      .toHaveTextContent("Mise à jour de pnpm-lock.yaml en cours : versions des paquets (pnpm)");
    expect(sent).toEqual([{ branch: "main" }]);
    jobs = [lockfile("passed", ["passed", "passed", "passed"])];
    await expect
      .element(state.getByRole("button", { name: /paquets|pnpm-lock/i }), SOON)
      .not.toBeInTheDocument();
  });

  // The explorer kept the tree it had read, pnpm-lock.yaml missing until a reload (#459).
  it("has the explorer read the branch again once the lockfile is committed", async () => {
    let jobs = [lockfile("running", ["passed", "running", "pending"])];
    serve(() => jobs);
    let committed = false;
    const file = (path: string) => ({ name: path, path, type: "file" as const, size: 12 });
    worker.use(
      http.get("*/projects/:projectId/repository/tree", () =>
        HttpResponse.json({
          branch: "main",
          head: HEAD,
          path: "",
          entries: committed
            ? [file("package.json"), file("pnpm-lock.yaml")]
            : [file("package.json")],
        }),
      ),
    );
    const { screen } = await openEditor();
    const tree = screen.getByRole("tree");
    await expect.element(tree.getByRole("treeitem", { name: "package.json" })).toBeVisible();
    expect(tree.getByRole("treeitem", { name: /^pnpm-lock\.yaml/ }).elements()).toEqual([]);

    committed = true;
    jobs = [lockfile("passed", ["passed", "passed", "passed"])];
    await expect
      .element(tree.getByRole("treeitem", { name: /^pnpm-lock\.yaml/ }), SOON)
      .toBeVisible();
  });

  it("says why it was not started again", async () => {
    serve(() => [refused()]);
    worker.use(
      http.post("*/projects/:projectId/repository/lockfile", () =>
        HttpResponse.json(
          { statusCode: 503, problem: "executor_unavailable", message: "down" },
          { status: 503 },
        ),
      ),
    );
    const { screen, state } = await openEditor();
    await state.getByRole("button", { name: FAILED }).click();

    await screen.getByRole("button", { name: "Relancer la mise à jour des paquets" }).click();

    const popup = screen.getByRole("dialog", { name: "Paquets de la branche main" });
    await expect.element(popup.getByText(/serveur d'exécution/)).toBeVisible();
    await expect
      .element(popup.getByRole("button", { name: "Relancer la mise à jour des paquets" }))
      .toBeEnabled();
  });
});
