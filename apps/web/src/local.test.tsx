import "./styles.css";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";

import { getListProjectsQueryKey } from "#src/api/generated/api";
import {
  getListProjectsMockHandler,
  getReadEnvironmentPlanMockHandler,
} from "#src/api/generated/api.msw";
import type { AdminMeta, Project } from "#src/api/generated/api.schemas";
import { forgetLocal, forgetLocalHealth, localAnswer } from "#src/lib/local/relay";
import { createQueryClient } from "#src/query-client";
import {
  engine,
  health,
  linkedRepository,
  LOCAL,
  localRepository,
  MAIN_API,
  meta,
  ORDER,
  orderRows,
  project,
  PROJECT,
  RUN,
  tables,
  workflows,
} from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const KEY = "a-local-admin-key-of-forty-characters-xx";
const ADMIN = "http://localhost:3000/admin/v1";

/** Boutique, whose Local is read by this browser at http://localhost:3000. */
const boutique: Project = {
  ...project,
  environments: project.environments.map((environment) =>
    environment.id === LOCAL
      ? {
          ...environment,
          readByBrowser: true,
          deployments: [{ applicationId: MAIN_API, url: "http://localhost:3000", keySetAt: null }],
        }
      : environment,
  ),
};

const SITE = "0198f0b2-0000-7000-8000-0000000000aa";
const PAGE = "http://localhost:5173";

/** Boutique with a web app too, which its Local deploys at http://localhost:5173. */
const withSite: Project = {
  ...boutique,
  applications: [
    ...boutique.applications,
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
  environments: boutique.environments.map((environment) =>
    environment.id === LOCAL
      ? {
          ...environment,
          deployments: [
            ...environment.deployments,
            { applicationId: SITE, url: PAGE, keySetAt: null },
          ],
        }
      : environment,
  ),
};

const localMeta: AdminMeta = {
  ...meta,
  revision: 4,
  features: [...meta.features],
  app: { id: "api" },
};

/** What the tool was asked of Local, which it must never be; and what Local was asked, with its key. */
let toTool: string[] = [];
let toLocal: { path: string; authorization: string | null }[] = [];

const worker = mockApi(
  getListProjectsMockHandler({ projects: [boutique] }),
  getReadEnvironmentPlanMockHandler({ applications: [] }),
  http.get(`*/projects/:projectId/environments/${LOCAL}/*`, ({ request }) => {
    toTool.push(new URL(request.url).pathname);
    return HttpResponse.json({ statusCode: 409, message: "Read by the browser" }, { status: 409 });
  }),
  http.get(`${ADMIN}/*`, ({ request }) => {
    const url = new URL(request.url);
    const authorization = request.headers.get("authorization");
    toLocal.push({ path: url.pathname, authorization });
    if (authorization !== `Bearer ${KEY}`) {
      return HttpResponse.json({ statusCode: 401 }, { status: 401 });
    }
    switch (url.pathname.slice("/admin/v1/".length)) {
      case "meta":
        return HttpResponse.json(localMeta);
      case "workflows":
        return HttpResponse.json(workflows);
      case "engine":
        return HttpResponse.json(engine);
      default:
        return HttpResponse.json({ statusCode: 404 }, { status: 404 });
    }
  }),
);

const page = "/projects/boutique/environments/local";

beforeEach(() => {
  toTool = [];
  toLocal = [];
  localStorage.clear();
  forgetLocal();
});

describe("Local, read by this browser", () => {
  it("links the project on this machine with its key, kept in this browser only", async () => {
    const screen = await renderApp(page);
    const card = screen.getByRole("region", { name: "Relier votre projet local" });
    await expect.element(card.getByText("API principale sur le port 3000.")).toBeVisible();

    const field = card.getByLabelText("3. Collez la clé d'administration locale");
    await field.fill("trop courte");
    await card.getByRole("button", { name: "Relier" }).click();
    await expect.element(card.getByText(/32 caractères au moins/)).toBeVisible();

    await field.fill(KEY);
    await card.getByRole("button", { name: "Relier" }).click();
    await expect
      .element(screen.getByText(/Sur votre machine · lu par ce navigateur sur/))
      .toBeVisible();
    await expect.element(screen.getByRole("region", { name: "Santé" })).toBeVisible();

    expect(localStorage.getItem(`nocode.local-key.${PROJECT}.${LOCAL}`)).toBe(KEY);
    expect(toLocal.map((call) => call.path)).toContain("/admin/v1/meta");
    expect(toLocal.every((call) => call.authorization === `Bearer ${KEY}`)).toBe(true);
    // Neither its data nor its key went through the tool.
    expect(toTool).toEqual([]);
  });

  // First pass of the staging test of 2026-12-13: a project with no remote was asked to run
  // `pnpm dev` on this machine, where its code cannot be: it lives on the execution server only.
  it("says to link a remote and clone it first when the project has none", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(localRepository)),
    );
    const screen = await renderApp(page);
    const card = screen.getByRole("region", { name: "Relier votre projet local" });

    await expect
      .element(card.getByText("1. Mettez le projet sur votre machine, puis lancez-le"))
      .toBeVisible();
    await expect
      .element(card.getByText(/Son code n'est que sur le serveur d'exécution/))
      .toBeVisible();
    await expect
      .element(card.getByRole("link", { name: "Relier un dépôt distant" }))
      .toHaveAttribute("href", "/projects/boutique/settings?tab=repository");
    await expect
      .element(card.getByText(/^pnpm install\s+pnpm bootstrap\s+pnpm dev$/))
      .toBeVisible();
    // Or its code at once, as it is committed: Local has no branch here, the main one is taken
    // (owner's yes of 2026-12-14).
    const download = card.getByRole("link", { name: "Télécharger le code de main (.zip)" });
    await expect
      .element(download)
      .toHaveAttribute("href", `/api/projects/${PROJECT}/repository/archive?branch=main`);
    await expect.element(download).toHaveAttribute("download");
    await expect.element(card.getByText(/sans les changements pas encore commités/)).toBeVisible();
    // The other steps keep their place.
    await expect
      .element(card.getByLabelText("3. Collez la clé d'administration locale"))
      .toBeVisible();
  });

  it("asks only to run the project when it has a remote", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository", () => HttpResponse.json(linkedRepository)),
    );
    const screen = await renderApp(page);
    const card = screen.getByRole("region", { name: "Relier votre projet local" });

    await expect.element(card.getByText("1. Lancez votre projet sur votre machine")).toBeVisible();
    await expect.element(card.getByText("pnpm dev", { exact: true })).toBeVisible();
    expect(card.getByRole("link", { name: "Relier un dépôt distant" }).query()).toBeNull();
    expect(card.getByRole("link", { name: /^Télécharger le code/ }).query()).toBeNull();
  });

  it("reads Local as up as soon as its key is linked, never with what it read without it", async () => {
    const screen = await renderApp(page);
    const card = screen.getByRole("region", { name: "Relier votre projet local" });
    await expect.element(card).toBeVisible();
    // Read without its key: refused, as the health of the page was, and shared a few seconds.
    const before = await localAnswer(`/projects/${PROJECT}/environments/${LOCAL}/health`, {});
    expect((await before!.json()).applications).toEqual([
      expect.objectContaining({ state: "refused" }),
    ]);
    const main = document.querySelector("#main")!;
    let refused = false;
    const observer = new MutationObserver(() => {
      refused ||= main.textContent?.includes("Clé refusée") ?? false;
    });
    observer.observe(main, { childList: true, subtree: true, characterData: true });
    onTestFinished(() => observer.disconnect());

    await card.getByLabelText("3. Collez la clé d'administration locale").fill(KEY);
    await card.getByRole("button", { name: "Relier" }).click();

    const applications = screen.getByRole("region", { name: "Applications" });
    await expect.element(applications.getByText("Répond")).toBeVisible();
    expect(refused).toBe(false);
  });

  it("reads Local again once its key is linked in another tab", async () => {
    await renderApp(page);
    const health = `/projects/${PROJECT}/environments/${LOCAL}/health`;
    await expect.poll(() => localAnswer(health, {})).toBeDefined();
    const before = await (await localAnswer(health, {}))!.json();
    expect(before.applications).toEqual([expect.objectContaining({ state: "refused" })]);

    // Another tab keeps the key: this one hears of it by the storage event, within the 5 s the
    // health read without it is shared.
    const name = `nocode.local-key.${PROJECT}.${LOCAL}`;
    localStorage.setItem(name, KEY);
    window.dispatchEvent(new StorageEvent("storage", { key: name, newValue: KEY }));
    const after = await (await localAnswer(health, {}))!.json();

    expect(after.applications).toEqual([expect.objectContaining({ state: "up" })]);
    expect(toTool).toEqual([]);
  });

  it("reads a web app of Local by its page, and a page that does not answer leaves its API as read", async () => {
    worker.use(
      getListProjectsMockHandler({ projects: [withSite] }),
      http.get(
        `${PAGE}/`,
        () => new HttpResponse("<!doctype html>", { headers: { "content-type": "text/html" } }),
      ),
    );
    localStorage.setItem(`nocode.local-key.${PROJECT}.${LOCAL}`, KEY);
    await renderApp(page);
    const health = `/projects/${PROJECT}/environments/${LOCAL}/health`;
    await expect.poll(() => localAnswer(health, {})).toBeDefined();

    forgetLocalHealth(LOCAL);
    const up = await (await localAnswer(health, {}))!.json();
    worker.use(http.get(`${PAGE}/`, () => HttpResponse.error()));
    forgetLocalHealth(LOCAL);
    const down = await (await localAnswer(health, {}))!.json();

    expect(up.applications).toEqual([
      expect.objectContaining({ applicationId: MAIN_API, state: "up" }),
      expect.objectContaining({ applicationId: SITE, state: "up" }),
    ]);
    expect(down.applications).toEqual([
      expect.objectContaining({ applicationId: MAIN_API, state: "up" }),
      expect.objectContaining({ applicationId: SITE, state: "unreachable" }),
    ]);
    // What its API said lately still holds: a page that does not answer says nothing of it.
    expect(toLocal.filter((call) => call.path === "/admin/v1/meta")).toHaveLength(1);
    expect(toTool).toEqual([]);
  });

  it("forgets the key of this browser, and asks it again", async () => {
    localStorage.setItem(`nocode.local-key.${PROJECT}.${LOCAL}`, KEY);
    const screen = await renderApp(page);
    await screen.getByRole("button", { name: "Oublier la clé de ce navigateur" }).click();

    await expect
      .element(screen.getByRole("region", { name: "Relier votre projet local" }))
      .toBeVisible();
    expect(localStorage.getItem(`nocode.local-key.${PROJECT}.${LOCAL}`)).toBeNull();
  });

  it("shows its last values, greyed, while nothing answers on this machine", async () => {
    localStorage.setItem(`nocode.local-key.${PROJECT}.${LOCAL}`, KEY);
    localStorage.setItem(`nocode.local-health.${LOCAL}`, JSON.stringify(health));
    worker.use(http.get(`${ADMIN}/*`, () => HttpResponse.error()));
    const screen = await renderApp(page);

    const notice = screen
      .getByRole("alert")
      .filter({ hasText: "Votre projet local ne répond pas" });
    await expect.element(notice).toBeVisible();
    await expect.element(notice.getByText("localhost:3000")).toBeVisible();
    const last = screen.getByRole("group", {
      name: "Dernières valeurs lues de votre projet local",
    });
    await expect.element(last).toBeVisible();
    await expect.element(last.getByRole("region", { name: "Santé" })).toBeVisible();
    expect(toTool).toEqual([]);
  });

  it("answers as the API of the tool: the problem of Local, a 404 for what is not there", async () => {
    // The list of the projects makes it known, without a page: a read of the test, asked while one
    // of the page's is on its way, would share its answer.
    createQueryClient().setQueryData(getListProjectsQueryKey(), { projects: [boutique] });

    const refused = (await localAnswer(`/projects/${PROJECT}/environments/${LOCAL}/meta`, {}))!;
    expect(refused.status).toBe(424);
    expect(await refused.json()).toMatchObject({ problem: "refused" });

    localStorage.setItem(`nocode.local-key.${PROJECT}.${LOCAL}`, KEY);
    const answered = (await localAnswer(`/projects/${PROJECT}/environments/${LOCAL}/meta`, {}))!;
    expect(answered.status).toBe(200);
    expect(await answered.json()).toMatchObject({ revision: 4, app: { id: "api" } });

    // Stopped: what it said a moment ago no longer stands, once a call failed.
    worker.use(http.get(`${ADMIN}/*`, () => HttpResponse.error()));
    const stopped = (await localAnswer(
      `/projects/${PROJECT}/environments/${LOCAL}/workflows`,
      {},
    ))!;
    expect(await stopped.json()).toMatchObject({ problem: "unreachable" });
    const asleep = (await localAnswer(`/projects/${PROJECT}/environments/${LOCAL}/meta`, {}))!;
    expect(asleep.status).toBe(424);
    expect(await asleep.json()).toMatchObject({ problem: "unreachable" });
    worker.resetHandlers();

    const missing = (await localAnswer(
      `/projects/${PROJECT}/environments/${LOCAL}/applications/${PROJECT}/routes`,
      {},
    ))!;
    expect(missing.status).toBe(404);
    // Another environment, or a write: the API of the tool.
    expect(
      await localAnswer(
        `/projects/${PROJECT}/environments/${project.environments[1]!.id}/meta`,
        {},
      ),
    ).toBeUndefined();
    expect(
      await localAnswer(`/projects/${PROJECT}/environments/${LOCAL}`, { method: "PUT" }),
    ).toBeUndefined();
  });

  it("reads the tables of Local and a page of their rows, the query checked before Local is asked", async () => {
    createQueryClient().setQueryData(getListProjectsQueryKey(), { projects: [boutique] });
    localStorage.setItem(`nocode.local-key.${PROJECT}.${LOCAL}`, KEY);
    const asked: string[] = [];
    worker.use(
      http.get(`${ADMIN}/meta`, () =>
        HttpResponse.json({
          ...localMeta,
          revision: 6,
          features: [...localMeta.features, "tables"],
        }),
      ),
      http.get(`${ADMIN}/tables`, () => HttpResponse.json(tables)),
      http.get(`${ADMIN}/tables/orders/rows`, ({ request }) => {
        asked.push(new URL(request.url).search);
        return HttpResponse.json(orderRows);
      }),
    );
    const base = `/projects/${PROJECT}/environments/${LOCAL}`;
    const filter = JSON.stringify([{ column: "status", op: "eq", value: "paid" }]);

    const described = (await localAnswer(`${base}/tables`, {}))!;
    const page = (await localAnswer(
      `${base}/tables/orders/rows?limit=50&offset=50&filter=${encodeURIComponent(filter)}`,
      {},
    ))!;
    const notJson = (await localAnswer(`${base}/tables/orders/rows?filter=status`, {}))!;
    const notAName = (await localAnswer(`${base}/tables/orders-old/rows`, {}))!;

    expect(await described.json()).toEqual(tables);
    expect(await page.json()).toEqual(orderRows);
    expect(asked.map((search) => Object.fromEntries(new URLSearchParams(search)))).toEqual([
      { limit: "50", offset: "50", filter },
    ]);
    expect([notJson.status, notAName.status]).toEqual([400, 400]);
    expect(toTool).toEqual([]);
  });

  it("reads the statistics of Local, the window checked before Local is asked and its refusal relayed", async () => {
    createQueryClient().setQueryData(getListProjectsQueryKey(), { projects: [boutique] });
    localStorage.setItem(`nocode.local-key.${PROJECT}.${LOCAL}`, KEY);
    const asked: string[] = [];
    const from = "2026-11-10T09:00:00.000Z";
    const runStats = {
      from,
      to: "2026-11-10T10:00:00.000Z",
      bucket: "1h",
      buckets: [from],
      workflows: [
        { slug: "fulfill-order", completed: [2], failed: [1], cancelled: [0], unfinished: [0] },
      ],
    };
    worker.use(
      http.get(`${ADMIN}/meta`, () =>
        HttpResponse.json({
          ...localMeta,
          revision: 8,
          features: [...localMeta.features, "stats"],
        }),
      ),
      http.get(`${ADMIN}/stats/runs`, ({ request }) => {
        const { searchParams } = new URL(request.url);
        asked.push(searchParams.toString());
        return searchParams.has("to") && searchParams.get("to")! <= from
          ? HttpResponse.json(
              { statusCode: 400, message: "The window ends before it starts" },
              { status: 400 },
            )
          : HttpResponse.json(runStats);
      }),
    );
    const base = `/projects/${PROJECT}/environments/${LOCAL}/stats`;

    const runs = (await localAnswer(`${base}/runs?from=${from}&workflow=fulfill-order`, {}))!;
    const refused = (await localAnswer(`${base}/runs?from=${from}&to=${from}`, {}))!;
    const noStart = (await localAnswer(`${base}/runs`, {}))!;
    const tooMany = (await localAnswer(`${base}/steps?from=${from}&limit=51`, {}))!;

    expect(await runs.json()).toEqual(runStats);
    expect(refused.status).toBe(400);
    expect((await refused.json()).message).toMatch(/The window ends before it starts/);
    expect([noStart.status, tooMany.status]).toEqual([400, 400]);
    expect(asked.map((search) => Object.fromEntries(new URLSearchParams(search)))).toEqual([
      { from, workflow: "fulfill-order" },
      { from, to: from },
    ]);
    expect(toTool).toEqual([]);
  });

  it("reads the measures and the log of an API of Local, the query checked before it is asked", async () => {
    createQueryClient().setQueryData(getListProjectsQueryKey(), { projects: [boutique] });
    localStorage.setItem(`nocode.local-key.${PROJECT}.${LOCAL}`, KEY);
    const asked: string[] = [];
    const logs = {
      instance: { id: "instance-1" },
      lines: [],
      first: 1,
      last: 0,
      limits: { lines: 2000, bytes: 1048576, line: 8192 },
    };
    worker.use(
      http.get(`${ADMIN}/meta`, () =>
        HttpResponse.json({
          ...localMeta,
          revision: 9,
          features: [...localMeta.features, "metrics", "logs"],
        }),
      ),
      http.get(`${ADMIN}/logs`, ({ request }) => {
        asked.push(new URL(request.url).search);
        return HttpResponse.json(logs);
      }),
    );
    const base = `/projects/${PROJECT}/environments/${LOCAL}/applications/${MAIN_API}`;

    const read = (await localAnswer(`${base}/logs?after=3&level=warn`, {}))!;
    const badLevel = (await localAnswer(`${base}/logs?level=verbose`, {}))!;
    const badWindow = (await localAnswer(`${base}/metrics?window=7d`, {}))!;
    const elsewhere = (await localAnswer(
      `/projects/${PROJECT}/environments/${LOCAL}/applications/0198f0b2-0000-7000-8000-000000000099/logs`,
      {},
    ))!;

    expect(await read.json()).toEqual(logs);
    expect([badLevel.status, badWindow.status, elsewhere.status]).toEqual([400, 400, 404]);
    expect(asked).toEqual(["?after=3&level=warn"]);
    expect(toTool).toEqual([]);
  });

  /**
   * Local of revision 6, whose writes of the orders are kept as they came; `protect` marks it
   * protected in the list of the projects.
   */
  function writableLocal({ protect = false } = {}) {
    createQueryClient().setQueryData(getListProjectsQueryKey(), {
      projects: [
        {
          ...boutique,
          environments: boutique.environments.map((environment) =>
            environment.id === LOCAL ? { ...environment, protected: protect } : environment,
          ),
        },
      ],
    });
    localStorage.setItem(`nocode.local-key.${PROJECT}.${LOCAL}`, KEY);
    const sent: unknown[] = [];
    worker.use(
      http.get(`${ADMIN}/meta`, () =>
        HttpResponse.json({
          ...localMeta,
          revision: 6,
          features: [...localMeta.features, "tables"],
        }),
      ),
      http.all(`${ADMIN}/tables/orders/rows`, async ({ request }) => {
        sent.push({
          method: request.method,
          type: request.headers.get("content-type"),
          authorization: request.headers.get("authorization"),
          body: await request.json(),
        });
        if (request.method === "DELETE") {
          return HttpResponse.json({ deleted: 1 });
        }
        return HttpResponse.json(
          { row: { id: ORDER, status: "paid" } },
          { status: request.method === "POST" ? 201 : 200 },
        );
      }),
    );
    const rows = `/projects/${PROJECT}/environments/${LOCAL}/tables/orders/rows`;
    const write = async (method: string, body: unknown) =>
      (await localAnswer(rows, {
        method,
        body: typeof body === "string" ? body : JSON.stringify(body),
      }))!;
    return { sent, write };
  }

  it("writes the rows of Local, each once, its body checked before Local is asked", async () => {
    const { sent, write } = writableLocal();

    const added = await write("POST", { values: { status: "paid" } });
    const changed = await write("PATCH", { key: { id: ORDER }, values: { status: "paid" } });
    const deleted = await write("DELETE", { keys: [{ id: ORDER }] });
    const noKey = await write("PATCH", { key: {}, values: { status: "paid" } });
    const notJson = await write("POST", "status=paid");
    // Another write than that of the rows of a table: the tool answers it, not this browser.
    const other = await localAnswer(`/projects/${PROJECT}/environments/${LOCAL}/tables`, {
      method: "POST",
      body: "{}",
    });

    expect([added.status, changed.status, deleted.status]).toEqual([201, 200, 200]);
    expect(await added.json()).toEqual({ row: { id: ORDER, status: "paid" } });
    expect(await deleted.json()).toEqual({ deleted: 1 });
    expect([noKey.status, notJson.status]).toEqual([400, 400]);
    expect(other).toBeUndefined();
    const one = (method: string, body: unknown) => ({
      method,
      type: "application/json",
      authorization: `Bearer ${KEY}`,
      body,
    });
    expect(sent).toEqual([
      one("POST", { values: { status: "paid" } }),
      one("PATCH", { key: { id: ORDER }, values: { status: "paid" } }),
      one("DELETE", { keys: [{ id: ORDER }] }),
    ]);
    expect(toTool).toEqual([]);
  });

  it("adds rows of Local by the hundred and reads by a list of values (revision 15), the body checked before Local is asked", async () => {
    const { sent } = writableLocal();
    const batch: unknown[] = [];
    const asked: string[] = [];
    worker.use(
      http.get(`${ADMIN}/meta`, () =>
        HttpResponse.json({
          ...localMeta,
          revision: 15,
          features: [...localMeta.features, "tables", "rows.in", "rows.batch", "tables.onDelete"],
        }),
      ),
      http.post(`${ADMIN}/tables/orders/rows/batch`, async ({ request }) => {
        batch.push(await request.json());
        return HttpResponse.json(
          {
            rows: [
              { id: ORDER, status: "paid" },
              { id: ORDER, status: "pending" },
            ],
          },
          { status: 201 },
        );
      }),
      http.get(`${ADMIN}/tables/orders/rows`, ({ request }) => {
        asked.push(new URL(request.url).searchParams.get("filter") ?? "");
        return HttpResponse.json(orderRows);
      }),
    );
    const rows = `/projects/${PROJECT}/environments/${LOCAL}/tables/orders/rows`;
    const filter = JSON.stringify([{ column: "id", op: "in", value: [ORDER] }]);

    const added = (await localAnswer(`${rows}/batch`, {
      method: "POST",
      body: JSON.stringify({ rows: [{ status: "paid" }, { status: "pending" }] }),
    }))!;
    const none = (await localAnswer(`${rows}/batch`, {
      method: "POST",
      body: JSON.stringify({ rows: [] }),
    }))!;
    // Rows by the hundred are only added: the tool answers anything else.
    const changed = await localAnswer(`${rows}/batch`, { method: "PATCH", body: "{}" });
    const page = (await localAnswer(`${rows}?filter=${encodeURIComponent(filter)}`, {}))!;

    expect([added.status, none.status, page.status]).toEqual([201, 400, 200]);
    expect(await added.json()).toEqual({
      rows: [
        { id: ORDER, status: "paid" },
        { id: ORDER, status: "pending" },
      ],
    });
    expect(changed).toBeUndefined();
    expect(batch).toEqual([{ rows: [{ status: "paid" }, { status: "pending" }] }]);
    expect(asked).toEqual([filter]);
    expect(sent).toEqual([]);
    expect(toTool).toEqual([]);
  });

  it("says to regenerate a Local before revision 15 asked rows by the hundred or a filter by a list, and asks it neither", async () => {
    const { sent, write } = writableLocal();
    const rows = `/projects/${PROJECT}/environments/${LOCAL}/tables/orders/rows`;
    const filter = JSON.stringify([{ column: "id", op: "in", value: [ORDER] }]);
    const asked: string[] = [];
    worker.use(
      http.get(`${ADMIN}/tables/orders/rows`, ({ request }) => {
        asked.push(new URL(request.url).search);
        return HttpResponse.json(orderRows);
      }),
    );

    const added = (await localAnswer(`${rows}/batch`, {
      method: "POST",
      body: JSON.stringify({ rows: [{ status: "paid" }] }),
    }))!;
    const page = (await localAnswer(`${rows}?filter=${encodeURIComponent(filter)}`, {}))!;

    expect([added.status, page.status]).toEqual([424, 424]);
    expect(await added.json()).toMatchObject({ problem: "outdated" });
    expect(await page.json()).toMatchObject({ problem: "outdated" });
    expect(sent).toEqual([]);
    expect(asked).toEqual([]);
    // Its rows are still written one at a time.
    expect((await write("POST", { values: { status: "paid" } })).status).toBe(201);
    expect(toTool).toEqual([]);
  });

  it("refuses to write the rows of a protected Local, without asking it", async () => {
    const { sent, write } = writableLocal({ protect: true });

    const refused = await write("POST", { values: { status: "paid" } });

    expect(refused.status).toBe(403);
    expect((await refused.json()).message).toMatch(/protected/);
    expect(sent).toEqual([]);
    expect(toTool).toEqual([]);
  });

  /** Local in development, its test mode open unless `open` says otherwise; what it was asked. */
  function testableLocal({ open = true } = {}) {
    createQueryClient().setQueryData(getListProjectsQueryKey(), { projects: [boutique] });
    localStorage.setItem(`nocode.local-key.${PROJECT}.${LOCAL}`, KEY);
    const sent: unknown[] = [];
    worker.use(
      http.get(`${ADMIN}/meta`, () =>
        HttpResponse.json({
          ...localMeta,
          revision: 5,
          features: [...localMeta.features, "meta.app", "test"],
          test: open,
        }),
      ),
      http.all(`${ADMIN}/test/*`, async ({ request }) => {
        const url = new URL(request.url);
        const body = request.method === "GET" ? undefined : await request.json();
        sent.push({
          method: request.method,
          path: url.pathname + url.search,
          authorization: request.headers.get("authorization"),
          ...(body !== undefined && { body }),
        });
        if (url.pathname.endsWith("/advance")) {
          return HttpResponse.json(
            { statusCode: 409, message: "This run neither sleeps nor waits" },
            { status: 409 },
          );
        }
        if (url.pathname.endsWith("/events") && request.method === "POST") {
          return HttpResponse.json({ id: RUN }, { status: 201 });
        }
        if (url.pathname.endsWith("/events")) {
          return HttpResponse.json({ emissions: [], last: null });
        }
        return new HttpResponse(null, { status: 204 });
      }),
    );
    return {
      sent,
      test: `/projects/${PROJECT}/environments/${LOCAL}/applications/${MAIN_API}/test`,
    };
  }

  it("drives the test mode of Local as the tool drives Dev's: each call sent once, what it sends checked first", async () => {
    const { sent, test } = testableLocal();

    const emitted = (await localAnswer(`${test}/events`, {
      method: "POST",
      body: JSON.stringify({ event: "order.created", payload: { order: 7 } }),
    }))!;
    const listed = (await localAnswer(`${test}/events?after=3`, {}))!;
    const reset = (await localAnswer(`${test}/reset`, { method: "POST" }))!;
    const advanced = (await localAnswer(`${test}/runs/${RUN}/advance`, { method: "POST" }))!;
    const noEvent = (await localAnswer(`${test}/events`, {
      method: "POST",
      body: JSON.stringify({ payload: {} }),
    }))!;
    const tooMany = (await localAnswer(`${test}/events?limit=1000`, {}))!;

    expect([emitted.status, listed.status, reset.status, advanced.status]).toEqual([
      201, 200, 204, 409,
    ]);
    expect(await emitted.json()).toEqual({ id: RUN });
    expect(await listed.json()).toEqual({ emissions: [], last: null });
    // What Local refuses, with what it says, as the tool relays Dev's refusals.
    expect((await advanced.json()).message).toBe("This run neither sleeps nor waits");
    expect([noEvent.status, tooMany.status]).toEqual([400, 400]);
    const bearer = `Bearer ${KEY}`;
    expect(sent).toEqual([
      {
        method: "POST",
        path: "/admin/v1/test/events",
        authorization: bearer,
        body: { event: "order.created", payload: { order: 7 } },
      },
      { method: "GET", path: "/admin/v1/test/events?after=3", authorization: bearer },
      { method: "POST", path: "/admin/v1/test/reset", authorization: bearer, body: {} },
      {
        method: "POST",
        path: `/admin/v1/test/runs/${RUN}/advance`,
        authorization: bearer,
        body: {},
      },
    ]);
    expect(toTool).toEqual([]);
  });

  it("calls no route of the test mode of a Local that does not open it: 409", async () => {
    const { sent, test } = testableLocal({ open: false });

    const refused = (await localAnswer(`${test}/reset`, { method: "POST" }))!;

    expect(refused.status).toBe(409);
    expect((await refused.json()).message).toMatch(/^The test mode is not open/);
    expect(sent).toEqual([]);
    expect(toTool).toEqual([]);
  });

  it("sends the actions on a run of Local as the tool sends the others': each once, what it sends checked first", async () => {
    createQueryClient().setQueryData(getListProjectsQueryKey(), { projects: [boutique] });
    localStorage.setItem(`nocode.local-key.${PROJECT}.${LOCAL}`, KEY);
    let revision = 10;
    const sent: unknown[] = [];
    worker.use(
      http.get(`${ADMIN}/meta`, () =>
        HttpResponse.json({
          ...localMeta,
          revision,
          features: revision >= 10 ? [...localMeta.features, "actions"] : localMeta.features,
        }),
      ),
      http.all(`${ADMIN}/runs/:runId/:action`, async ({ request, params }) => {
        sent.push({
          method: request.method,
          path: new URL(request.url).pathname,
          authorization: request.headers.get("authorization"),
          body: await request.json(),
        });
        if (params.action === "relaunch") {
          return HttpResponse.json({ id: ORDER }, { status: 201 });
        }
        if (params.action === "retry") {
          return HttpResponse.json(
            { statusCode: 409, message: "The run is completed: only a failed run is retried" },
            { status: 409 },
          );
        }
        return HttpResponse.json({ id: RUN, status: "paused", stopping: true });
      }),
      http.put(`${ADMIN}/workflows/:slug/enabled`, async ({ request, params }) => {
        const body = (await request.json()) as { enabled: boolean };
        sent.push({ method: "PUT", path: new URL(request.url).pathname, body });
        return HttpResponse.json({ slug: params.slug, enabled: body.enabled });
      }),
    );
    const base = `/projects/${PROJECT}/environments/${LOCAL}/applications/${MAIN_API}`;

    const paused = (await localAnswer(`${base}/runs/${RUN}/pause`, { method: "POST" }))!;
    const relaunched = (await localAnswer(`${base}/runs/${RUN}/relaunch`, { method: "POST" }))!;
    const retried = (await localAnswer(`${base}/runs/${RUN}/retry`, { method: "POST" }))!;
    const cut = (await localAnswer(`${base}/workflows/ship-order/enabled`, {
      method: "PUT",
      body: JSON.stringify({ enabled: false }),
    }))!;
    const noBody = (await localAnswer(`${base}/workflows/ship-order/enabled`, {
      method: "PUT",
      body: "{}",
    }))!;

    expect([paused.status, relaunched.status, retried.status, cut.status, noBody.status]).toEqual([
      200, 201, 409, 200, 400,
    ]);
    expect(await paused.json()).toEqual({ id: RUN, status: "paused", stopping: true });
    expect(await relaunched.json()).toEqual({ id: ORDER });
    expect((await retried.json()).message).toBe(
      "The run is completed: only a failed run is retried",
    );
    expect(await cut.json()).toEqual({ slug: "ship-order", enabled: false });
    const bearer = `Bearer ${KEY}`;
    expect(sent).toEqual([
      ...["pause", "relaunch", "retry"].map((action) => ({
        method: "POST",
        path: `/admin/v1/runs/${RUN}/${action}`,
        authorization: bearer,
        body: {},
      })),
      { method: "PUT", path: "/admin/v1/workflows/ship-order/enabled", body: { enabled: false } },
    ]);

    // A Local generated before revision 10 is not sent the action.
    revision = 9;
    forgetLocal();
    createQueryClient().setQueryData(getListProjectsQueryKey(), { projects: [boutique] });
    sent.length = 0;
    const outdated = (await localAnswer(`${base}/runs/${RUN}/cancel`, { method: "POST" }))!;
    expect(outdated.status).toBe(424);
    expect((await outdated.json()).problem).toBe("outdated");
    expect(sent).toEqual([]);
    expect(toTool).toEqual([]);
  });

  it("holds a route of an environment asked before the list of the projects, never for the tool", async () => {
    // Nothing is known yet of which environment this browser reads.
    const health = `/projects/${PROJECT}/environments/${LOCAL}/health`;
    const early = localAnswer(health, {});
    const controller = new AbortController();
    const dropped = localAnswer(health, { signal: controller.signal });
    controller.abort();
    await expect(dropped).rejects.toBe(controller.signal.reason);

    await renderApp(page);
    const answer = await early;
    expect(answer).toBeDefined();
    expect((await answer!.json()).applications).toEqual([
      expect.objectContaining({ state: "refused" }),
    ]);
    expect(toTool).toEqual([]);
  });
});
