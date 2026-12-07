// The pile of a workflow in the editor (ADR 0019, F-pile), read only: each part one under the other
// as its code reads, its blocks folded on demand, a click on a row opens its drawer. And the frames
// of the steps in its code (V2-code): each part `run` calls is framed, the frame of the caret lit
// with the method of its step.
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

const SHIP_ORDER = "apps/api/src/orders/workflows/ship-order.workflow.ts";
const EVENT = "apps/api/src/orders/events/order-created.event.ts";
const CLOSE_ORDER = "apps/api/src/orders/workflows/close-order.workflow.ts";
const files: Record<string, string> = {
  [CLOSE_ORDER]: `import { Workflow } from "@repo/workflow";

@Workflow({ slug: "close-order", trigger: { type: "manual" } })
export class CloseOrderWorkflow {
  async run(input: { order_id: string }) {
    return { order_id: input.order_id, closed: true };
  }
}
`,
  [SHIP_ORDER]: `import { emit, group, rollback, sleep, Step } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";

import { orderCreatedEvent } from "#src/orders/events/order-created.event";

@Workflow({ slug: "ship-order", trigger: { type: "event", event: orderCreatedEvent.name } })
export class ShipOrderWorkflow {
  async run(input: { order_id: string }) {
    await group("shipping", async () => {
      try {
        await this.label();
        await sleep("1h", { key: "cool_down" });
      } catch {
        await rollback();
        await emit("shipping.failed", { order_id: input.order_id });
      } finally {
        await this.report();
      }
    });
    if (input.order_id === "") {
      throw new WorkflowError(400, "No order");
    }
  }

  @Step({ attempts: 3, undo: "cancelLabel" })
  async label() {
    return httpRequest({ method: "POST", url: "https://carrier.example/labels" });
  }

  @Step()
  async cancelLabel() {
    return httpRequest({ method: "DELETE", url: "https://carrier.example/labels/1" });
  }

  @Step()
  async report() {
    return { done: true };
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
  http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
    const body = (await request.json()) as { path: string; content: string | null };
    return HttpResponse.json({
      branch: "main",
      path: body.path,
      content: body.content,
      base: HEAD,
      baseSha: "a".repeat(40),
      updatedAt: "2026-11-24T10:00:00.000Z",
    });
  }),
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
          at: { from: 0, to: 10, line: 6, endLine: 39 },
          declaredAs: "ShipOrderWorkflow",
          slug: "ship-order",
          version: 1,
          trigger: { type: "event", event: "order.created" },
          emits: ["shipping.failed"],
          waits: [],
        },
        {
          kind: "event",
          path: EVENT,
          at: { from: 0, to: 10, line: 1, endLine: 1 },
          declaredAs: "orderCreatedEvent",
          name: "order.created",
          fields: ["order_id"],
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

describe("the pile of a workflow", () => {
  it("reads from its trigger to its end, each part under the block it is in", async () => {
    setPreferences({ editorView: "pile" });
    const screen = await open(SHIP_ORDER);
    const pile = screen.getByRole("list", { name: "Pile de ship-order" });

    await expect.element(pile).toBeVisible();
    // The trigger and the fields of its event, which the index of the branch knows.
    const trigger = pile.getByRole("listitem").first();
    await expect
      .poll(() => trigger.element().textContent)
      .toMatch(/^Quand order\.created est émis\s*entrée order_id\s*Déclencheur$/);
    await expect
      .element(pile.getByRole("button", { name: /^shipping Groupe 3 étapes$/ }))
      .toBeVisible();
    await expect.element(pile.getByRole("button", { name: /^Essayer 2 étapes$/ })).toBeVisible();
    await expect
      .element(
        pile.getByRole("button", {
          name: /^label Appel HTTP POST https:\/\/carrier\.example\/labels · 3 essais$/,
        }),
      )
      .toBeVisible();
    await expect.element(pile.getByRole("button", { name: /^cool_down Dormir 1h$/ })).toBeVisible();
    // « En cas d'échec » and « Toujours », each with its parts; rollback says what it undoes.
    const caught = pile.getByRole("group", { name: "En cas d'échec" });
    await expect
      .element(
        caught.getByRole("button", { name: /^Défaire ce bloc défait les étapes de shipping$/ }),
      )
      .toBeVisible();
    await expect
      .element(caught.getByRole("button", { name: /^Émettre shipping\.failed$/ }))
      .toBeVisible();
    await expect
      .element(
        pile
          .getByRole("group", { name: "Toujours" })
          .getByRole("button", { name: /^report Étape de code$/ }),
      )
      .toBeVisible();
    // A Si: its condition in words, the branch it lacks, the first row of the other.
    await expect
      .element(pile.getByRole("button", { name: /^input\.order_id est vide Si Sinon : rien$/ }))
      .toBeVisible();
    await expect
      .element(pile.getByRole("button", { name: /^Alors Échouer 400 « No order »$/ }))
      .toBeVisible();
    await expect
      .element(pile.getByText(/^Fin · pas de réponse \(lancé par un événement\)/))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Pile", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
  });

  it("folds a block with its chevron, and unfolds the Pour défaire of a step", async () => {
    setPreferences({ editorView: "pile" });
    const screen = await open(SHIP_ORDER);
    const pile = screen.getByRole("list", { name: "Pile de ship-order" });
    const label = pile.getByRole("button", { name: /^label Appel HTTP/ });
    await expect.element(label).toBeVisible();

    await pile.getByRole("button", { name: "Replier shipping" }).click();
    await expect.element(label).not.toBeInTheDocument();
    await expect
      .element(pile.getByRole("button", { name: "Déplier shipping" }))
      .toHaveAttribute("aria-expanded", "false");
    await pile.getByRole("button", { name: "Déplier shipping" }).click();
    await expect.element(label).toBeVisible();

    // What undoes a step is folded under it until it is asked for.
    const undo = pile.getByRole("button", { name: "Déplier Pour défaire : cancelLabel" });
    await expect.element(undo).toHaveAttribute("aria-expanded", "false");
    expect(pile.getByRole("button", { name: /^cancelLabel Appel HTTP/ }).query()).toBeNull();
    await undo.click();
    await expect
      .element(
        pile.getByRole("button", {
          name: /^cancelLabel Appel HTTP DELETE https:\/\/carrier\.example\/labels\/1$/,
        }),
      )
      .toBeVisible();
  });

  it("opens the drawer of a row, closes it with Échap, and goes to its line in the code", async () => {
    setPreferences({ editorView: "pile" });
    const screen = await open(SHIP_ORDER);
    await screen.getByRole("button", { name: /^cool_down Dormir/ }).click();

    const drawer = screen.getByRole("complementary", { name: "cool_down · Dormir" });
    await expect.element(drawer.getByText("shipping.cool_down")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /^cool_down Dormir/ }))
      .toHaveAttribute("aria-pressed", "true");
    await userEvent.keyboard("{Escape}");
    await expect.element(drawer).not.toBeInTheDocument();

    await screen.getByRole("button", { name: /^cool_down Dormir/ }).click();
    await screen.getByRole("button", { name: "Voir dans le code" }).click();
    await expect
      .element(screen.getByRole("list", { name: "Pile de ship-order" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByText("Ln 12, Col 1")).toBeVisible();
    expect(getPreferences().editorView).toBe("code");
  });

  it("says where a part is in the code and the way there on one line", async () => {
    setPreferences({ editorView: "pile" });
    const screen = await open(SHIP_ORDER);
    await screen.getByRole("button", { name: /^cool_down Dormir/ }).click();
    const drawer = screen.getByRole("complementary", { name: "cool_down · Dormir" });
    const where = drawer.getByText("ligne 12", { exact: true });
    await expect.element(where).toBeVisible();
    const line = where.element().getBoundingClientRect();
    const button = drawer
      .getByRole("button", { name: "Voir dans le code" })
      .element()
      .getBoundingClientRect();
    // Beside it, not a button alone under the list.
    expect(button.left).toBeGreaterThan(line.right);
    expect(Math.abs(button.top + button.height / 2 - (line.top + line.height / 2))).toBeLessThan(4);
  });

  it("shows what a workflow gives back as code, in the colours of the editor", async () => {
    setPreferences({ editorView: "pile" });
    const screen = await open(CLOSE_ORDER);
    await screen.getByRole("button", { name: /^Rendre/ }).click();
    const drawer = screen.getByRole("complementary", { name: "Rendre · Rendre" });
    await expect.element(drawer).toBeVisible();
    const value = () => drawer.element().querySelector("dd code");
    await expect
      .poll(() => value()?.textContent)
      .toBe("{ order_id: input.order_id, closed: true }");
    // Read as an expression, an object and not a block: its names in colour once the highlighter
    // is loaded.
    await expect
      .poll(() => value()?.querySelectorAll("span[style]").length ?? 0, { timeout: 5000 })
      .toBeGreaterThanOrEqual(3);
  });

  it("is the view a workflow opens in when none was chosen, each view named beside its icon", async () => {
    // A first visit: the preferences at their defaults.
    const screen = await renderApp(`/projects/boutique/editor?path=${SHIP_ORDER}`);
    await expect.element(screen.getByRole("list", { name: "Pile de ship-order" })).toBeVisible();
    const views = screen.getByRole("group", { name: "Vue du workflow" });
    await expect
      .element(views.getByRole("button", { name: "Pile", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
    // An icon each, which is not read: the names stay what the buttons are called.
    expect(views.element().querySelectorAll("button > svg[aria-hidden='true']")).toHaveLength(3);
    expect(getPreferences().editorView).toBe("pile");
  });

  it("is the view chosen last, kept from the code", async () => {
    setPreferences({ editorView: "code" });
    const screen = await open(SHIP_ORDER);
    await expect.element(screen.getByText("Ln 1, Col 1")).toBeVisible();

    await screen.getByRole("button", { name: "Pile", exact: true }).click();
    await expect.element(screen.getByRole("list", { name: "Pile de ship-order" })).toBeVisible();
    expect(getPreferences().editorView).toBe("pile");
  });
});

/** The labels of the frames drawn, in their order. */
const frameLabels = () =>
  [...document.querySelectorAll(".cm-step-frame-label")].map((label) => label.textContent);

/** The line of the editor, from 1. */
const lineOf = (number: number) => document.querySelectorAll(".cm-content .cm-line")[number - 1];

describe("the frames of the steps in the code", () => {
  it("frames each part run calls, a block around what it holds, never a block of code", async () => {
    setPreferences({ editorView: "code" });
    const screen = await open(SHIP_ORDER);
    await expect.element(screen.getByText("Ln 1, Col 1")).toBeVisible();

    await expect
      .poll(frameLabels)
      .toEqual([
        "shipping · Groupe",
        "Essayer",
        "label · Appel HTTP",
        "cool_down · Dormir",
        "Défaire ce bloc",
        "shipping.failed · Émettre",
        "report · Étape de code",
        "Si",
        "Échouer",
      ]);
    // Each frame takes room over its first line and under its last one, its number with it.
    expect(lineOf(9)?.classList).toContain("cm-frame-top-1");
    expect(lineOf(19)?.classList).toContain("cm-frame-bottom-1");
    expect(lineOf(8)?.className).not.toMatch(/cm-frame/);
    const number9 = [...document.querySelectorAll(".cm-lineNumbers .cm-gutterElement")].find(
      (element) => element.textContent === "9",
    );
    expect(number9?.classList).toContain("cm-frame-top-1");
    // The frame of the group holds that of the try, which holds that of its first step.
    const [group, attempt, step] = [...document.querySelectorAll<HTMLElement>(".cm-step-frame")];
    const box = (element: HTMLElement | undefined) => element!.getBoundingClientRect();
    expect(box(attempt).left).toBeGreaterThan(box(group).left);
    expect(box(attempt).right).toBeLessThan(box(group).right);
    expect(box(step).top).toBeGreaterThan(box(attempt).top);
    expect(box(step).bottom).toBeLessThan(box(attempt).bottom);
  });

  it("lights the frame the caret is in, and the method of its step", async () => {
    setPreferences({ editorView: "code" });
    const screen = await open(SHIP_ORDER);
    await expect.poll(() => frameLabels().length).toBe(9);
    expect(document.querySelector(".cm-step-frame-active")).toBeNull();

    await userEvent.click(lineOf(11)!);
    await expect
      .poll(() => document.querySelector(".cm-step-frame-active")?.textContent)
      .toBe("label · Appel HTTP");
    // Its method, from its decorator to its end: lines 25 to 28.
    const lit = [...document.querySelectorAll(".cm-content .cm-line")].flatMap((line, index) =>
      line.classList.contains("cm-frame-method") ? [index + 1] : [],
    );
    expect(lit).toEqual([25, 26, 27, 28]);
    await expect.element(screen.getByText(/^Ln 11,/)).toBeVisible();
  });

  it("hides the frames of folded code, the block that holds them ending on its first line", async () => {
    setPreferences({ editorView: "code" });
    await open(SHIP_ORDER);
    await expect.poll(() => frameLabels().length).toBe(9);

    // The fold marker of line 9, by the number beside it.
    const gutterAt = (selector: string, top: number) =>
      [...document.querySelectorAll<HTMLElement>(`${selector} .cm-gutterElement`)].find(
        (element) => element.getBoundingClientRect().top === top,
      );
    const number9 = [
      ...document.querySelectorAll<HTMLElement>(".cm-lineNumbers .cm-gutterElement"),
    ].find((element) => element.textContent === "9")!;
    await userEvent.click(gutterAt(".cm-foldGutter", number9.getBoundingClientRect().top)!);

    await expect.poll(frameLabels).toEqual(["shipping · Groupe", "Si", "Échouer"]);
    const [group] = [...document.querySelectorAll<HTMLElement>(".cm-step-frame")];
    expect(group!.getBoundingClientRect().height).toBeLessThan(40);
  });

  it("follows the code as it is typed", async () => {
    setPreferences({ editorView: "code" });
    const screen = await open(SHIP_ORDER);
    await expect.poll(() => frameLabels().length).toBe(9);

    // A line more before the group: its frame starts a line further down.
    await userEvent.click(lineOf(8)!);
    await userEvent.keyboard("{End}{Enter}");
    await expect.element(screen.getByText(/^Ln 9,/)).toBeVisible();
    await expect.poll(() => lineOf(10)?.classList.contains("cm-frame-top-1")).toBe(true);
    expect(lineOf(9)?.className).not.toMatch(/cm-frame-top/);
    await expect.poll(() => frameLabels().length).toBe(9);
  });
});
