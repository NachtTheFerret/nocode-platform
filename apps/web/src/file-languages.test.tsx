// The files that are not code in the editor (lot 6 of the big test): a YAML file, a Markdown file,
// an environment file and a Dockerfile are coloured as code is, and the status bar names them.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository } from "#src/api/generated/api.schemas";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const SHA = "a".repeat(40);
const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};
const SOON = { timeout: 5000 };

const files: Record<string, string> = {
  "docker/compose.yaml": 'services:\n  db:\n    image: "postgres:18"\n',
  "README.md": "# Boutique\n\nUne **API** et son `README`.\n",
  "apps/api/.env.example": "# Postgres\nDATABASE_URL=postgres://localhost:5432/shop\n",
  "apps/api/Dockerfile": "# The API\nFROM node:24-alpine\n",
  "packages/db/migrations/20261214000000_reference/migration.sql":
    'ALTER TABLE "chantiers" ADD COLUMN "reference" text DEFAULT \'C-0001\' NOT NULL;\n',
};

/** The drafts the fake API keeps, by path: none here. */
const drafts = new Map<string, string>();

const draftBody = (path: string, content: string) => ({
  branch: "main",
  path,
  content,
  base: HEAD,
  baseSha: SHA,
  updatedAt: "2026-12-07T10:00:00.000Z",
});

mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({
      branch: "main",
      head: HEAD,
      drafts: [...drafts.keys()].map((path) => ({
        path,
        kind: "modified",
        base: HEAD,
        baseSha: SHA,
        updatedAt: "2026-12-07T10:00:00.000Z",
        stale: false,
        conflicted: false,
      })),
    }),
  ),
  http.get("*/projects/:projectId/repository/drafts/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const content = drafts.get(path);
    return content === undefined
      ? HttpResponse.json(
          { statusCode: 404, problem: "not_found", message: "No draft" },
          { status: 404 },
        )
      : HttpResponse.json(draftBody(path, content));
  }),
  http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
    const body = (await request.json()) as { path: string; content: string };
    drafts.set(body.path, body.content);
    return HttpResponse.json(draftBody(body.path, body.content));
  }),
  http.get("*/projects/:projectId/repository/index", () =>
    HttpResponse.json({ branch: "main", head: HEAD, truncated: false, elements: [], problems: [] }),
  ),
  http.get("*/projects/:projectId/repository/tree", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path") ?? "";
    return HttpResponse.json({ branch: "main", path, entries: [] });
  }),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const content = files[path];
    return content === undefined
      ? HttpResponse.json(
          { statusCode: 404, problem: "not_found", message: "No file" },
          { status: 404 },
        )
      : HttpResponse.json({
          branch: "main",
          path,
          sha: SHA,
          commit: HEAD,
          size: content.length,
          encoding: "utf-8",
          content,
        });
  }),
);

const editor = "/projects/boutique/editor";

/** A colour of the theme as the browser computes it. */
function colour(value: string) {
  const probe = document.createElement("div");
  probe.style.color = value;
  document.body.append(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();
  return computed;
}

/** The piece of the editor's text with this text, once coloured. */
const piece = (text: string) =>
  [...document.querySelectorAll(".cm-content span")].find(
    (span) => span.textContent?.trim() === text,
  );

describe("the files that are not code (lot 6)", () => {
  it.each([
    { path: "docker/compose.yaml", name: "YAML", token: "services", style: "var(--code-key)" },
    {
      path: "docker/compose.yaml",
      name: "YAML",
      token: '"postgres:18"',
      style: "var(--code-string)",
    },
    { path: "README.md", name: "Markdown", token: "Boutique", style: "var(--code-key)" },
    { path: "README.md", name: "Markdown", token: "README", style: "var(--code-number)" },
    {
      path: "apps/api/.env.example",
      name: "Variables d'environnement",
      token: "DATABASE_URL",
      style: "var(--code-key)",
    },
    {
      path: "apps/api/.env.example",
      name: "Variables d'environnement",
      token: "postgres://localhost:5432/shop",
      style: "var(--code-string)",
    },
    {
      path: "apps/api/Dockerfile",
      name: "Dockerfile",
      token: "FROM",
      style: "var(--code-literal)",
    },
    {
      path: "packages/db/migrations/20261214000000_reference/migration.sql",
      name: "SQL",
      token: "ALTER",
      style: "var(--code-literal)",
    },
    {
      path: "packages/db/migrations/20261214000000_reference/migration.sql",
      name: "SQL",
      token: "'C-0001'",
      style: "var(--code-string)",
    },
  ])(
    "colours $token in $path, which the status bar names $name",
    async ({ path, name, token, style }) => {
      const screen = await renderApp(`${editor}?path=${path}`);
      // The last: a Dockerfile is named so in the heading too, above the status bar.
      await expect.element(screen.getByText(name, { exact: true }).last(), SOON).toBeVisible();
      await expect.poll(() => piece(token), SOON).toBeTruthy();
      expect(getComputedStyle(piece(token)!).color).toBe(colour(style));
    },
  );

  it("says above a migration what it is, and when to change it no more (test of 2026-12-14, J33)", async () => {
    const screen = await renderApp(
      `${editor}?path=packages/db/migrations/20261214000000_reference/migration.sql`,
    );
    await expect
      .element(screen.getByText(/^Migration écrite par drizzle-kit au commit/), SOON)
      .toBeVisible();
    await expect
      .element(screen.getByText(/ne la modifiez plus : écrivez-en une nouvelle\.$/))
      .toBeVisible();
  });

  it("draws a Markdown heading bold and its strong words bold, in the editor", async () => {
    await renderApp(`${editor}?path=README.md`);
    await expect.poll(() => piece("Boutique"), SOON).toBeTruthy();
    expect(getComputedStyle(piece("Boutique")!).fontWeight).toBe("600");
    expect(getComputedStyle(piece("API")!).fontWeight).toBe("600");
  });
});
