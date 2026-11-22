// The organigramme of a workflow in the editor (ADR 0019), read only: it opens by default, a click
// on a part opens its drawer, « Voir dans le code » goes to its line, and the view chosen stays.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository } from "#src/api/generated/api.schemas";
import { getPreferences, setPreferences } from "#src/lib/preferences";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};

const SHIP_ORDER = "apps/api/src/orders/ship-order.workflow.ts";
const EVENT = "apps/api/src/orders/order-created.event.ts";
const files: Record<string, string> = {
  [SHIP_ORDER]: `import { orderCreatedEvent } from "#src/orders/order-created.event";

@Workflow({ slug: "ship-order", name: "Expédier une commande", trigger: { type: "event", event: orderCreatedEvent.name } })
export class ShipOrderWorkflow {
  async run(ctx: WorkflowContext, input: { order_id: string }) {
    await ctx.try("shipping", {
      steps: async (tryCtx) => {
        await tryCtx.step("label", (stepInfo) => httpRequest({ method: "POST", url: "https://carrier.example/labels" }, stepInfo), { attempts: 3 });
        await tryCtx.sleep("cool_down", "1h");
      },
      catch: async (catchCtx) => {
        await catchCtx.emit("shipping.failed", { order_id: input.order_id });
      },
    });
    if (input.order_id === "") {
      throw new WorkflowError(400, "No order");
    }
  }
}
`,
  [EVENT]: `export const orderCreatedEvent = defineEvent("order.created", z.object({ order_id: z.uuid() }));\n`,
};

mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({ branch: "main", head: HEAD, drafts: [] }),
  ),
  http.get("*/projects/:projectId/repository/index", () =>
    HttpResponse.json({
      branch: "main",
      head: HEAD,
      truncated: false,
      problems: [],
      elements: [
        {
          kind: "workflow",
          path: SHIP_ORDER,
          at: { from: 0, to: 10, line: 3, endLine: 20 },
          declaredAs: "ShipOrderWorkflow",
          slug: "ship-order",
          version: 1,
          trigger: { type: "event", event: "order.created" },
          emits: ["shipping.failed"],
          waits: [],
        },
      ],
    }),
  ),
  http.get("*/projects/:projectId/repository/tree", ({ request }) =>
    HttpResponse.json({
      branch: "main",
      path: new URL(request.url).searchParams.get("path") ?? "",
      entries: [],
    }),
  ),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const content = files[path]!;
    return HttpResponse.json({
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

/** The editor at a file, with the preferences set before: as a reload reads them. */
const open = (path: string) =>
  renderApp(`/projects/boutique/editor?path=${path}`, { keepPreferences: true });

describe("the organigramme of a workflow", () => {
  it("opens first, from its trigger to its end, the event named by the index", async () => {
    setPreferences({ editorView: "organigram" });
    const screen = await open(SHIP_ORDER);
    const organigram = screen.getByRole("group", { name: "Organigramme de ship-order" });

    await expect.element(organigram).toBeVisible();
    // The editor fills the screen: the page keeps no gutter for a scroll bar it never shows.
    expect(getComputedStyle(document.documentElement).scrollbarGutter).toBe("auto");
    await expect.element(organigram.getByText("order.created").first()).toBeVisible();
    await expect
      .element(organigram.getByRole("button", { name: /shipping Essayer/ }))
      .toBeVisible();
    await expect
      .element(organigram.getByRole("button", { name: /label Appel HTTP/ }))
      .toBeVisible();
    await expect.element(organigram.getByText("https://carrier.example/labels")).toBeVisible();
    await expect
      .element(organigram.getByRole("button", { name: /cool_down Dormir/ }))
      .toBeVisible();
    await expect.element(organigram.getByText("En cas d'échec")).toBeVisible();
    await expect
      .element(organigram.getByRole("button", { name: /Émettre shipping\.failed/ }))
      .toBeVisible();
    await expect
      .element(organigram.getByRole("button", { name: /input.order_id est vide Si/ }))
      .toBeVisible();
    await expect
      .element(organigram.getByRole("button", { name: /Échouer 400 « No order »/ }))
      .toBeVisible();
    await expect
      .element(organigram.getByText("Fin · pas de réponse (lancé par un événement)"))
      .toBeVisible();
    await expect
      .element(
        screen
          .getByRole("radio", { name: "Organigramme" })
          .or(screen.getByRole("button", { name: "Organigramme" })),
      )
      .toHaveAttribute("aria-pressed", "true");
  });

  it("opens the drawer of a part, closes it with Échap, and goes to its line in the code", async () => {
    setPreferences({ editorView: "organigram" });
    const screen = await open(SHIP_ORDER);
    await screen.getByRole("button", { name: /cool_down Dormir/ }).click();

    const drawer = screen.getByRole("complementary", { name: "cool_down · Dormir" });
    await expect.element(drawer.getByText("shipping.try.cool_down")).toBeVisible();
    await expect.element(drawer.getByText("ligne 9")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(drawer).not.toBeInTheDocument();

    await screen.getByRole("button", { name: /cool_down Dormir/ }).click();
    await screen.getByRole("button", { name: "Voir dans le code" }).click();
    await expect
      .element(screen.getByRole("group", { name: "Organigramme de ship-order" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByText("Ln 9, Col 1")).toBeVisible();
    expect(getPreferences().editorView).toBe("code");
  });

  it("opens in the view chosen last, and keeps a new choice", async () => {
    setPreferences({ editorView: "code" });
    const screen = await open(SHIP_ORDER);

    await expect.element(screen.getByText("Ln 1, Col 1")).toBeVisible();
    expect(screen.getByRole("group", { name: "Organigramme de ship-order" }).query()).toBeNull();
    // The code takes the whole height of the pane: no ceiling, which cut it on a tall screen.
    expect(getComputedStyle(document.querySelector(".cm-editor")!).maxHeight).toBe("none");
    await screen.getByRole("button", { name: "Organigramme", exact: true }).click();
    await expect
      .element(screen.getByRole("group", { name: "Organigramme de ship-order" }))
      .toBeVisible();
    expect(getPreferences().editorView).toBe("organigram");
  });

  it("has no organigramme for a file that is not a workflow", async () => {
    setPreferences({ editorView: "organigram" });
    const screen = await open(EVENT);

    await expect.element(screen.getByText("Ln 1, Col 1")).toBeVisible();
    expect(screen.getByRole("button", { name: "Organigramme" }).query()).toBeNull();
  });
});
