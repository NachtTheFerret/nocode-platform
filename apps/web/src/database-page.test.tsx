import "./styles.css";
import { focusManager } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import {
  getListEnvironmentRowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentEngineMockHandler,
  getReadEnvironmentHealthMockHandler,
  getReadEnvironmentTablesMockHandler,
} from "#src/api/generated/api.msw";
import {
  engine,
  health,
  healthFrom,
  ORDER,
  orderRows,
  PRODUCT,
  project,
  tables,
} from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

/** What the page asked of the rows: the table, then the query. */
let asked: { table: string; query: Record<string, string> }[] = [];

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getReadEnvironmentEngineMockHandler(engine),
  getReadEnvironmentTablesMockHandler(tables),
  getListEnvironmentRowsMockHandler(({ request, params }) => {
    asked.push({
      table: params.table as string,
      query: Object.fromEntries(new URL(request.url).searchParams),
    });
    return params.table === "orders" ? orderRows : { rows: [], total: 0 };
  }),
);

const page = "/projects/boutique/environments/local/database";
const engineTab = `${page}?tab=engine`;

describe("the database of an environment", () => {
  beforeEach(() => {
    asked = [];
  });

  afterEach(() => {
    focusManager.setFocused(undefined);
  });

  it("names the APIs that read it, each a link to its page, in the tab Moteur", async () => {
    const screen = await renderApp(engineTab);
    const usedBy = screen.getByRole("region", { name: "Lue par" });

    await expect
      .element(usedBy.getByRole("link", { name: "API principale : Répond" }))
      .toHaveAttribute("href", "/projects/boutique/environments/local/apps/api");
  });

  it("shows how its engine is doing", async () => {
    const screen = await renderApp(engineTab);

    await expect
      .element(screen.getByRole("region", { name: "Moteur" }).getByText("worker-1"))
      .toBeVisible();
  });

  it("says how far its clock is from this browser's, which the dates are read by, past 5 s", async () => {
    worker.use(
      getReadEnvironmentEngineMockHandler({
        ...engine,
        now: new Date(Date.now() + 12_000).toISOString(),
      }),
    );
    const screen = await renderApp(engineTab);

    await expect
      .element(
        screen.getByText(/^L'horloge de la base avance de 1\d(,\d)? s sur celle de ce navigateur/),
      )
      .toBeVisible();
  });

  it("says nothing of a clock within 5 s of this browser's", async () => {
    worker.use(getReadEnvironmentEngineMockHandler({ ...engine, now: new Date().toISOString() }));
    const screen = await renderApp(engineTab);

    await expect
      .element(screen.getByRole("region", { name: "Moteur" }).getByText("worker-1"))
      .toBeVisible();
    expect(screen.getByText(/^L'horloge de la base/).elements()).toEqual([]);
  });

  it("keeps its engine when a later check of the environment fails, and says so", async () => {
    let down = false;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/health", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json(health),
      ),
    );
    const screen = await renderApp(engineTab);
    const panel = screen.getByRole("region", { name: "Moteur" });
    await expect.element(panel.getByText("worker-1")).toBeVisible();

    down = true;
    // Back to the tab: the environment is checked again.
    focusManager.setFocused(true);

    await expect
      .element(
        screen.getByText(/^L'état de l'environnement n'a pas pu être relu : la page le montre/),
      )
      .toBeVisible();
    await expect.element(panel.getByText("worker-1")).toBeVisible();
    expect(screen.getByRole("alert").elements()).toEqual([]);
  });

  it("says it cannot be read when no API answers", async () => {
    worker.use(
      getReadEnvironmentHealthMockHandler(
        healthFrom({ state: "unreachable", message: "no answer within 5 s" }),
      ),
    );
    const screen = await renderApp(engineTab);

    await expect
      .element(
        screen.getByText("Aucune API ne répond dans Local : la base ne se lit pas par elles."),
      )
      .toBeVisible();
    expect(screen.getByRole("region", { name: "Moteur" }).elements()).toEqual([]);
  });
  it("opens on its data: the rows of its first table, each column said with its type and its key", async () => {
    const screen = await renderApp(page);
    const grid = screen.getByRole("table", { name: "Lignes de orders" });

    await expect.element(grid.getByText(ORDER)).toBeVisible();
    await expect
      .element(screen.getByRole("tab", { name: "Données" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByRole("combobox", { name: "Table" })).toHaveValue("orders");
    await expect.element(grid.getByText("uuid · clé primaire")).toBeVisible();
    await expect.element(grid.getByText("uuid · → products.id")).toBeVisible();
    await expect.element(grid.getByText(PRODUCT).first()).toBeVisible();
    // A status the row does not have.
    await expect.element(grid.getByText("null")).toBeVisible();
    await expect.element(screen.getByText(/^1\s204 lignes · page 1 sur 25$/)).toBeVisible();
    expect(asked).toEqual([{ table: "orders", query: { limit: "50", offset: "0" } }]);
  });

  it("reads a page, a sort, filters and another table as the address keeps them", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByText(/^1\s204 lignes · page 1 sur 25$/)).toBeVisible();

    await screen.getByRole("button", { name: "Page suivante" }).click();
    await expect.element(screen.getByText(/^1\s204 lignes · page 2 sur 25$/)).toBeVisible();
    await screen.getByRole("button", { name: "Trier par quantity" }).click();
    await expect
      .element(screen.getByRole("columnheader", { name: /quantity/ }))
      .toHaveAttribute("aria-sort", "ascending");
    await screen.getByRole("button", { name: "Trier par quantity" }).click();
    await screen.getByRole("button", { name: /^Filtrer/ }).click();
    const filters = screen.getByRole("dialog", { name: "Filtres de orders" });
    await filters.getByRole("combobox", { name: "Colonne" }).selectOptions("status");
    await filters.getByRole("textbox", { name: "Valeur" }).fill("paid");
    await filters.getByRole("button", { name: "Ajouter le filtre" }).click();
    await expect.element(filters.getByText("status est égal à paid")).toBeVisible();

    const filter = JSON.stringify([{ column: "status", op: "eq", value: "paid" }]);
    await expect
      .poll(() => asked.at(-1))
      .toEqual({
        table: "orders",
        query: { limit: "50", offset: "0", sort: "quantity", order: "desc", filter },
      });
    expect(asked.map((call) => call.query.offset)).toContain("50");
    expect(screen.router.state.location.search).toEqual({
      sort: "quantity",
      order: "desc",
      filters: [{ column: "status", op: "eq", value: "paid" }],
      table: "orders",
    });

    await userEvent.keyboard("{Escape}");
    await screen.getByRole("combobox", { name: "Table" }).selectOptions("products");
    await expect.element(screen.getByText("La table products n'a aucune ligne.")).toBeVisible();
    expect(asked.at(-1)).toEqual({ table: "products", query: { limit: "50", offset: "0" } });
  });

  it("says a project before revision 6 does not give its tables, with the revision it serves", async () => {
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/tables", () =>
        HttpResponse.json(
          { problem: "outdated", message: "The project serves revision 2 of the admin API" },
          { status: 502 },
        ),
      ),
    );
    const screen = await renderApp(page);

    await expect
      .element(
        screen.getByText(
          "Le projet ne donne pas ses tables : il sert la révision 2 de l'API d'administration. Régénérez-le pour la révision 6.",
        ),
      )
      .toBeVisible();
    expect(asked).toEqual([]);
  });

  it("draws its tables in the tab MCD, their keys marked, and says each relation", async () => {
    const screen = await renderApp(`${page}?tab=mcd`);
    const orders = screen.getByRole("region", { name: "orders" });

    await expect.element(orders.getByText("5 colonnes")).toBeVisible();
    await expect.element(orders.getByText("PK")).toBeVisible();
    await expect.element(orders.getByText("FK")).toBeVisible();
    await expect
      .element(screen.getByRole("region", { name: "products" }).getByText("3 colonnes"))
      .toBeVisible();
    await expect
      .element(
        screen
          .getByRole("region", { name: "Relations" })
          .getByText("orders.product_id → products.id · 1 à N"),
      )
      .toBeVisible();
    // The MCD reads no row.
    expect(asked).toEqual([]);
  });

  it("says on its data too when no API answers", async () => {
    worker.use(
      getReadEnvironmentHealthMockHandler(
        healthFrom({ state: "unreachable", message: "no answer within 5 s" }),
      ),
    );
    const screen = await renderApp(page);

    await expect
      .element(
        screen.getByText("Aucune API ne répond dans Local : la base ne se lit pas par elles."),
      )
      .toBeVisible();
    expect(screen.getByRole("table").elements()).toEqual([]);
  });
});
