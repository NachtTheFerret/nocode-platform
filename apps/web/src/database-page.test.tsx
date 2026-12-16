import "./styles.css";
import { focusManager } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { page as browser, userEvent } from "vitest/browser";

import {
  getDeleteEnvironmentRowsMockHandler,
  getInsertEnvironmentRowMockHandler,
  getInsertEnvironmentRowsMockHandler,
  getListEnvironmentRowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentEngineMockHandler,
  getReadEnvironmentHealthMockHandler,
  getReadEnvironmentTablesMockHandler,
  getUpdateEnvironmentRowMockHandler,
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
import { mockApi, renderApp as renderPage } from "#src/testing";

/**
 * The app, whose last reads are over before the next test starts: many end on a write, after which
 * the page reads the rows again, and the next test counted that read among its own.
 */
const renderApp: typeof renderPage = async (...given) => {
  const screen = await renderPage(...given);
  onTestFinished(() =>
    vi.waitFor(() => expect(screen.queryClient.isFetching()).toBe(0), { timeout: 5000 }),
  );
  return screen;
};

/** What the page asked of the rows: the table, then the query. */
let asked: { table: string; query: Record<string, string> }[] = [];

/** What the page wrote: the method, the table, the body. */
let sent: { method: string; table: string; body: unknown }[] = [];

/** The row the project writes for a new one, its key and default filled. */
const ADDED = "01a1d2b6-4f0e-7c19-a8d3-5b7e9c2f4a16";

const write =
  <Answer,>(answer: (body: never) => Answer) =>
  async ({ request, params }: { request: Request; params: Record<string, unknown> }) => {
    const body = (await request.json()) as never;
    sent.push({ method: request.method, table: params.table as string, body });
    return answer(body);
  };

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
  getInsertEnvironmentRowMockHandler(
    write(({ values }: { values: Record<string, unknown> }) => ({
      row: { id: ADDED, status: null, created_at: "2026-11-15T10:00:00.000Z", ...values },
    })),
  ),
  getUpdateEnvironmentRowMockHandler(
    write(({ values }: { values: Record<string, unknown> }) => ({
      row: { ...orderRows.rows[0], ...values },
    })),
  ),
  getDeleteEnvironmentRowsMockHandler(
    write(({ keys }: { keys: unknown[] }) => ({ deleted: keys.length })),
  ),
);

/** The second order of the page, with no status. */
const SECOND = orderRows.rows[1]!.id as string;

const page = "/projects/boutique/environments/local/database";

/** A bench, the second product of the shop, which no order points at. */
const BENCH = "019e4b20-7c13-7d4a-8e52-1f6a3c9d0b49";

/** The products of the shop, which the orders point at by their key. */
const products = [
  { id: PRODUCT, name: "Bureau en chêne", spec: null },
  { id: BENCH, name: "Banc de jardin", spec: null },
];

/** The health of the environment, its API serving `revision` of the admin API. */
function healthAt(revision: number) {
  return {
    ...health,
    applications: health.applications.map((application) => ({ ...application, revision })),
    environment: { ...health.environment, revision },
  } as typeof health;
}

/**
 * The rows of the shop as its project reads them: kept by `eq`, `in` and `contains` (case
 * aside), sorted by a column, counted.
 */
function shop() {
  worker.use(
    getListEnvironmentRowsMockHandler(({ request, params }) => {
      const query = Object.fromEntries(new URL(request.url).searchParams);
      asked.push({ table: params.table as string, query });
      const filters = JSON.parse(query.filter ?? "[]") as {
        column: string;
        op: string;
        value: unknown;
      }[];
      const all: Record<string, unknown>[] =
        params.table === "orders" ? orderRows.rows : params.table === "products" ? products : [];
      const rows = all
        .filter((row) =>
          filters.every(({ column, op, value }) => {
            const cell = row[column];
            if (op === "eq") return cell === value;
            if (op === "in") return (value as unknown[]).includes(cell);
            if (op === "contains") {
              return String(cell).toLowerCase().includes(String(value).toLowerCase());
            }
            return true;
          }),
        )
        .toSorted((a, b) =>
          query.sort === undefined ? 0 : String(a[query.sort]).localeCompare(String(b[query.sort])),
        );
      return { rows, total: rows.length };
    }),
  );
}
const engineTab = `${page}?tab=engine`;

describe("the database of an environment", () => {
  beforeEach(() => {
    asked = [];
    sent = [];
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
          { status: 424 },
        ),
      ),
    );
    const screen = await renderApp(page);

    await expect
      .element(
        screen.getByText(
          "Le projet ne donne pas ses tables : il sert la révision 2 de l'API d'administration. Mettez à jour le code de l'outil, dans les réglages du projet, pour avoir la révision 6.",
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

  // `created_at` was cut to « c »: « timestamp with time zone » took the width of its box (test
  // of 2026-12-13).
  it("writes a type short in the MCD, and gives the name of a column the room first", async () => {
    const screen = await renderApp(`${page}?tab=mcd`);
    const orders = screen.getByRole("region", { name: "orders" });
    const name = orders.getByText("created_at", { exact: true });
    await expect.element(name).toBeVisible();
    await expect.element(orders.getByText("timestamptz", { exact: true })).toBeVisible();
    const shown = name.element() as HTMLElement;
    expect(shown.scrollWidth).toBeLessThanOrEqual(shown.clientWidth);
    // In full on the row, with the short type a narrow box cuts.
    await expect
      .element(
        orders.getByTitle("created_at timestamp with time zone (timestamptz)", { exact: true }),
      )
      .toBeVisible();
  });

  it("leads from the MCD to the editor, on the branch the environment follows", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            environments: project.environments.map((environment) => ({
              ...environment,
              branch: "release",
            })),
          },
        ],
      }),
    );
    const screen = await renderApp(`${page}?tab=mcd`);

    await expect
      .element(screen.getByRole("link", { name: "Modifier dans l'éditeur" }))
      .toHaveAttribute("href", "/projects/boutique/editor?branch=release");
    await expect
      .element(
        screen.getByText(
          "Le schéma se change dans l'éditeur, sur ses tables : la migration part au commit.",
        ),
      )
      .toBeVisible();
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

describe("the rows of a table, written from the tab Données", () => {
  beforeEach(() => {
    asked = [];
    sent = [];
  });

  it("adds a row from its panel: the fields given, the others left to their default", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByText(ORDER)).toBeVisible();

    await screen.getByRole("button", { name: "Ajouter une ligne" }).click();
    const panel = screen.getByRole("region", { name: "Nouvelle ligne de orders" });
    await expect
      .element(panel.getByLabelText("id", { exact: true }))
      .toHaveAttribute("placeholder", "Valeur par défaut");
    await panel.getByLabelText("product_id", { exact: true }).fill(PRODUCT);
    await panel.getByLabelText("quantity", { exact: true }).fill("3");
    await panel.getByRole("button", { name: "Ajouter la ligne" }).click();

    // Then the row as the project wrote it, in the same panel, and the table read again.
    const added = screen.getByRole("region", { name: `Ligne ${ADDED}` });
    await expect.element(added.getByRole("status")).toHaveTextContent("Ligne ajoutée.");
    await expect.element(added.getByLabelText("id", { exact: true })).toHaveValue(ADDED);
    expect(sent).toEqual([
      { method: "POST", table: "orders", body: { values: { product_id: PRODUCT, quantity: "3" } } },
    ]);
    // The rows of orders, read again (the field of product_id reads products).
    await expect.poll(() => asked.filter((call) => call.table === "orders").length).toBe(2);
  });

  // The panel of the next new row still said « Ligne ajoutée. » of the one before (gardening
  // test of 2026-12-13).
  it("says « Ligne ajoutée. » of the row added only, not on the next new row", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByText(ORDER)).toBeVisible();
    await screen.getByRole("button", { name: "Ajouter une ligne" }).click();
    const panel = screen.getByRole("region", { name: "Nouvelle ligne de orders" });
    await panel.getByLabelText("product_id", { exact: true }).fill(PRODUCT);
    await panel.getByLabelText("quantity", { exact: true }).fill("3");
    await panel.getByRole("button", { name: "Ajouter la ligne" }).click();
    await expect
      .element(screen.getByRole("region", { name: `Ligne ${ADDED}` }).getByRole("status"))
      .toHaveTextContent("Ligne ajoutée.");

    await screen.getByRole("button", { name: "Ajouter une ligne" }).click();
    const next = screen.getByRole("region", { name: "Nouvelle ligne de orders" });
    await expect.element(next.getByLabelText("quantity", { exact: true })).toHaveValue("");
    await expect.element(next.getByText("Ligne ajoutée.")).not.toBeInTheDocument();
  });

  // The refusal named the constraint, `orders_product_id_products_id_fk`, not the column
  // (gardening test of 2026-12-13).
  it("names the column of a foreign key the project refuses, not its constraint", async () => {
    worker.use(
      http.post("*/projects/:projectId/environments/:environmentId/tables/:table/rows", () =>
        HttpResponse.json(
          {
            statusCode: 400,
            message:
              'The admin API refuses this request: insert or update on table "orders" violates foreign key constraint "orders_product_id_products_id_fk"',
          },
          { status: 400 },
        ),
      ),
    );
    const screen = await renderApp(page);
    await screen.getByRole("button", { name: "Ajouter une ligne" }).click();
    const panel = screen.getByRole("region", { name: "Nouvelle ligne de orders" });
    await panel.getByLabelText("product_id", { exact: true }).fill(PRODUCT);
    await panel.getByLabelText("quantity", { exact: true }).fill("3");
    await panel.getByRole("button", { name: "Ajouter la ligne" }).click();

    await expect
      .element(panel.getByRole("alert"))
      .toHaveTextContent("Le projet refuse : product_id ne renvoie à aucune ligne de products.");
  });

  // A new row sent empty, then « abc » and « 25,5 » in a number: Postgres refused each in
  // English, and nothing said which columns a row must give (test of 2026-12-13).
  it("marks the columns a new row must give, says one missing and a number that is none, and reads a comma", async () => {
    const [orders, products] = tables.tables;
    worker.use(
      getReadEnvironmentTablesMockHandler({
        ...tables,
        tables: [
          {
            ...orders!,
            columns: [
              ...orders!.columns,
              {
                name: "weight",
                type: "double precision",
                notNull: false,
                hasDefault: false,
                primaryKey: false,
              },
            ],
          },
          products!,
        ],
      }),
    );
    const screen = await renderApp(page);
    await expect.element(screen.getByText(ORDER)).toBeVisible();
    await screen.getByRole("button", { name: "Ajouter une ligne" }).click();
    const panel = screen.getByRole("region", { name: "Nouvelle ligne de orders" });
    const quantity = panel.getByLabelText("quantity", { exact: true });
    const weight = panel.getByLabelText("weight", { exact: true });
    await expect.element(quantity).toHaveAccessibleDescription("integer · obligatoire");
    await expect.element(weight).toHaveAccessibleDescription("double precision");
    await expect.element(weight).toHaveAttribute("inputmode", "decimal");

    await panel.getByRole("button", { name: "Ajouter la ligne" }).click();
    await expect
      .element(panel.getByRole("alert"))
      .toHaveTextContent("Il manque product_id et quantity, obligatoires.");

    await panel.getByLabelText("product_id", { exact: true }).fill(PRODUCT);
    await quantity.fill("abc");
    await expect.element(quantity).toHaveAttribute("aria-invalid", "true");
    await expect.element(panel.getByText("Un nombre entier : 25.")).toBeVisible();
    await panel.getByRole("button", { name: "Ajouter la ligne" }).click();
    await expect.element(panel.getByRole("alert")).toHaveTextContent("quantity : pas un nombre.");
    expect(sent).toEqual([]);

    // As French writes them: a space between thousands, a comma before decimals.
    await quantity.fill("1 250");
    await weight.fill("25,5");
    await expect.element(weight).not.toHaveAttribute("aria-invalid");
    await panel.getByRole("button", { name: "Ajouter la ligne" }).click();
    await expect
      .poll(() => sent)
      .toEqual([
        {
          method: "POST",
          table: "orders",
          body: { values: { product_id: PRODUCT, quantity: "1250", weight: "25.5" } },
        },
      ]);
  });

  it("changes a row by its key, sending only the columns changed", async () => {
    const screen = await renderApp(page);

    await screen.getByRole("button", { name: `Ouvrir la ligne ${ORDER}` }).click();
    const panel = screen.getByRole("region", { name: `Ligne ${ORDER}` });
    await expect.element(panel.getByLabelText("status", { exact: true })).toHaveValue("pending");
    const save = panel.getByRole("button", { name: "Enregistrer" });
    await expect.element(save).toBeDisabled();

    await panel.getByLabelText("quantity", { exact: true }).fill("5");
    await panel.getByRole("button", { name: "status vaut null" }).click();
    await expect
      .element(panel.getByRole("button", { name: "status vaut null" }))
      .toHaveAttribute("aria-pressed", "true");
    await save.click();

    await expect.element(panel.getByRole("status")).toHaveTextContent("Ligne enregistrée.");
    expect(sent).toEqual([
      {
        method: "PATCH",
        table: "orders",
        body: { key: { id: ORDER }, values: { quantity: "5", status: null } },
      },
    ]);
    // Read again from the answer: nothing left to save.
    await expect.element(save).toBeDisabled();
  });

  it("undoes the changes of a row, sending nothing", async () => {
    const screen = await renderApp(page);

    await screen.getByRole("button", { name: `Ouvrir la ligne ${ORDER}` }).click();
    const panel = screen.getByRole("region", { name: `Ligne ${ORDER}` });
    await panel.getByLabelText("quantity", { exact: true }).fill("9");
    await panel.getByRole("button", { name: "Annuler les changements" }).click();

    await expect.element(panel.getByLabelText("quantity", { exact: true })).toHaveValue("2");
    await expect.element(panel.getByRole("button", { name: "Enregistrer" })).toBeDisabled();
    expect(sent).toEqual([]);
  });

  it("shows a row in JSON, and sends what is typed there", async () => {
    const screen = await renderApp(page);

    await screen.getByRole("button", { name: `Voir la ligne ${ORDER} en JSON` }).click();
    const panel = screen.getByRole("region", { name: `Ligne ${ORDER}` });
    const sides = panel.getByRole("group", { name: "Vue de la ligne" });
    await expect
      .element(sides.getByRole("button", { name: "JSON" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect.element(panel).toMatchTextContent('"status": "pending"');

    await panel.getByRole("button", { name: "Modifier le JSON" }).click();
    const json = panel.getByRole("textbox", { name: "La ligne en JSON" });
    await json.fill('{ "quantity": ');
    await expect
      .element(panel.getByText("Ce n'est pas du JSON : la ligne garde sa dernière forme valide."))
      .toBeVisible();
    await json.fill(JSON.stringify({ ...orderRows.rows[0], quantity: 7 }));
    // The form shows what the JSON says.
    await sides.getByRole("button", { name: "Formulaire" }).click();
    await expect.element(panel.getByLabelText("quantity", { exact: true })).toHaveValue("7");
    await panel.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(panel.getByRole("status")).toHaveTextContent("Ligne enregistrée.");
    expect(sent).toEqual([
      { method: "PATCH", table: "orders", body: { key: { id: ORDER }, values: { quantity: 7 } } },
    ]);
  });

  it("deletes the rows chosen, asked once with their keys", async () => {
    const screen = await renderApp(page);

    await screen.getByRole("checkbox", { name: `Choisir la ligne ${ORDER}` }).click();
    const all = screen.getByRole("checkbox", { name: "Choisir les lignes de la page" });
    await expect.element(all).toBePartiallyChecked();
    await screen.getByRole("checkbox", { name: `Choisir la ligne ${SECOND}` }).click();
    await expect.element(all).toBeChecked();
    await screen.getByRole("button", { name: "Supprimer 2 lignes" }).click();

    const dialog = screen.getByRole("alertdialog", { name: "Supprimer 2 lignes de orders ?" });
    await expect.element(dialog.getByText(ORDER)).toBeVisible();
    await expect.element(dialog.getByText(SECOND)).toBeVisible();
    await expect
      .element(dialog.getByText("Elles sont supprimées de la base de Local. Cela ne s'annule pas."))
      .toBeVisible();
    expect(sent).toEqual([]);
    await dialog.getByRole("button", { name: "Supprimer les 2 lignes" }).click();

    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(screen.getByText("2 lignes supprimées.")).toBeVisible();
    expect(sent).toEqual([
      { method: "DELETE", table: "orders", body: { keys: [{ id: ORDER }, { id: SECOND }] } },
    ]);
    await expect.poll(() => asked.length).toBe(2);
    await expect.element(all).not.toBeChecked();
  });

  it("deletes the row of its panel, which closes; Escape leaves the question first", async () => {
    const screen = await renderApp(page);

    await screen.getByRole("button", { name: `Ouvrir la ligne ${ORDER}` }).click();
    const panel = screen.getByRole("region", { name: `Ligne ${ORDER}` });
    await panel.getByRole("button", { name: "Supprimer" }).click();
    const dialog = screen.getByRole("alertdialog", { name: "Supprimer une ligne de orders ?" });
    await expect.element(dialog).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(panel).toBeVisible();

    await panel.getByRole("button", { name: "Supprimer" }).click();
    await dialog.getByRole("button", { name: "Supprimer la ligne" }).click();

    await expect.element(panel).not.toBeInTheDocument();
    await expect.element(screen.getByText("1 ligne supprimée.")).toBeVisible();
    expect(sent).toEqual([{ method: "DELETE", table: "orders", body: { keys: [{ id: ORDER }] } }]);
  });

  it.each([
    {
      why: "values Postgres refuses, with its words",
      status: 400,
      answer: {
        message: 'The admin API refuses this request: invalid input syntax for type integer: "x"',
      },
      said: "Le projet refuse : « x » n'est pas un nombre entier.",
    },
    {
      why: "writes its API closes",
      status: 403,
      answer: {
        message:
          "The admin API does not write the data in this environment: ADMIN_DATA_WRITES is not on",
      },
      said: "L'API de ce projet n'écrit pas ses données ici : ADMIN_DATA_WRITES les ferme.",
    },
    {
      why: "an environment protected since its page was read",
      status: 403,
      answer: { message: "This environment is protected: its data is read only here" },
      said: "Cet environnement est protégé : ses données se lisent seulement.",
    },
    {
      why: "a row gone",
      status: 404,
      answer: { message: "No row of orders has this key" },
      said: "Cette ligne n'est plus là, ou sa table : relisez la table.",
    },
    {
      why: "a write sent with no answer, which may have been made",
      status: 424,
      answer: { problem: "unreachable", message: "no answer within 5 s" },
      said: "Injoignable : pas de réponse. L'écriture a pu se faire : relisez la table avant de recommencer.",
    },
  ])(
    "says a change refused for $why, and keeps what was typed",
    async ({ status, answer, said }) => {
      worker.use(
        http.patch("*/projects/:projectId/environments/:environmentId/tables/:table/rows", () =>
          HttpResponse.json({ statusCode: status, ...answer }, { status }),
        ),
      );
      const screen = await renderApp(page);

      await screen.getByRole("button", { name: `Ouvrir la ligne ${ORDER}` }).click();
      const panel = screen.getByRole("region", { name: `Ligne ${ORDER}` });
      // A number: one that is none is refused before it is sent.
      await panel.getByLabelText("quantity", { exact: true }).fill("7");
      await panel.getByRole("button", { name: "Enregistrer" }).click();

      await expect.element(panel.getByRole("alert")).toHaveTextContent(said);
      await expect.element(panel.getByLabelText("quantity", { exact: true })).toHaveValue("7");
      await expect.element(panel.getByRole("button", { name: "Enregistrer" })).toBeEnabled();
    },
  );

  it("says nothing was deleted, unless the answer was lost", async () => {
    worker.use(
      http.delete("*/projects/:projectId/environments/:environmentId/tables/:table/rows", () =>
        HttpResponse.json(
          { statusCode: 424, problem: "unreachable", message: "no answer within 5 s" },
          { status: 424 },
        ),
      ),
    );
    const screen = await renderApp(page);

    await screen.getByRole("checkbox", { name: `Choisir la ligne ${ORDER}` }).click();
    await screen.getByRole("button", { name: "Supprimer 1 ligne" }).click();
    const dialog = screen.getByRole("alertdialog", { name: "Supprimer une ligne de orders ?" });
    await dialog.getByRole("button", { name: "Supprimer la ligne" }).click();

    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        "Rien n'est supprimé, sauf si la réponse s'est perdue : Injoignable : pas de réponse. L'écriture a pu se faire : relisez la table avant de recommencer.",
      );
    // Still chosen, to delete again once the table is read.
    await dialog.getByRole("button", { name: "Annuler" }).click();
    await expect
      .element(screen.getByRole("checkbox", { name: `Choisir la ligne ${ORDER}` }))
      .toBeChecked();
  });

  // A refusal began « Rien n'est supprimé, sauf si la réponse s'est perdue », which cast a doubt
  // where the project had clearly refused (gardening test of 2026-12-13).
  it("says plainly that nothing was deleted when the project refuses", async () => {
    worker.use(
      http.delete("*/projects/:projectId/environments/:environmentId/tables/:table/rows", () =>
        HttpResponse.json(
          {
            statusCode: 400,
            message:
              'The admin API refuses this request: update or delete on table "orders" violates foreign key constraint "refunds_order_id_orders_id_fk" on table "refunds"',
          },
          { status: 400 },
        ),
      ),
    );
    const screen = await renderApp(page);

    await screen.getByRole("checkbox", { name: `Choisir la ligne ${ORDER}` }).click();
    await screen.getByRole("button", { name: "Supprimer 1 ligne" }).click();
    const dialog = screen.getByRole("alertdialog", { name: "Supprimer une ligne de orders ?" });
    await dialog.getByRole("button", { name: "Supprimer la ligne" }).click();

    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        "Rien n'est supprimé. Le projet refuse : Des lignes de refunds renvoient à celle-ci : changez-les ou supprimez-les d'abord.",
      );
  });

  it("reads only the rows of a protected environment, and says why", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            environments: project.environments.map((environment) => ({
              ...environment,
              protected: true,
            })),
          },
        ],
      }),
    );
    const screen = await renderApp(page);

    await expect
      .element(
        screen.getByText(
          "Lecture seule : environnement protégé. Les données se modifient en Local et dans les environnements non protégés.",
        ),
      )
      .toBeVisible();
    await expect.element(screen.getByText(ORDER)).toBeVisible();
    expect(screen.getByRole("button", { name: "Ajouter une ligne" }).elements()).toEqual([]);
    expect(screen.getByRole("checkbox").elements()).toEqual([]);

    // Its panel still shows a row, to read.
    await screen.getByRole("button", { name: `Ouvrir la ligne ${ORDER}` }).click();
    const panel = screen.getByRole("region", { name: `Ligne ${ORDER}` });
    await expect
      .element(panel.getByLabelText("quantity", { exact: true }))
      .toHaveAttribute("readonly");
    expect(panel.getByRole("button", { name: "Enregistrer" }).elements()).toEqual([]);
    expect(panel.getByRole("button", { name: "Supprimer" }).elements()).toEqual([]);
    expect(panel.getByRole("button", { name: "status vaut null" }).elements()).toEqual([]);
  });

  it("reads only where the API of the project does not write its data", async () => {
    worker.use(getReadEnvironmentTablesMockHandler({ ...tables, writes: false }));
    const screen = await renderApp(page);

    await expect
      .element(
        screen.getByText(
          "Lecture seule : l'API de ce projet n'écrit pas ses données ici. En production, ADMIN_DATA_WRITES=on les ouvre.",
        ),
      )
      .toBeVisible();
    expect(screen.getByRole("button", { name: "Ajouter une ligne" }).elements()).toEqual([]);
  });

  it("reads only the rows of a table with no primary key, which nothing would name", async () => {
    worker.use(
      getReadEnvironmentTablesMockHandler({
        ...tables,
        tables: tables.tables.map((table) => ({
          ...table,
          primaryKey: [],
          columns: table.columns.map((column) => ({ ...column, primaryKey: false })),
        })),
      }),
    );
    const screen = await renderApp(page);

    await expect
      .element(
        screen.getByText(
          "Lecture seule : la table orders n'a pas de clé primaire, qui nommerait ses lignes.",
        ),
      )
      .toBeVisible();
    expect(screen.getByRole("button", { name: "Ajouter une ligne" }).elements()).toEqual([]);
  });
});

describe("the menu of a column of the rows", () => {
  beforeEach(() => {
    asked = [];
  });

  /** The names of the column headers, in their order, after the leading cell. */
  const headers = () =>
    [...document.querySelectorAll("thead th[scope='col'] button[aria-label^='Trier par ']")].map(
      (button) => button.textContent,
    );

  it("sorts by its column either way, the way chosen checked", async () => {
    const screen = await renderApp(page);
    const menu = screen.getByRole("button", { name: "Actions sur la colonne quantity" });

    await menu.click();
    await screen.getByRole("menuitemradio", { name: "Trier par ordre décroissant" }).click();
    await expect
      .poll(() => asked.at(-1)?.query)
      .toEqual({ limit: "50", offset: "0", sort: "quantity", order: "desc" });

    await menu.click();
    await expect
      .element(screen.getByRole("menuitemradio", { name: "Trier par ordre décroissant" }))
      .toHaveAttribute("aria-checked", "true");
    await screen.getByRole("menuitemradio", { name: "Trier par ordre croissant" }).click();
    await expect
      .poll(() => asked.at(-1)?.query)
      .toEqual({ limit: "50", offset: "0", sort: "quantity", order: "asc" });
  });

  it("opens the filters on its column, its value to type", async () => {
    const screen = await renderApp(page);

    await screen.getByRole("button", { name: "Actions sur la colonne status" }).click();
    await screen.getByRole("menuitem", { name: "Filtrer sur cette colonne" }).click();

    const filters = screen.getByRole("dialog", { name: "Filtres de orders" });
    await expect.element(filters.getByRole("combobox", { name: "Colonne" })).toHaveValue("status");
    await expect.element(filters.getByRole("textbox", { name: "Valeur" })).toHaveFocus();
    await userEvent.keyboard("paid{Enter}");
    await expect
      .poll(() => asked.at(-1)?.query)
      .toEqual({
        limit: "50",
        offset: "0",
        filter: JSON.stringify([{ column: "status", op: "eq", value: "paid" }]),
      });
  });

  it("hides its column, and moves another among the columns shown", async () => {
    const screen = await renderApp(page);
    await expect.poll(headers).toEqual(["id", "product_id", "quantity", "status", "created_at"]);

    await screen.getByRole("button", { name: "Actions sur la colonne product_id" }).click();
    await screen.getByRole("menuitem", { name: "Masquer la colonne" }).click();
    await expect.poll(headers).toEqual(["id", "quantity", "status", "created_at"]);

    // To the left of id: product_id, hidden, does not count.
    await screen.getByRole("button", { name: "Actions sur la colonne quantity" }).click();
    await screen.getByRole("menuitem", { name: "Déplacer à gauche" }).click();
    await expect.poll(headers).toEqual(["quantity", "id", "status", "created_at"]);

    // First, it goes no further left.
    await screen.getByRole("button", { name: "Actions sur la colonne quantity" }).click();
    await expect
      .element(screen.getByRole("menuitem", { name: "Déplacer à gauche" }))
      .toHaveAttribute("aria-disabled", "true");
    await screen.getByRole("menuitem", { name: "Déplacer à droite" }).click();
    await expect.poll(headers).toEqual(["id", "quantity", "status", "created_at"]);
  });

  it("opens its column in the editor, on the branch the environment follows", async () => {
    const screen = await renderApp(page);

    await screen.getByRole("button", { name: "Actions sur la colonne product_id" }).click();
    await expect
      .element(screen.getByRole("menuitem", { name: "Modifier la colonne dans l'éditeur" }))
      .toHaveAttribute("href", "/projects/boutique/editor?table=orders&tableColumn=product_id");
  });
});

describe("the fields of a row, each by the type of its column", () => {
  const DELIVERY = "01a1e0c2-5b7d-7e43-9f18-3c6a2d8b4e71";
  const column = (name: string, type: string, notNull = false, hasDefault = false) => ({
    name,
    type,
    notNull,
    hasDefault,
    primaryKey: false,
  });
  const delivery = {
    id: DELIVERY,
    paid: false,
    gift: null,
    due_on: "2026-12-24",
    // As Postgres writes them, which Drizzle reads as text.
    shipped_at: "2026-12-08 09:30:00.123456+00",
    planned_at: "2026-12-09 08:00:00",
    slot: "14:30:00",
    until: "infinity",
    state: "out",
    carrier: "bike",
  };

  /** A moment as the browser's field of a date and time writes it, at this browser's hour. */
  const atBrowserHour = (iso: string) => {
    const when = new Date(iso);
    const two = (number: number) => String(number).padStart(2, "0");
    return `${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())}T${two(when.getHours())}:${two(when.getMinutes())}:00.123`;
  };

  beforeEach(() => {
    sent = [];
    worker.use(
      getReadEnvironmentTablesMockHandler({
        writes: true,
        tables: [
          {
            name: "deliveries",
            columns: [
              { name: "id", type: "uuid", notNull: true, hasDefault: true, primaryKey: true },
              column("paid", "boolean", true, true),
              column("gift", "boolean"),
              column("due_on", "date", false, true),
              column("shipped_at", "timestamp with time zone"),
              column("planned_at", "timestamp"),
              column("slot", "time"),
              column("until", "timestamp with time zone"),
              // Revision 7: an enum gives its values.
              { ...column("state", "text", true, true), values: ["waiting", "out", "delivered"] },
              { ...column("carrier", "text"), values: ["post", "courier"] },
            ],
            primaryKey: ["id"],
            foreignKeys: [],
          },
        ],
      }),
      getListEnvironmentRowsMockHandler({ rows: [delivery], total: 1 }),
      getInsertEnvironmentRowMockHandler(
        write(({ values }: { values: Record<string, unknown> }) => ({
          row: { ...delivery, id: ADDED, ...values },
        })),
      ),
      getUpdateEnvironmentRowMockHandler(
        write(({ values }: { values: Record<string, unknown> }) => ({
          row: { ...delivery, ...values },
        })),
      ),
    );
  });

  it("shows a boolean as a switch, a date, a moment and a time in the browser's fields", async () => {
    const screen = await renderApp(page);

    await screen.getByRole("button", { name: `Ouvrir la ligne ${DELIVERY}` }).click();
    const panel = screen.getByRole("region", { name: `Ligne ${DELIVERY}` });
    const paid = panel.getByRole("switch", { name: "paid" });
    await expect.element(paid).toHaveAttribute("aria-checked", "false");
    await expect.element(paid).toHaveAccessibleDescription("boolean");
    // Null, its switch is off and frozen, as the text of a column at null.
    await expect
      .element(panel.getByRole("switch", { name: "gift" }))
      .toHaveAttribute("aria-disabled", "true");

    const due = panel.getByLabelText("due_on", { exact: true });
    await expect.element(due).toHaveAttribute("type", "date");
    await expect.element(due).toHaveValue("2026-12-24");
    // A moment, at the hour of this browser, which its description names.
    const shipped = panel.getByLabelText("shipped_at", { exact: true });
    await expect.element(shipped).toHaveAttribute("type", "datetime-local");
    await expect.element(shipped).toHaveValue(atBrowserHour("2026-12-08T09:30:00.123Z"));
    await expect
      .element(shipped)
      .toHaveAccessibleDescription(
        `timestamp with time zone · à l'heure de ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
      );
    // A date and time with no zone: its digits as they are written.
    const planned = panel.getByLabelText("planned_at", { exact: true });
    await expect.element(planned).toHaveValue("2026-12-09T08:00");
    await expect.element(planned).toHaveAccessibleDescription("timestamp · sans fuseau");
    const slot = panel.getByLabelText("slot", { exact: true });
    await expect.element(slot).toHaveAttribute("type", "time");
    await expect.element(slot).toHaveValue("14:30");
    // What no field of the browser shows keeps its text.
    await expect.element(panel.getByLabelText("until", { exact: true })).toHaveValue("infinity");
    // An enum, a list of its values; a value out of it, its text.
    const state = panel.getByRole("combobox", { name: "state" });
    await expect.element(state).toHaveValue("out");
    expect(
      [...(state.element() as HTMLSelectElement).options].map((option) => option.value),
    ).toEqual(["waiting", "out", "delivered"]);
    await expect.element(panel.getByRole("textbox", { name: "carrier" })).toHaveValue("bike");
  });

  it("filters a column by the field of its type, and says its value in words", async () => {
    const screen = await renderApp(page);
    await screen.getByRole("button", { name: /^Filtrer/ }).click();
    const filters = screen.getByRole("dialog", { name: "Filtres de deliveries" });
    const column = filters.getByRole("combobox", { name: "Colonne" });
    const add = filters.getByRole("button", { name: "Ajouter le filtre" });

    // A boolean: a switch, « Non » until it is turned on.
    await column.selectOptions("paid");
    const yes = filters.getByRole("switch", { name: "Valeur" });
    await expect.element(yes).toHaveAttribute("aria-checked", "false");
    await yes.click();
    await add.click();
    await expect.element(filters.getByText("paid est égal à Oui")).toBeVisible();

    // An enum: its values, one to choose before the filter is added.
    await column.selectOptions("state");
    await expect.element(add).toBeDisabled();
    await filters.getByRole("combobox", { name: "Valeur" }).selectOptions("out");
    await add.click();
    await expect.element(filters.getByText("state est égal à out")).toBeVisible();

    // A moment, typed at this browser's hour, sent in UTC and said as typed.
    await column.selectOptions("shipped_at");
    await filters.getByRole("combobox", { name: "Comparaison" }).selectOptions("gt");
    const moment = filters.getByLabelText("Valeur", { exact: true });
    await expect.element(moment).toHaveAttribute("type", "datetime-local");
    await expect
      .element(moment)
      .toHaveAccessibleDescription(
        `À l'heure de ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
      );
    await moment.fill("2026-12-10T07:15");
    await add.click();
    await expect
      .element(filters.getByText("shipped_at est supérieur à 2026-12-10 07:15"))
      .toBeVisible();

    // « contient » searches the text of any column: its value is text.
    // Which starts again from nothing: a value chosen in the list is not kept as text.
    await column.selectOptions("state");
    await filters.getByRole("combobox", { name: "Comparaison" }).selectOptions("eq");
    await filters.getByRole("combobox", { name: "Valeur" }).selectOptions("delivered");
    await filters.getByRole("combobox", { name: "Comparaison" }).selectOptions("contains");
    const text = filters.getByRole("textbox", { name: "Valeur" });
    await expect.element(text).toHaveValue("");
    await text.fill("ou");
    await add.click();

    await expect
      .poll(() => screen.router.state.location.search.filters)
      .toEqual([
        { column: "paid", op: "eq", value: "true" },
        { column: "state", op: "eq", value: "out" },
        { column: "shipped_at", op: "gt", value: new Date("2026-12-10T07:15").toISOString() },
        { column: "state", op: "contains", value: "ou" },
      ]);
  });

  it("opens the filters of a boolean column on its switch", async () => {
    const screen = await renderApp(page);

    await screen.getByRole("button", { name: "Actions sur la colonne paid" }).click();
    await screen.getByRole("menuitem", { name: "Filtrer sur cette colonne" }).click();
    const filters = screen.getByRole("dialog", { name: "Filtres de deliveries" });
    await expect.element(filters.getByRole("switch", { name: "Valeur" })).toHaveFocus();
  });

  it("shows an enum of a row read only by its text", async () => {
    // Protected: its rows are read only.
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            environments: project.environments.map((environment) => ({
              ...environment,
              protected: true,
            })),
          },
        ],
      }),
    );
    const screen = await renderApp(page);

    await screen.getByRole("button", { name: `Ouvrir la ligne ${DELIVERY}` }).click();
    const panel = screen.getByRole("region", { name: `Ligne ${DELIVERY}` });
    const state = panel.getByRole("textbox", { name: "state" });
    await expect.element(state).toHaveValue("out");
    await expect.element(state).toHaveAttribute("readonly");
  });

  it("sends what the switch and the browser's fields say, a moment in UTC", async () => {
    const screen = await renderApp(page);

    await screen.getByRole("button", { name: `Ouvrir la ligne ${DELIVERY}` }).click();
    const panel = screen.getByRole("region", { name: `Ligne ${DELIVERY}` });
    const paid = panel.getByRole("switch", { name: "paid" });
    await paid.click();
    await expect.element(paid).toHaveAttribute("aria-checked", "true");
    await expect.element(panel.getByText("Oui", { exact: true })).toBeVisible();
    // Given a value again, a boolean starts at « Non ».
    await panel.getByRole("button", { name: "gift vaut null" }).click();
    const gift = panel.getByRole("switch", { name: "gift" });
    await expect.element(gift).not.toHaveAttribute("aria-disabled", "true");
    await expect.element(gift).toHaveAttribute("aria-checked", "false");
    await panel.getByLabelText("due_on", { exact: true }).fill("2026-12-31");
    await panel.getByLabelText("shipped_at", { exact: true }).fill("2026-12-10T07:15");
    await panel.getByLabelText("slot", { exact: true }).fill("09:05");
    await panel.getByRole("combobox", { name: "state" }).selectOptions("delivered");
    await panel.getByRole("button", { name: "Enregistrer" }).click();

    await expect.element(panel.getByRole("status")).toHaveTextContent("Ligne enregistrée.");
    expect(sent).toEqual([
      {
        method: "PATCH",
        table: "deliveries",
        body: {
          key: { id: DELIVERY },
          values: {
            paid: true,
            gift: false,
            due_on: "2026-12-31",
            // Typed at this browser's hour.
            shipped_at: new Date("2026-12-10T07:15").toISOString(),
            slot: "09:05",
            state: "delivered",
          },
        },
      },
    ]);
  });

  it("leaves a switch or a list of a new row to its default until it is touched, and back", async () => {
    const screen = await renderApp(page);

    await screen.getByRole("button", { name: "Ajouter une ligne" }).click();
    const panel = screen.getByRole("region", { name: "Nouvelle ligne de deliveries" });
    const paid = panel.getByRole("switch", { name: "paid" });
    // What the switch says, beside it.
    const paidSaid = panel
      .getByRole("group")
      .filter({ has: browser.getByRole("switch", { name: "paid" }) });
    await expect.element(paidSaid.getByText("Valeur par défaut", { exact: true })).toBeVisible();
    // A field of the browser has no placeholder: its description says it.
    await expect
      .element(panel.getByLabelText("due_on", { exact: true }))
      .toHaveAccessibleDescription("date · vide : sa valeur par défaut");
    await paid.click();
    await expect.element(paid).toHaveAttribute("aria-checked", "true");
    await panel.getByRole("button", { name: "paid prend sa valeur par défaut" }).click();
    await expect.element(paidSaid.getByText("Valeur par défaut", { exact: true })).toBeVisible();
    await expect.element(paid).toHaveAttribute("aria-checked", "false");

    // An enum chosen, then left to its default again.
    const state = panel.getByRole("combobox", { name: "state" });
    await expect.element(state).toHaveValue("");
    await state.selectOptions("waiting");
    await state.selectOptions("Valeur par défaut");
    await expect.element(state).toHaveValue("");

    await panel.getByRole("switch", { name: "gift" }).click();
    await panel.getByRole("button", { name: "Ajouter la ligne" }).click();
    await expect
      .element(screen.getByRole("region", { name: `Ligne ${ADDED}` }).getByRole("status"))
      .toHaveTextContent("Ligne ajoutée.");
    expect(sent).toEqual([
      { method: "POST", table: "deliveries", body: { values: { gift: true } } },
    ]);
  });

  /** A table of works: a list of stages, a rate whose name is longer than its type is wide. */
  const works = () =>
    worker.use(
      getReadEnvironmentTablesMockHandler({
        writes: true,
        tables: [
          {
            name: "works",
            columns: [
              { name: "id", type: "uuid", notNull: true, hasDefault: true, primaryKey: true },
              {
                ...column("stage", "text", true, true),
                values: ["a_faire", "en_cours", "termine"],
              },
              column("taux_horaire", "numeric(12, 2)"),
            ],
            primaryKey: ["id"],
            foreignKeys: [],
          },
        ],
      }),
      getListEnvironmentRowsMockHandler({ rows: [], total: 0 }),
    );

  // The lists showed the values as the code writes them, `en_cours`, `termine` (gardening test
  // of 2026-12-13).
  it("says the values of a list in words, and sends them as the code writes them", async () => {
    works();
    const screen = await renderApp(page);

    await screen.getByRole("button", { name: "Ajouter une ligne" }).click();
    const panel = screen.getByRole("region", { name: "Nouvelle ligne de works" });
    const stage = panel.getByRole("combobox", { name: "stage" });
    await expect.element(stage).toBeVisible();
    expect(
      panel
        .getByRole("option")
        .elements()
        .map((option) => option.textContent),
    ).toEqual(["Valeur par défaut", "A faire", "En cours", "Termine"]);
    await stage.selectOptions("En cours");
    await expect.element(stage).toHaveValue("en_cours");
    await expect.element(stage).toHaveAccessibleDescription("text · en base : en_cours");
    await panel.getByRole("button", { name: "Ajouter la ligne" }).click();

    await expect
      .poll(() => sent)
      .toEqual([{ method: "POST", table: "works", body: { values: { stage: "en_cours" } } }]);
  });

  // `taux_horaire` was cut in the middle of a word, « taux_hor / aire » (gardening test of
  // 2026-12-13).
  it("starts a column as wide as its name, which breaks only after an underscore", async () => {
    works();
    const screen = await renderApp(page);

    const sort = screen.getByRole("button", { name: "Trier par taux_horaire" });
    await expect.element(sort).toBeVisible();
    /** The lines a text takes: the tops of its boxes. */
    const lines = (element: Element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return new Set([...range.getClientRects()].map((box) => Math.round(box.top))).size;
    };
    expect(lines(sort.element())).toBe(1);

    // Narrowed to the width it had, it breaks after its underscore, not inside a word.
    const edge = screen.getByRole("separator", { name: "Largeur de la colonne taux_horaire" });
    (edge.element() as HTMLElement).focus();
    while (Number(edge.element().getAttribute("aria-valuenow")) > 110) {
      await userEvent.keyboard("{ArrowLeft}");
    }
    await expect.poll(() => lines(sort.element())).toBe(2);
    /** The top of each line of a text node of the name. */
    const topsOf = (text: string) => {
      const name = sort.element().querySelector("span")!;
      const node = [...name.childNodes].find((child) => child.textContent === text)!;
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...new Set([...range.getClientRects()].map((box) => Math.round(box.top)))];
    };
    expect(sort.element().textContent).toBe("taux_horaire");
    const [first] = topsOf("taux_");
    const [second] = topsOf("horaire");
    expect(topsOf("taux_")).toHaveLength(1);
    expect(topsOf("horaire")).toHaveLength(1);
    expect(second).toBeGreaterThan(first!);
  });
});

// A relation was entered by copying a key from another table, and the grid showed keys only
// (gardening test of 2026-12-13, J9).
describe("the relations of a row", () => {
  beforeEach(() => {
    asked = [];
    sent = [];
    shop();
  });

  it("chooses the product of a new order among the products, by what names them", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByText(ORDER)).toBeVisible();
    await screen.getByRole("button", { name: "Ajouter une ligne" }).click();
    const panel = screen.getByRole("region", { name: "Nouvelle ligne de orders" });
    const field = panel.getByRole("combobox", { name: "product_id" });

    await field.click();
    const list = screen.getByRole("listbox", { name: "Lignes de products" });
    // Every product, by its name, its key under it.
    await expect.element(list.getByRole("option", { name: /^Banc de jardin/ })).toBeVisible();
    await expect.element(list.getByRole("option", { name: /^Bureau en chêne/ })).toBeVisible();
    await expect.element(list.getByText(BENCH)).toBeVisible();

    await userEvent.keyboard("JARD");
    const filter = JSON.stringify([{ column: "name", op: "contains", value: "JARD" }]);
    await expect
      .poll(() => asked)
      .toContainEqual({ table: "products", query: { limit: "20", sort: "name", filter } });
    await expect
      .element(list.getByRole("option", { name: /^Bureau en chêne/ }))
      .not.toBeInTheDocument();
    await list.getByRole("option", { name: /^Banc de jardin/ }).click();

    await expect.element(list).not.toBeInTheDocument();
    await expect.element(field).toHaveValue("Banc de jardin");
    await expect.element(field).toHaveAccessibleDescription(new RegExp(BENCH));
    await panel.getByLabelText("quantity", { exact: true }).fill("1");
    await panel.getByRole("button", { name: "Ajouter la ligne" }).click();
    await expect
      .poll(() => sent)
      .toEqual([
        { method: "POST", table: "orders", body: { values: { product_id: BENCH, quantity: "1" } } },
      ]);
  });

  it("chooses with the keys, and Escape closes the list, not the panel", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByText(ORDER)).toBeVisible();
    await screen.getByRole("button", { name: "Ajouter une ligne" }).click();
    const panel = screen.getByRole("region", { name: "Nouvelle ligne de orders" });
    const field = panel.getByRole("combobox", { name: "product_id" });

    await field.click();
    const list = screen.getByRole("listbox", { name: "Lignes de products" });
    await expect.element(list.getByRole("option", { name: /^Bureau en chêne/ })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(list).not.toBeInTheDocument();
    await expect.element(panel).toBeVisible();

    // Sorted by name: the bench, then the desk.
    await userEvent.keyboard("{ArrowDown}");
    await expect
      .element(list.getByRole("option", { name: /^Banc de jardin/ }))
      .toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect.element(field).toHaveValue("Bureau en chêne");
    await expect.element(field).toHaveAccessibleDescription(new RegExp(PRODUCT));
  });

  it("takes a key pasted whole, as before, then names its row", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByText(ORDER)).toBeVisible();
    await screen.getByRole("button", { name: "Ajouter une ligne" }).click();
    const panel = screen.getByRole("region", { name: "Nouvelle ligne de orders" });
    const field = panel.getByRole("combobox", { name: "product_id" });

    await field.fill(PRODUCT);
    await panel.getByLabelText("quantity", { exact: true }).fill("2");

    await expect.element(field).toHaveValue("Bureau en chêne");
    await expect.element(field).toHaveAccessibleDescription(new RegExp(PRODUCT));
    await panel.getByRole("button", { name: "Ajouter la ligne" }).click();
    await expect
      .poll(() => sent)
      .toEqual([
        {
          method: "POST",
          table: "orders",
          body: { values: { product_id: PRODUCT, quantity: "2" } },
        },
      ]);
  });

  it("says when no product holds what is typed", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByText(ORDER)).toBeVisible();
    await screen.getByRole("button", { name: "Ajouter une ligne" }).click();
    const panel = screen.getByRole("region", { name: "Nouvelle ligne de orders" });

    await panel.getByRole("combobox", { name: "product_id" }).click();
    await userEvent.keyboard("lampe");
    await expect
      .element(screen.getByRole("listbox", { name: "Lignes de products" }))
      .toHaveTextContent("Aucune ligne de products ne contient « lampe ».");
  });

  it("names in the grid the product of each order, asked once, which leads to its row (revision 15)", async () => {
    worker.use(getReadEnvironmentHealthMockHandler(healthAt(15)));
    const screen = await renderApp(page);
    const grid = screen.getByRole("table", { name: "Lignes de orders" });

    const desk = grid.getByRole("button", { name: "Bureau en chêne" });
    await expect.element(desk.first()).toBeVisible();
    // Both orders point at the desk: its key asked once.
    const filter = JSON.stringify([{ column: "id", op: "in", value: [PRODUCT] }]);
    expect(asked.filter((call) => call.table === "products")).toEqual([
      { table: "products", query: { limit: "100", filter } },
    ]);

    await desk.first().click();
    await expect.element(screen.getByRole("combobox", { name: "Table" })).toHaveValue("products");
    expect(screen.router.state.location.search).toEqual({
      table: "products",
      filters: [{ column: "id", op: "eq", value: PRODUCT }],
    });
    const rows = screen.getByRole("table", { name: "Lignes de products" });
    await expect.element(rows.getByText("Bureau en chêne")).toBeVisible();
    await expect.element(rows.getByText("Banc de jardin")).not.toBeInTheDocument();
  });

  it("keeps the keys in the grid of a project before revision 15, each leading to its row", async () => {
    worker.use(getReadEnvironmentHealthMockHandler(healthAt(14)));
    const screen = await renderApp(page);
    const grid = screen.getByRole("table", { name: "Lignes de orders" });

    await grid.getByRole("button", { name: PRODUCT }).first().click();
    await expect.element(screen.getByRole("combobox", { name: "Table" })).toHaveValue("products");
    expect(asked.some((call) => call.query.filter?.includes('"op":"in"'))).toBe(false);
  });
});

// The question of a deletion did not say that rows of other tables point at the row (gardening
// test of 2026-12-13, J10).
describe("what deleting a row does to the rows that point at it", () => {
  beforeEach(() => {
    asked = [];
    sent = [];
    shop();
  });

  /** The tables of the shop, the key of orders to products saying what a deletion does. */
  const orderKeyDoes = (
    onDelete: "no action" | "restrict" | "cascade" | "set null" | "set default",
  ) =>
    worker.use(
      getReadEnvironmentTablesMockHandler({
        ...tables,
        tables: tables.tables.map((table) => ({
          ...table,
          foreignKeys: table.foreignKeys.map((key) => ({ ...key, onDelete })),
        })),
      }),
    );

  /** Asks to delete the products whose keys are given, from the grid of products. */
  async function askToDelete(keys: string[]) {
    const screen = await renderApp(`${page}?table=products`);
    for (const key of keys) {
      await screen.getByRole("checkbox", { name: `Choisir la ligne ${key}` }).click();
    }
    await screen
      .getByRole("button", {
        name: keys.length === 1 ? "Supprimer 1 ligne" : `Supprimer ${keys.length} lignes`,
      })
      .click();
    const dialog = screen.getByRole("alertdialog", {
      name:
        keys.length === 1
          ? "Supprimer une ligne de products ?"
          : `Supprimer ${keys.length} lignes de products ?`,
    });
    return { screen, dialog };
  }

  it("counts the orders of a product, says the project will refuse, and leads to them (revision 15)", async () => {
    worker.use(getReadEnvironmentHealthMockHandler(healthAt(15)));
    orderKeyDoes("no action");
    const { screen, dialog } = await askToDelete([PRODUCT]);

    await expect
      .element(
        dialog.getByText(
          "2 lignes de orders renvoient à celle-ci par product_id : le projet refusera la suppression. Changez-les ou supprimez-les d'abord.",
          { exact: false },
        ),
      )
      .toBeVisible();
    const filter = JSON.stringify([{ column: "product_id", op: "eq", value: PRODUCT }]);
    expect(asked).toContainEqual({ table: "orders", query: { limit: "1", filter } });

    await dialog.getByRole("button", { name: "Voir ces lignes" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(screen.router.state.location.search).toEqual({
      table: "orders",
      filters: [{ column: "product_id", op: "eq", value: PRODUCT }],
    });
    await expect.element(screen.getByRole("combobox", { name: "Table" })).toHaveValue("orders");
    expect(sent).toEqual([]);
  });

  it.each([
    [
      "cascade",
      "2 lignes de orders renvoient à celle-ci par product_id : elles seront supprimées avec elle.",
    ],
    [
      "set null",
      "2 lignes de orders renvoient à celle-ci par product_id : leur colonne product_id sera vidée.",
    ],
    [
      "set default",
      "2 lignes de orders renvoient à celle-ci par product_id : leur colonne product_id reprendra sa valeur par défaut.",
    ],
  ] as const)("says what %s does to the orders of a product deleted", async (onDelete, said) => {
    worker.use(getReadEnvironmentHealthMockHandler(healthAt(15)));
    orderKeyDoes(onDelete);
    const { dialog } = await askToDelete([PRODUCT]);

    await expect.element(dialog.getByText(said, { exact: false })).toBeVisible();
  });

  it("counts the orders of several products in one request (revision 15)", async () => {
    worker.use(getReadEnvironmentHealthMockHandler(healthAt(15)));
    orderKeyDoes("cascade");
    const { dialog } = await askToDelete([PRODUCT, BENCH]);

    await expect
      .element(
        dialog.getByText(
          "2 lignes de orders renvoient à celles-ci par product_id : elles seront supprimées avec elles.",
        ),
      )
      .toBeVisible();
    const filter = JSON.stringify([{ column: "product_id", op: "in", value: [PRODUCT, BENCH] }]);
    expect(asked.filter((call) => call.table === "orders")).toEqual([
      { table: "orders", query: { limit: "1", filter } },
    ]);
    // Several rows: no one value to show their rows by.
    await expect
      .element(dialog.getByRole("button", { name: "Voir ces lignes" }))
      .not.toBeInTheDocument();
  });

  it("says nothing more of a product no order points at", async () => {
    worker.use(getReadEnvironmentHealthMockHandler(healthAt(15)));
    orderKeyDoes("no action");
    const { dialog } = await askToDelete([BENCH]);

    await expect
      .element(dialog.getByText("Elle est supprimée de la base de Local. Cela ne s'annule pas."))
      .toBeVisible();
    await expect.element(dialog.getByText(/renvoi/)).not.toBeInTheDocument();
    const filter = JSON.stringify([{ column: "product_id", op: "eq", value: BENCH }]);
    expect(asked).toContainEqual({ table: "orders", query: { limit: "1", filter } });
  });

  it("counts the orders of one product before revision 15, without saying what the code declares", async () => {
    worker.use(getReadEnvironmentHealthMockHandler(healthAt(14)));
    const { dialog } = await askToDelete([PRODUCT]);

    await expect
      .element(
        dialog.getByText(
          "2 lignes de orders renvoient à celle-ci par product_id. Selon ce que le code déclare, le projet refusera la suppression, ou les supprimera ou les changera avec elle.",
          { exact: false },
        ),
      )
      .toBeVisible();
  });

  it("does not count the orders of several products before revision 15, which has no filter in", async () => {
    worker.use(getReadEnvironmentHealthMockHandler(healthAt(14)));
    const { dialog } = await askToDelete([PRODUCT, BENCH]);

    await expect
      .element(dialog.getByText("Elles sont supprimées de la base de Local. Cela ne s'annule pas."))
      .toBeVisible();
    await expect.element(dialog.getByText(/renvoi/)).not.toBeInTheDocument();
    expect(asked.filter((call) => call.table === "orders")).toEqual([]);
  });
});

// Rows were added one at a time only (gardening test of 2026-12-13, J11).
describe("rows added together, pasted in JSON or from a spreadsheet", () => {
  /** The rows the project wrote for a batch: each with its key and its default. */
  const batchWrites = () =>
    worker.use(
      getInsertEnvironmentRowsMockHandler(
        write(({ rows }: { rows: Record<string, unknown>[] }) => ({
          rows: rows.map((values, index) => ({
            id: `01a1d2b6-4f0e-7c19-a8d3-5b7e9c2f4a${String(20 + index)}`,
            status: null,
            created_at: "2026-11-15T10:00:00.000Z",
            ...values,
          })),
        })),
      ),
    );

  beforeEach(() => {
    asked = [];
    sent = [];
    batchWrites();
    worker.use(getReadEnvironmentHealthMockHandler(healthAt(15)));
  });

  async function openBulk() {
    const screen = await renderApp(page);
    await expect.element(screen.getByText(ORDER)).toBeVisible();
    await screen.getByRole("button", { name: "Ajouter en lot" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter des lignes à orders" });
    return { screen, dialog, field: dialog.getByRole("textbox", { name: "Lignes à ajouter" }) };
  }

  it("adds rows copied from a spreadsheet, shown before anything is sent (revision 15)", async () => {
    const { screen, dialog, field } = await openBulk();

    await field.fill(`product_id\tquantity\tstatus\n${PRODUCT}\t2\tpaid\n${BENCH}\t1\t\n`);
    await expect
      .element(dialog.getByText("2 lignes lues en CSV, à ajouter telles que ci-dessous."))
      .toBeVisible();
    const preview = dialog.getByRole("table", { name: "Aperçu des lignes à ajouter" });
    await expect.element(preview.getByText(BENCH)).toBeVisible();
    // The empty cell of the bench: its status left to its default.
    await expect.element(preview.getByText("défaut")).toBeVisible();
    expect(sent).toEqual([]);

    await dialog.getByRole("button", { name: "Ajouter les 2 lignes" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(screen.getByText("2 lignes ajoutées.")).toBeVisible();
    expect(sent).toEqual([
      {
        method: "POST",
        table: "orders",
        body: {
          rows: [
            { product_id: PRODUCT, quantity: "2", status: "paid" },
            { product_id: BENCH, quantity: "1" },
          ],
        },
      },
    ]);
    await expect.poll(() => asked.filter((call) => call.table === "orders").length).toBe(2);
  });

  it("adds the rows of a list in JSON, their values as they are", async () => {
    const { dialog, field } = await openBulk();

    await field.fill(JSON.stringify([{ product_id: PRODUCT, quantity: 3, status: null }]));
    await expect
      .element(dialog.getByText("1 ligne lue en JSON, à ajouter telles que ci-dessous."))
      .toBeVisible();
    await dialog.getByRole("button", { name: "Ajouter la ligne" }).click();

    await expect
      .poll(() => sent)
      .toEqual([
        {
          method: "POST",
          table: "orders",
          body: { rows: [{ product_id: PRODUCT, quantity: 3, status: null }] },
        },
      ]);
  });

  it("shows the dates of a French spreadsheet as they will be sent (K17)", async () => {
    const { dialog, field } = await openBulk();

    await field.fill("quantity;created_at\n2;05/12/2026 14:30\n3;06/12/2026 14:30");
    await expect
      .element(
        dialog.getByText(/^2 valeurs converties : « 05\/12\/2026 14:30 » devient 2026-12-05T14:30/),
      )
      .toBeVisible();
    const preview = dialog.getByRole("table", { name: "Aperçu des lignes à ajouter" });
    await expect.element(preview.getByText(/^2026-12-05T14:30/)).toBeVisible();

    await field.fill("quantity;created_at\n2;14/2026");
    await expect
      .element(dialog.getByText(/^Ligne 1, colonne created_at : « 14\/2026 » n'est pas une date\./))
      .toBeVisible();
    await expect.element(dialog.getByRole("button", { name: "Ajouter les lignes" })).toBeDisabled();
    expect(sent).toEqual([]);
  });

  it("says what is wrong with what is pasted, and sends nothing", async () => {
    const { dialog, field } = await openBulk();
    const add = dialog.getByRole("button", { name: "Ajouter les lignes" });

    await field.fill("product_id;nope\nabc;1");
    await expect.element(dialog.getByText("Colonne inconnue de orders : nope.")).toBeVisible();
    await expect.element(field).toHaveAttribute("aria-invalid", "true");
    await expect.element(add).toBeDisabled();

    await field.fill('[{"quantity": 1}, 2]');
    await expect
      .element(
        dialog.getByText(
          "L'élément 2 n'est pas un objet : chaque ligne s'écrit { \"colonne\": valeur }.",
        ),
      )
      .toBeVisible();
    await expect.element(add).toBeDisabled();
    expect(sent).toEqual([]);
  });

  it("says which row the project refuses, adds none, and keeps what was pasted", async () => {
    worker.use(
      http.post("*/projects/:projectId/environments/:environmentId/tables/:table/rows/batch", () =>
        HttpResponse.json(
          {
            message:
              'Row 2: null value in column "quantity" of relation "orders" violates not-null constraint',
          },
          { status: 400 },
        ),
      ),
    );
    const { dialog, field } = await openBulk();

    const pasted = `product_id,quantity\n${PRODUCT},2\n${BENCH},\n`;
    await field.fill(pasted);
    await dialog.getByRole("button", { name: "Ajouter les 2 lignes" }).click();

    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        "Le projet refuse la ligne 2 : quantity est obligatoire : donnez-lui une valeur. Aucune ligne n'est ajoutée.",
      );
    await expect.element(field).toHaveValue(pasted);
  });

  /** A CSV of `count` orders, whose quantities are the numbers of their rows. */
  const orders = (count: number, from = 1) =>
    `product_id,quantity\n${Array.from({ length: count }, (_, index) => `${PRODUCT},${from + index}\n`).join("")}`;
  const quantities = () =>
    (sent as { body: { rows: { quantity: string }[] } }[]).map(({ body }) => [
      body.rows[0]!.quantity,
      body.rows.at(-1)!.quantity,
    ]);

  it("sends more than 100 rows by the hundred, in their order (K18)", async () => {
    const { screen, dialog, field } = await openBulk();

    await field.fill(orders(250));
    await dialog.getByRole("button", { name: "Ajouter les 250 lignes" }).click();

    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(screen.getByText("250 lignes ajoutées.")).toBeVisible();
    expect(quantities()).toEqual([
      ["1", "100"],
      ["101", "200"],
      ["201", "250"],
    ]);
    // Read again once, at the end.
    await expect.poll(() => asked.filter((call) => call.table === "orders").length).toBe(2);
  });

  it("stops at the first rows refused, says what is in, and keeps the others to be sent (K18)", async () => {
    const { screen, dialog, field } = await openBulk();
    worker.use(
      http.post(
        "*/projects/:projectId/environments/:environmentId/tables/:table/rows/batch",
        async ({ request }) => {
          const { rows } = (await request.clone().json()) as { rows: { quantity: string }[] };
          const refused = rows.findIndex((row) => row.quantity === "145");
          if (refused === -1) return undefined;
          sent.push({ method: "POST", table: "orders", body: { rows } });
          return HttpResponse.json(
            { message: `Row ${refused + 1}: invalid input syntax for type integer: "145"` },
            { status: 400 },
          );
        },
      ),
    );

    await field.fill(orders(250));
    await dialog.getByRole("button", { name: "Ajouter les 250 lignes" }).click();

    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        "100 lignes sont ajoutées et ne sont plus dans le champ. Le projet refuse la ligne 145, la 45 de celles qui restent : « 145 » n'est pas un nombre entier.",
      );
    expect(quantities()).toEqual([
      ["1", "100"],
      ["101", "200"],
    ]);
    // What is in would be added twice: the field has only the others.
    await expect.element(field).toHaveValue(orders(150, 101));
    await expect.poll(() => asked.filter((call) => call.table === "orders").length).toBe(2);

    sent = [];
    batchWrites();
    await field.fill(orders(150, 101).replace(",145\n", ",7\n"));
    await dialog.getByRole("button", { name: "Ajouter les 150 lignes" }).click();
    await expect.element(screen.getByText("150 lignes ajoutées.")).toBeVisible();
    expect(quantities()).toEqual([
      ["101", "200"],
      ["201", "250"],
    ]);
  });

  it("says that rows may be in when their answer is lost, after those that are (K18)", async () => {
    const { dialog, field } = await openBulk();
    worker.use(
      http.post(
        "*/projects/:projectId/environments/:environmentId/tables/:table/rows/batch",
        async ({ request }) => {
          const { rows } = (await request.clone().json()) as { rows: { quantity: string }[] };
          return rows[0]!.quantity === "101" ? HttpResponse.error() : undefined;
        },
      ),
    );

    await field.fill(orders(250));
    await dialog.getByRole("button", { name: "Ajouter les 250 lignes" }).click();

    await expect
      .element(dialog.getByRole("alert"))
      .toMatchTextContent(
        /^100 lignes sont ajoutées et ne sont plus dans le champ\. .*Les 100 suivantes ont pu l'être aussi : relisez la table avant de recommencer\.$/,
      );
    await expect.element(field).toHaveValue(orders(150, 101));
  });

  it("stops when asked, once the rows on their way are in (K18)", async () => {
    let answer = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    onTestFinished(answer);
    const { screen, dialog, field } = await openBulk();
    worker.use(
      http.post(
        "*/projects/:projectId/environments/:environmentId/tables/:table/rows/batch",
        async ({ request }) => {
          const { rows } = (await request.clone().json()) as { rows: { quantity: string }[] };
          if (rows[0]!.quantity === "101") await answered;
          return undefined;
        },
      ),
    );

    await field.fill(orders(250));
    await dialog.getByRole("button", { name: "Ajouter les 250 lignes" }).click();
    await expect.element(dialog.getByText("100 lignes ajoutées sur 250…")).toBeVisible();
    await dialog.getByRole("button", { name: "Arrêter" }).click();
    answer();

    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        "200 lignes sont ajoutées et ne sont plus dans le champ. Les 50 autres y restent.",
      );
    expect(quantities()).toEqual([
      ["1", "100"],
      ["101", "200"],
    ]);
    await expect.element(field).toHaveValue(orders(50, 201));
    await expect.element(screen.getByText("200 lignes ajoutées.")).toBeInTheDocument();
  });

  it("says to regenerate a project before revision 15, which adds a row at a time", async () => {
    worker.use(getReadEnvironmentHealthMockHandler(healthAt(14)));
    const { dialog } = await openBulk();

    await expect
      .element(dialog.getByText(/sert la révision 14 de l'API d'administration/))
      .toBeVisible();
    await expect
      .element(
        dialog.getByText(
          /Mettez à jour le code de l'outil, dans les réglages du projet, pour avoir la révision 15/,
        ),
      )
      .toBeVisible();
    await expect.element(dialog.getByRole("textbox")).not.toBeInTheDocument();
    await dialog.getByRole("button", { name: "Fermer" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
  });
});
