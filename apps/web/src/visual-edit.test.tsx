// The drawer of a part writes its settings in the code (ADR 0019, revised 2026-11-25): the writer
// changes the text where the part is, the API formats the file as its project does, and the
// editor takes it as typing: the views read it again, the draft is saved, Ctrl Z takes it back.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository } from "#src/api/generated/api.schemas";
import { setPreferences } from "#src/lib/preferences";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};

const SHIP_ORDER = "apps/api/src/orders/workflows/ship-order.workflow.ts";
const TEXT = `import { emit, group, rollback, sleep, Step } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";

@Workflow({ slug: "ship-order", trigger: { type: "manual" } })
export class ShipOrderWorkflow {
  async run(input: { order_id: string }) {
    await group("shipping", async () => {
      try {
        await this.label();
        await sleep("1h", { key: "cool_down" });
      } catch {
        await rollback();
        await emit("shipping.failed", { order_id: input.order_id });
      }
    });
    if (input.order_id === "") {
      throw new WorkflowError(400, "No order");
    }
  }

  @Step({ attempts: 3 })
  async label() {
    return httpRequest({ method: "POST", url: "https://carrier.example/labels" });
  }
}
`;

/** What the fake API saw: the files it formatted, the drafts it saved. */
const formats: string[] = [];
const saves: string[] = [];
let formatter: "up" | "down" = "up";

beforeEach(() => {
  formats.length = 0;
  saves.length = 0;
  formatter = "up";
});

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({ branch: "main", head: HEAD, drafts: [] }),
  ),
  http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
    const body = (await request.json()) as { path: string; content: string };
    saves.push(body.content);
    return HttpResponse.json({
      branch: "main",
      path: body.path,
      content: body.content,
      base: HEAD,
      baseSha: "a".repeat(40),
      updatedAt: "2026-11-25T10:00:00.000Z",
    });
  }),
  http.post("*/projects/:projectId/repository/format", async ({ request }) => {
    const body = (await request.json()) as { content: string };
    if (formatter === "down") {
      return HttpResponse.json(
        { statusCode: 503, problem: "executor_unavailable", message: "Down" },
        { status: 503 },
      );
    }
    formats.push(body.content);
    // The formatter of the tests: it leaves the writer's text as it is.
    return HttpResponse.json({ content: body.content });
  }),
  http.get("*/projects/:projectId/repository/index", () =>
    HttpResponse.json({
      branch: "main",
      head: HEAD,
      truncated: false,
      problems: [],
      elements: [
        {
          kind: "event",
          path: "apps/api/src/orders/events/order-shipped.event.ts",
          at: { from: 0, to: 10, line: 1, endLine: 1 },
          declaredAs: "orderShippedEvent",
          name: "order.shipped",
          fields: ["order_id"],
        },
        {
          kind: "event",
          path: "packages/billing/src/events/invoice-sent.event.ts",
          at: { from: 0, to: 10, line: 1, endLine: 1 },
          declaredAs: "invoiceSentEvent",
          name: "invoice.sent",
          fields: [],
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
    return HttpResponse.json({
      branch: "main",
      path,
      sha: "a".repeat(40),
      commit: HEAD,
      size: TEXT.length,
      encoding: "utf-8",
      content: TEXT,
    });
  }),
);

/** The editor at the workflow, in the pile. */
const open = () => {
  setPreferences({ editorView: "pile" });
  return renderApp(`/projects/boutique/editor?path=${SHIP_ORDER}`, { keepPreferences: true });
};

/** As long as an edit may take under load: the writer, the formatter, the reading again. */
const SOON = { timeout: 5000 };

/** The text of the editor of code, behind the views. */
const code = () =>
  [...document.querySelectorAll(".cm-content .cm-line")].map((line) => line.textContent).join("\n");

describe("the drawer writes the settings of a part in the code", () => {
  it("writes the attempts of a step in its decorator, reads it again, and saves the draft", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    const attempts = drawer.getByRole("textbox", { name: "Essais" });
    await expect.element(attempts).toHaveValue("3");

    await attempts.fill("5");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain("@Step({ attempts: 5 })");
    // The pile reads the code again, and the drawer stays on its part.
    await expect
      .element(screen.getByRole("button", { name: /^label Appel HTTP POST .* · 5 essais$/ }))
      .toBeVisible();
    await expect.element(drawer.getByRole("textbox", { name: "Essais" })).toHaveValue("5");
    expect(code()).toContain("@Step({ attempts: 5 })");
    // As typing does: saved as a draft a moment later.
    await expect.poll(() => saves.at(-1), SOON).toContain("@Step({ attempts: 5 })");
  });

  it("says why an edit cannot be made, and leaves the code as it was", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });

    await drawer.getByRole("textbox", { name: "Essais" }).fill("0");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(drawer.getByRole("alert"))
      .toHaveTextContent("Le nombre d'essais est un entier, au moins 1.");
    expect(formats).toEqual([]);
    expect(code()).toContain("@Step({ attempts: 3 })");
  });

  it("goes on with a value when the step fails, which a field then sets", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });

    await drawer.getByRole("button", { name: "Continuer avec une valeur" }).click();
    await expect
      .poll(code)
      .toContain('@Step({ attempts: 3, onFailure: { action: "skip", value: null } })');
    const value = drawer.getByRole("textbox", { name: "Valeur avec laquelle le run continue" });
    await expect.element(value).toHaveValue("null");
    await value.fill("[]");
    await userEvent.keyboard("{Enter}");
    await expect.poll(code, SOON).toContain('onFailure: { action: "skip", value: [] }');
    await expect
      .element(screen.getByRole("button", { name: /si l'étape échoue, continuer avec \[\]$/ }))
      .toBeVisible();
  });

  it("changes a sleep, a failure and a rollback, the drawer kept on a part with no key", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^cool_down Dormir/ }).click();
    await screen.getByRole("textbox", { name: "Durée" }).fill("2h");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("button", { name: /^cool_down Dormir 2h$/ }))
      .toBeVisible();

    await screen.getByRole("button", { name: /^Alors Échouer 400/ }).click();
    const failure = screen.getByRole("complementary", { name: "400 · Échouer" });
    await failure.getByRole("textbox", { name: "Message" }).fill("Gone");
    await userEvent.keyboard("{Enter}");
    await expect.poll(code, SOON).toContain('throw new WorkflowError(400, "Gone");');
    await expect.element(failure.getByRole("textbox", { name: "Message" })).toHaveValue("Gone");

    await screen.getByRole("button", { name: /^Défaire ce bloc/ }).click();
    await screen.getByRole("button", { name: "Tout le run" }).click();
    await expect.poll(code, SOON).toContain('await rollback({ scope: "run" });');
    await expect
      .element(screen.getByRole("complementary", { name: "Défaire tout le run · Défaire" }))
      .toBeVisible();
  });

  it("writes the change as written when the formatter cannot be had", async () => {
    formatter = "down";
    const screen = await open();
    await screen.getByRole("button", { name: /^cool_down Dormir/ }).click();
    await screen.getByRole("textbox", { name: "Durée" }).fill("30m");
    await userEvent.keyboard("{Enter}");
    await expect.poll(code, SOON).toContain('await sleep("30m", { key: "cool_down" });');
  });

  it("is taken back by Ctrl Z in the code, as one step", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^cool_down Dormir/ }).click();
    await screen.getByRole("textbox", { name: "Durée" }).fill("2h");
    await userEvent.keyboard("{Enter}");
    await expect.poll(code, SOON).toContain('sleep("2h"');

    await screen.getByRole("button", { name: "Code", exact: true }).click();
    await userEvent.click(document.querySelector(".cm-content")!);
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.poll(code, SOON).toContain('sleep("1h"');
  });
});

describe("adding, removing and renaming parts", () => {
  it("removes a part from its drawer, with what nothing reads any more", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    await screen.getByRole("button", { name: "Supprimer" }).click();

    await expect.poll(code, SOON).not.toContain("this.label()");
    expect(code()).not.toContain("async label()");
    expect(code()).not.toContain("@repo/workflow/runtime");
    await expect
      .element(screen.getByRole("complementary", { name: "label · Appel HTTP" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: /^label Appel HTTP/ }))
      .not.toBeInTheDocument();
  });

  it("adds a part after another, and first in a part of a block", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter une partie" });
    await expect.element(dialog.getByText("Après label.")).toBeVisible();
    await dialog.getByRole("combobox", { name: "Sorte" }).selectOptions("Dormir");
    await dialog.getByRole("textbox", { name: "Clé" }).fill("pause");
    await dialog.getByRole("textbox", { name: "Durée" }).fill("5m");
    await dialog.getByRole("button", { name: "Ajouter" }).click();

    await expect.element(dialog).not.toBeInTheDocument();
    await expect
      .poll(code)
      .toContain('await this.label();\n        await sleep("5m", { key: "pause" });');
    await expect.element(screen.getByRole("button", { name: /^pause Dormir 5m$/ })).toBeVisible();

    await screen.getByRole("button", { name: /^Essayer/ }).click();
    await screen.getByRole("button", { name: "Dans Toujours" }).click();
    await screen.getByRole("textbox", { name: "Nom de la méthode" }).fill("report");
    await screen.getByRole("button", { name: "Ajouter" }).click();
    await expect.poll(code, SOON).toContain("} finally {\n        await this.report();\n      }");
    expect(code()).toContain("@Step()\n  async report() {}");
  });

  it("adds at the end an emission of an event of its application, imported", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: "Ajouter une partie" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter une partie" });
    await dialog.getByRole("combobox", { name: "Sorte" }).selectOptions("Émettre un événement");
    // Only the events of its application: one of a shared package is not offered yet.
    await expect
      .element(dialog.getByRole("combobox", { name: "Événement" }))
      .toHaveTextContent("order.shipped");
    expect(dialog.getByRole("option", { name: "invoice.sent" }).query()).toBeNull();
    await dialog.getByRole("button", { name: "Ajouter" }).click();

    await expect.poll(code, SOON).toContain("await emit(orderShippedEvent, {});\n  }");
    expect(code()).toContain(
      'import { orderShippedEvent } from "#src/orders/events/order-shipped.event";',
    );
  });

  it("says in the dialog why a part cannot be added", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter une partie" });
    await dialog.getByRole("textbox", { name: "Nom de la méthode" }).fill("label");
    await dialog.getByRole("button", { name: "Ajouter" }).click();
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("La classe a déjà une méthode label.");
  });

  it("renames a step, its method and its calls, the drawer kept on it", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    await screen.getByRole("textbox", { name: "Identifiant" }).fill("print");
    await userEvent.keyboard("{Enter}");

    await expect.poll(code, SOON).toContain("await this.print();");
    expect(code()).toContain("async print() {");
    await expect.element(screen.getByRole("button", { name: /^print Appel HTTP/ })).toBeVisible();
    await expect
      .element(screen.getByRole("complementary", { name: "print · Appel HTTP" }))
      .toBeVisible();
  });
});

describe("a protected branch", () => {
  it("shows the settings read only, with neither adding nor removing", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            environments: project.environments.map((environment) =>
              environment.name === "Production"
                ? { ...environment, branch: "main", protected: true }
                : environment,
            ),
          },
        ],
      }),
    );
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    await expect.element(drawer.getByText(/^Lecture seule : branche protégée/)).toBeVisible();
    await expect.element(drawer.getByRole("textbox", { name: "Essais" })).toBeDisabled();
    expect(drawer.getByRole("button", { name: "Supprimer" }).query()).toBeNull();
    expect(drawer.getByRole("button", { name: "Ajouter après" }).query()).toBeNull();
    expect(screen.getByRole("button", { name: "Ajouter une partie" }).query()).toBeNull();
  });
});
