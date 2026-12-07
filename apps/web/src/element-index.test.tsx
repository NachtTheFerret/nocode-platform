// The element index in the editor (ADR 0020): the home lists the elements of the branch and what is
// wrong with them, and an element file says in its header what it declares, read again as it is
// typed.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { ElementIndex, Repository } from "#src/api/generated/api.schemas";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};
const at = (line: number) => ({ from: line * 10, to: line * 10 + 5, line, endLine: line + 3 });

const SHIP_ORDER = "apps/api/src/orders/ship-order.workflow.ts";
const ODD = "apps/api/src/orders/odd.workflow.ts";
const files: Record<string, string> = {
  [SHIP_ORDER]: `import { sleep } from "@repo/workflow";

import { orderCreatedEvent } from "#src/orders/order-created.event";

@Workflow({ slug: "ship-order", name: "Expédier une commande", trigger: { type: "event", event: "order.created" } })
export class ShipOrderWorkflow {
  async run() {
    await sleep("1h", { key: "cool_down" });
  }
}
`,
  [ODD]: `const SLUG = "odd";
@Workflow({ slug: SLUG, trigger: { type: "http" }, route: { method: "POST", path: "/odd" } })
export class OddWorkflow {}
`,
};

let index: ElementIndex | "failed" = {
  branch: "main",
  head: HEAD,
  truncated: false,
  elements: [
    {
      kind: "workflow",
      path: SHIP_ORDER,
      at: at(3),
      declaredAs: "ShipOrderWorkflow",
      slug: "ship-order",
      name: "Expédier une commande",
      version: 2,
      trigger: { type: "event", event: "order.created" },
      emits: [],
      waits: [],
    },
    {
      kind: "workflow",
      path: "apps/api/src/orders/create-order.workflow.ts",
      at: at(5),
      slug: "create-order",
      name: "Créer une commande",
      version: 1,
      trigger: { type: "http", method: "POST", path: "/orders" },
      emits: ["order.created"],
      waits: [],
    },
    {
      kind: "event",
      path: "apps/api/src/orders/order-created.event.ts",
      at: at(1),
      name: "order.created",
      fields: ["order_id"],
    },
    {
      kind: "table",
      path: "packages/db/src/tables/orders.table.ts",
      at: at(4),
      name: "orders",
      columns: [{ name: "id", type: "uuid", at: at(5) }],
    },
  ],
  problems: [
    {
      severity: "warning",
      code: "workflow-in-no-module",
      message:
        "ShipOrderWorkflow n'est dans les providers d'aucun module : son application ne le lance pas.",
      path: SHIP_ORDER,
      at: at(3),
    },
  ],
};

/** The index as the branch has it, whatever a test made of it. */
const indexed = index;

mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({ branch: "main", head: HEAD, drafts: [] }),
  ),
  http.get("*/projects/:projectId/repository/index", () =>
    index === "failed"
      ? HttpResponse.json(
          { statusCode: 503, problem: "executor_unavailable", message: "Down" },
          { status: 503 },
        )
      : HttpResponse.json(index),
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
          sha: "a".repeat(40),
          commit: HEAD,
          size: content.length,
          encoding: "utf-8",
          content,
        });
  }),
);

const editor = "/projects/boutique/editor";

describe("the element index", () => {
  it("lists the elements of the branch by kind, and what is wrong with them", async () => {
    const screen = await renderApp(editor);
    const elements = screen.getByRole("region", { name: "Éléments" });

    await expect.element(elements.getByRole("heading", { name: "Workflows · 2" })).toBeVisible();
    await expect.element(elements.getByRole("heading", { name: "Événements · 1" })).toBeVisible();
    await expect.element(elements.getByRole("heading", { name: "Tables · 1" })).toBeVisible();
    await expect.element(elements.getByText("POST /orders")).toBeVisible();
    await expect.element(elements.getByText("v2", { exact: true })).toBeVisible();
    await expect.element(elements.getByRole("heading", { name: "Problèmes · 1" })).toBeVisible();
    await expect
      .element(elements.getByText(/ShipOrderWorkflow n'est dans les providers d'aucun module/))
      .toBeVisible();
    await expect
      .element(elements.getByRole("link", { name: "ship-order.workflow.ts:3" }))
      .toBeVisible();

    await elements.getByRole("link", { name: "ship-order", exact: true }).click();
    await expect
      .poll(() => screen.router.state.location.search)
      .toEqual({ branch: "main", path: SHIP_ORDER });
  });

  it("says why the index could not be read, and reads it again", async () => {
    index = "failed";
    const screen = await renderApp(editor);
    const elements = screen.getByRole("region", { name: "Éléments" });

    await expect
      .element(elements.getByText(/Les éléments de la branche n'ont pas pu se lire/))
      .toBeVisible();
    await expect.element(elements.getByRole("button", { name: "Réessayer" })).toBeVisible();
  });

  it("says in the header of an element file what it declares", async () => {
    const screen = await renderApp(`${editor}?path=${SHIP_ORDER}`);
    const title = screen.getByRole("heading", { name: "ship-order.workflow.ts", level: 1 });
    await expect.element(title).toBeVisible();
    const header = title.element().parentElement!;

    await expect
      .poll(() => header.querySelector("[data-element]")?.textContent)
      .toBe("Workflowship-orderExpédier une commandeorder.created");
  });

  it("tells what it cannot read in an element file", async () => {
    const screen = await renderApp(`${editor}?path=${ODD}`);

    await expect
      .element(
        screen.getByText(
          "Le slug d'un workflow s'écrit tel quel, entre guillemets : l'outil ne le lit pas autrement.",
        ),
      )
      .toBeVisible();
    // In the header, and at the top of the organigramme.
    await expect.element(screen.getByText("POST /odd").first()).toBeVisible();
  });
});

describe("a workflow opened by its slug", () => {
  it("opens the file of the workflow in the editor, in place of the address that asked", async () => {
    index = indexed;
    const screen = await renderApp(`${editor}?workflow=ship-order`);

    await expect
      .element(screen.getByRole("heading", { name: "ship-order.workflow.ts", level: 1 }))
      .toBeVisible();
    expect(screen.router.state.location.search).toEqual({ path: SHIP_ORDER });
  });

  it("says a workflow the branch does not have, and opens the editor from there", async () => {
    index = indexed;
    const screen = await renderApp(`${editor}?workflow=nowhere`);

    await expect
      .element(screen.getByRole("heading", { name: "Workflow introuvable", level: 1 }))
      .toBeVisible();
    await expect
      .element(screen.getByText(/n'est pas dans la branche/))
      .toHaveTextContent("Le workflow nowhere n'est pas dans la branche main.");
    await expect
      .element(screen.getByRole("link", { name: "Ouvrir l'éditeur" }))
      .toHaveAttribute("href", "/projects/boutique/editor?branch=main");
  });
});
