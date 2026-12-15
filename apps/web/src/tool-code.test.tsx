import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { ToolCode } from "#src/api/generated/api.schemas";
import { setPreferences } from "#src/lib/preferences";
import { localRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

// « Code de l'outil », in the settings of a project (ADR 0030, K2).

const worker = mockApi();

const PAGE = `/projects/${project.slug}/settings?tab=repository`;
const ADA = { name: "Ada", email: "ada@example.com" };
const [HEAD, BASE, UPDATE] = ["a", "b", "c"].map((letter) => letter.repeat(40)) as [
  string,
  string,
  string,
];
const ENGINE = "packages/workflow/src/engine.ts";
const ADMIN = "apps/api/src/admin/admin.controller.ts";

const outdated = (more: Partial<ToolCode> = {}): ToolCode => ({
  state: "outdated",
  branch: "dev",
  head: HEAD,
  merge: { base: BASE, update: UPDATE },
  files: {
    total: 2,
    items: [
      { path: "package.json", status: "modified" },
      { path: "packages/workflow/src/wake.ts", status: "added" },
    ],
  },
  conflicts: [],
  lockfile: false,
  request: null,
  ...more,
});

/** Serves the repository with `main` and `dev`, the branch of Dev, and what each has of the tool. */
function serve(of: (branch: string) => ToolCode, answer?: () => Response) {
  const asked: string[] = [];
  const sent: unknown[] = [];
  worker.use(
    getListProjectsMockHandler({
      projects: [
        {
          ...project,
          environments: [{ ...project.environments[0]!, branch: "dev", deployedByTool: true }],
        },
      ],
    }),
    http.get("*/projects/:projectId/repository", () =>
      HttpResponse.json({
        ...localRepository,
        workspace: {
          defaultBranch: "main",
          branches: ["dev", "main"].map((name) => ({ name, head: HEAD })),
        },
      }),
    ),
    http.get("*/projects/:projectId/repository/tool-code", ({ request }) => {
      const branch = new URL(request.url).searchParams.get("branch")!;
      asked.push(branch);
      return HttpResponse.json(of(branch));
    }),
    http.get("*/projects/:projectId/repository/tool-code/conflict", ({ request }) => {
      const query = Object.fromEntries(new URL(request.url).searchParams);
      expect(query).toMatchObject({ branch: "dev", base: BASE, update: UPDATE });
      return HttpResponse.json({
        path: query.path,
        base: "export const tries = 1;\n",
        source: "export const tries = 2;\n",
        target: "export const tries = 3;\n",
        merged:
          "<<<<<<< dev\nexport const tries = 2;\n=======\nexport const tries = 3;\n>>>>>>> outil\n",
      });
    }),
    http.post("*/projects/:projectId/repository/tool-code", async ({ request }) => {
      sent.push(await request.json());
      return (
        answer?.() ??
        HttpResponse.json(
          { branch: "mise-a-jour-outil", commit: UPDATE, request: 7, refusal: null },
          { status: 201 },
        )
      );
    }),
  );
  return { asked, sent };
}

async function openDialog() {
  setPreferences({ author: ADA });
  const screen = await renderApp(PAGE, { keepPreferences: true });
  await screen.getByRole("button", { name: "Mettre à jour le code de l'outil" }).click();
  const dialog = screen.getByRole("dialog", { name: "Mettre à jour le code de l'outil" });
  return {
    screen,
    dialog,
    save: dialog.getByRole("button", { name: "Ouvrir la demande de fusion" }),
  };
}

const conflict = (path: string, revision = "1") => ({
  path,
  base: "text" as const,
  source: "text" as const,
  target: "text" as const,
  settles: true,
  revision,
});

describe("the code of the tool in a project, brought up to date (K2)", () => {
  it("compares the branch Dev runs, shows what changes, and goes to the request it opens", async () => {
    const { asked, sent } = serve(() => outdated());
    // Where it goes: the page of the request, which these tests do not read.
    worker.use(
      http.get("*/projects/:projectId/merge-requests/7", () =>
        HttpResponse.json(
          { statusCode: 404, problem: "not_found", message: "No merge request #7" },
          { status: 404 },
        ),
      ),
    );
    const { screen, dialog, save } = await openDialog();
    await expect.element(dialog.getByRole("combobox")).toHaveValue("dev");
    await dialog.getByText("2 fichiers changent sans conflit").click();
    await expect
      .element(dialog.getByRole("listitem").first())
      .toHaveTextContent("package.jsonmodifié");
    expect(dialog.getByText(/pnpm install/).query()).toBeNull();
    await save.click();
    await expect
      .element(screen.getByRole("heading", { name: "Demande de fusion #7" }))
      .toBeVisible();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(sent).toEqual([
      { branch: "dev", head: HEAD, base: BASE, update: UPDATE, author: ADA, files: [] },
    ]);
    // Compared once: the whole project is written again for it.
    expect(asked).toEqual(["dev"]);
  });

  it("waits for each conflict to be settled, and says a lockfile to make again", async () => {
    const { sent } = serve(() =>
      outdated({ conflicts: [conflict(ENGINE), conflict(ADMIN)], lockfile: true }),
    );
    const { dialog, save } = await openDialog();
    await expect.element(save).toBeDisabled();
    await expect.element(dialog.getByText(/lancez « pnpm install » sur sa branche/)).toBeVisible();
    await expect
      .element(dialog.getByRole("region", { name: "La version de l'outil aujourd'hui" }))
      .toMatchTextContent(/tries = 3/);
    await expect
      .element(dialog.getByRole("region", { name: "dev (votre version)" }))
      .toMatchTextContent(/tries = 2/);
    await dialog.getByRole("button", { name: "Garder la version de l'outil" }).click();
    const files = dialog.getByRole("list", { name: "Conflits à régler" });
    await expect.element(files).toMatchTextContent(/Comme la version de l'outil/);

    // A text with git's marks, the tool's named as it names them, is not settled.
    await files.getByRole("button", { name: /admin\.controller\.ts/ }).click();
    await dialog.getByRole("button", { name: "Écrire le texte" }).click();
    await expect.element(files).toMatchTextContent(/Marques à retirer/);
    await expect.element(save).toBeDisabled();
    await dialog.getByRole("button", { name: "Garder dev" }).click();
    await save.click();
    await expect.poll(() => sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      files: [
        { path: ENGINE, keep: "target" },
        { path: ADMIN, keep: "source" },
      ],
    });
  });

  it("says when there is nothing to take, what the tool did not write, and an update that waits", async () => {
    serve((branch) =>
      branch === "dev"
        ? outdated({ request: 4 })
        : outdated({ state: "up_to_date", branch, merge: null, files: { total: 0, items: [] } }),
    );
    const { screen, dialog, save } = await openDialog();
    await expect.element(dialog.getByRole("link", { name: "demande #4" })).toBeVisible();
    expect(save.query()).toBeNull();
    await dialog.getByRole("combobox").selectOptions("main");
    await expect.element(dialog.getByText("Le code de l'outil est à jour sur main.")).toBeVisible();
    await screen.unmount();

    serve((branch) => outdated({ state: "foreign", branch, merge: null }));
    const foreign = await openDialog();
    await expect
      .element(foreign.dialog.getByText(/L'outil n'a pas écrit le code de dev/))
      .toBeVisible();
  });

  it("compares again a branch that moved, the choices kept where the file stayed the same", async () => {
    let revision = "1";
    const { asked } = serve(
      () => outdated({ conflicts: [conflict(ENGINE), conflict(ADMIN, revision)] }),
      () => {
        revision = "2";
        return HttpResponse.json(
          { statusCode: 409, problem: "branch_moved", message: "moved" },
          { status: 409 },
        );
      },
    );
    const { dialog, save } = await openDialog();
    await dialog.getByRole("button", { name: "Garder dev" }).click();
    await dialog.getByRole("button", { name: /admin\.controller\.ts/ }).click();
    await dialog.getByRole("button", { name: "Garder dev" }).click();
    await save.click();
    await expect
      .element(dialog.getByRole("alert"))
      .toMatchTextContent(/dev a changé entre-temps : la comparaison est refaite/);
    await expect.poll(() => asked).toEqual(["dev", "dev"]);
    await expect.element(dialog.getByText("Réglés : 1 sur 2")).toBeVisible();
  });

  it("says the branch it made when its request could not be opened, and the server's refusal", async () => {
    serve(
      () => outdated(),
      () =>
        HttpResponse.json(
          {
            branch: "mise-a-jour-outil",
            commit: UPDATE,
            request: null,
            refusal: { problem: "remote_auth" },
          },
          { status: 201 },
        ),
    );
    const { screen, dialog, save } = await openDialog();
    await save.click();
    await expect
      .element(dialog.getByRole("alert"))
      .toMatchTextContent(/La branche mise-a-jour-outil est prête, mais sa demande de fusion/);
    await expect
      .element(dialog.getByRole("link", { name: "Voir les demandes de fusion" }))
      .toBeVisible();
    await screen.unmount();

    serve(
      () => outdated(),
      () =>
        HttpResponse.json(
          { statusCode: 503, problem: "executor_unavailable", message: "down" },
          { status: 503 },
        ),
    );
    const refused = await openDialog();
    await refused.save.click();
    await expect.element(refused.dialog.getByRole("alert")).toBeVisible();
    await expect.element(refused.save).toBeEnabled();
  });
});
