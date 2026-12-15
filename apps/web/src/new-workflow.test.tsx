// « Nouveau workflow » from the explorer (V3-nouvel-element): its file in the folder last gone to,
// its class in the providers of the nearest module, its route in that module's controller, all
// saved as drafts together; then it opens, marked added in the tree.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { ElementIndex, Repository } from "#src/api/generated/api.schemas";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const SHA = "a".repeat(40);
const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};
const at = { from: 0, to: 10, line: 1, endLine: 1 };
const SOON = { timeout: 5000 };

const MODULE = "apps/api/src/orders/orders.module.ts";
const CONTROLLER = "apps/api/src/orders/orders.controller.ts";
const CHECKOUT = "apps/api/src/orders/workflows/checkout.workflow.ts";
const ORDER_PAID = "apps/api/src/orders/events/order-paid.event.ts";
const APP_MODULE = "apps/api/src/app.module.ts";
const ENGINE_MODULE = "apps/api/src/workflows/workflows.module.ts";

const files: Record<string, string> = {
  [MODULE]: `import { Module } from "@nestjs/common";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { OrdersController } from "#src/orders/orders.controller";
import { CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule.forFeature({ events: [orderPaidEvent] })],
  controllers: [OrdersController],
  providers: [CheckoutWorkflow],
})
export class OrdersModule {}
`,
  [CONTROLLER]: `import { Body, Controller, Inject, Post } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { checkoutInput, CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";
import { Workflows } from "#src/workflows/workflows.module";

@ApiTags("orders")
@Controller()
export class OrdersController {
  constructor(@Inject(Workflows) private readonly workflows: Workflows) {}

  @Post("/checkout")
  async checkout(@Body({ schema: checkoutInput }) body: z.output<typeof checkoutInput>) {
    return this.workflows.run(CheckoutWorkflow, body);
  }
}
`,
  [CHECKOUT]: `@Workflow({ slug: "checkout", trigger: { type: "http" }, route: { method: "POST", path: "/checkout" } })
export class CheckoutWorkflow {
  async run() {}
}
`,
  [ORDER_PAID]: `export const orderPaidEvent = defineEvent("order.paid", z.object({ order_id: z.uuid(), amount: z.int() }));\n`,
  // As the generator writes it: its global pipe is an object among its providers.
  [APP_MODULE]: `import { Module, StandardSchemaValidationPipe } from "@nestjs/common";
import { APP_PIPE } from "@nestjs/core";

import { OrdersModule } from "#src/orders/orders.module";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [WorkflowsModule, OrdersModule],
  providers: [{ provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() }],
})
export class AppModule {}
`,
  [ENGINE_MODULE]: `import { Global, Module } from "@nestjs/common";

@Module({})
class WorkflowEventsModule {}

@Global()
@Module({ providers: [] })
export class WorkflowsModule {}
`,
};

const folder = (path: string) => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  type: "folder" as const,
  size: null,
});
const file = (path: string) => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  type: "file" as const,
  size: files[path]?.length ?? 0,
});
const trees: Record<string, ReturnType<typeof folder | typeof file>[]> = {
  "": [folder("apps")],
  apps: [folder("apps/api")],
  "apps/api": [folder("apps/api/src")],
  "apps/api/src": [
    folder("apps/api/src/admin"),
    folder("apps/api/src/health"),
    folder("apps/api/src/orders"),
    folder("apps/api/src/workflows"),
    file(APP_MODULE),
  ],
  "apps/api/src/workflows": [file(ENGINE_MODULE)],
  "apps/api/src/orders": [
    folder("apps/api/src/orders/events"),
    folder("apps/api/src/orders/workflows"),
    file(CONTROLLER),
    file(MODULE),
  ],
  "apps/api/src/orders/events": [file(ORDER_PAID)],
  "apps/api/src/orders/workflows": [file(CHECKOUT)],
};

const index: ElementIndex = {
  branch: "main",
  head: HEAD,
  oldVersionColumns: [],
  truncated: false,
  problems: [],
  elements: [
    {
      kind: "workflow",
      path: CHECKOUT,
      at,
      slug: "checkout",
      version: 1,
      trigger: { type: "http", method: "POST", path: "/checkout" },
      emits: [],
      waits: [],
    },
    {
      kind: "workflow",
      path: "apps/api/src/orders/workflows/add-line.workflow.ts",
      at,
      slug: "add-line",
      version: 1,
      trigger: { type: "http", method: "POST", path: "/orders/:id/lines" },
      emits: [],
      waits: [],
    },
    {
      kind: "event",
      path: ORDER_PAID,
      at,
      declaredAs: "orderPaidEvent",
      name: "order.paid",
      fields: ["order_id", "amount"],
    },
    // An event of another application: a workflow of this one cannot start on it.
    {
      kind: "event",
      path: "apps/shipping/src/shipment-sent.event.ts",
      at,
      declaredAs: "shipmentSentEvent",
      name: "shipment.sent",
      fields: [],
    },
  ],
};

interface Saved {
  content: string | null;
  base: string;
  baseSha: string | null;
}
/** The drafts of the branch, as the API keeps them. */
const drafts = new Map<string, Saved>();
/** The bodies of the drafts saved together. */
const batches: { path: string; content: string; base: string; baseSha: string | null }[][] = [];
/** The batch is refused as the API refuses a file that is there already. */
let fileExists = false;

const draftBody = (path: string, draft: Saved) => ({
  branch: "main",
  path,
  encoding: "utf-8",
  ...draft,
  updatedAt: "2026-12-07T10:00:00.000Z",
});

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({
      branch: "main",
      head: HEAD,
      drafts: [...drafts].map(([path, draft]) => ({
        path,
        kind: draft.content === null ? "deleted" : draft.baseSha === null ? "added" : "modified",
        base: draft.base,
        baseSha: draft.baseSha,
        encoding: "utf-8",
        updatedAt: "2026-12-07T10:00:00.000Z",
        stale: false,
        conflicted: false,
      })),
    }),
  ),
  http.get("*/projects/:projectId/repository/drafts/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const draft = drafts.get(path);
    return draft === undefined
      ? HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 })
      : HttpResponse.json(draftBody(path, draft));
  }),
  http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
    const body = (await request.json()) as Saved & { path: string };
    drafts.set(body.path, body);
    return HttpResponse.json(draftBody(body.path, body));
  }),
  http.put("*/projects/:projectId/repository/drafts/batch", async ({ request }) => {
    const body = (await request.json()) as { drafts: (typeof batches)[number] };
    batches.push(body.drafts);
    if (fileExists) {
      return HttpResponse.json(
        { statusCode: 409, problem: "file_exists", message: "It is on main already" },
        { status: 409 },
      );
    }
    for (const draft of body.drafts) drafts.set(draft.path, draft);
    return HttpResponse.json({
      drafts: body.drafts.map((draft) => draftBody(draft.path, draft)),
    });
  }),
  http.post("*/projects/:projectId/repository/format", async ({ request }) => {
    const body = (await request.json()) as { content: string };
    return HttpResponse.json({ content: body.content });
  }),
  http.get("*/projects/:projectId/repository/index", () => HttpResponse.json(index)),
  http.get("*/projects/:projectId/repository/tree", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path") ?? "";
    return HttpResponse.json({ branch: "main", path, entries: trees[path] ?? [] });
  }),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const content = files[path];
    return content === undefined
      ? HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 })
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

beforeEach(() => {
  drafts.clear();
  batches.length = 0;
  fileExists = false;
});

const editor = "/projects/boutique/editor";

describe("a new workflow", () => {
  it("writes its file, its provider and its route as drafts, then opens it, added in the tree", async () => {
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await screen.getByRole("button", { name: "Nouveau workflow" }).click();
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    // The folder of the file open; the module, two folders up, named after its folder.
    await expect.element(dialog.getByText("apps/api/src/orders/workflows/")).toBeVisible();

    await dialog.getByRole("textbox", { name: "Nom" }).fill("Prévenir le transporteur");
    await expect
      .element(dialog.getByRole("textbox", { name: "Slug" }))
      .toHaveValue("prevenir-le-transporteur");
    await expect.element(dialog.getByText("Libre dans le projet"), SOON).toBeVisible();
    await expect
      .element(dialog.getByRole("textbox", { name: "Chemin" }))
      .toHaveValue("/prevenir-le-transporteur");
    await expect.element(dialog.getByRole("combobox", { name: "Méthode" })).toHaveValue("POST");
    await expect
      .element(dialog.getByRole("note"), SOON)
      .toHaveTextContent(
        "Crée prevenir-le-transporteur.workflow.ts et l'ajoute aux providers de orders.module.ts. Sa route va dans orders.controller.ts. En brouillon, jusqu'au commit.",
      );

    await dialog.getByRole("button", { name: "Créer" }).click();

    // Its file opens, marked added among the files of its folder.
    const created = "apps/api/src/orders/workflows/prevenir-le-transporteur.workflow.ts";
    await expect
      .element(
        screen.getByRole("heading", { level: 1, name: "prevenir-le-transporteur.workflow.ts" }),
        SOON,
      )
      .toBeVisible();
    await expect
      .element(
        screen.getByRole("treeitem", { name: "prevenir-le-transporteur.workflow.ts, ajouté" }),
      )
      .toBeVisible();
    await expect.element(dialog).not.toBeInTheDocument();

    // The three files in one request: the new one from the head, the others from their file.
    expect(batches).toHaveLength(1);
    const [batch] = batches;
    expect(batch!.map(({ path, base, baseSha }) => [path, base, baseSha])).toEqual([
      [created, HEAD, null],
      [MODULE, HEAD, SHA],
      [CONTROLLER, HEAD, SHA],
    ]);
    const [workflow, module, controller] = batch!.map((draft) => draft.content);
    expect(workflow).toContain('slug: "prevenir-le-transporteur",');
    expect(workflow).toContain('route: { method: "POST", path: "/prevenir-le-transporteur" },');
    expect(module).toContain(
      'import { PrevenirLeTransporteurWorkflow } from "#src/orders/workflows/prevenir-le-transporteur.workflow";',
    );
    expect(module).toContain("providers: [CheckoutWorkflow, PrevenirLeTransporteurWorkflow],");
    expect(controller).toContain('@Post("/prevenir-le-transporteur")');
    expect(controller).toContain(
      "return this.workflows.run(PrevenirLeTransporteurWorkflow, body);",
    );
  });

  it("has its route read its name and documentation in its decorator, where the project serves operationOf, and not elsewhere", async () => {
    const DECORATOR = "apps/api/src/workflows/workflow.decorator.ts";
    const create = async () => {
      const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
      await screen.getByRole("button", { name: "Nouveau workflow" }).click();
      const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
      await dialog.getByRole("textbox", { name: "Nom" }).fill("Prévenir le transporteur");
      await expect.element(dialog.getByText("Libre dans le projet"), SOON).toBeVisible();
      await dialog.getByRole("button", { name: "Créer" }).click();
      await expect.element(dialog, SOON).not.toBeInTheDocument();
      await screen.unmount();
      return batches.at(-1)!.find((draft) => draft.path === CONTROLLER)!.content;
    };

    files[DECORATOR] = "export function operationOf(workflow: Type<WorkflowRun>) {}\n";
    try {
      const controller = await create();
      expect(controller).toContain(
        '@ApiOperation(operationOf(PrevenirLeTransporteurWorkflow))\n  @Post("/prevenir-le-transporteur")',
      );
      expect(controller).toContain(
        'import { operationOf } from "#src/workflows/workflow.decorator";',
      );
    } finally {
      delete files[DECORATOR];
    }

    // A project made before operationOf: no import of what it does not serve.
    drafts.clear();
    expect(await create()).not.toContain("ApiOperation");
  });

  // A route of a resource (`/chantiers/:id/terminer`) was refused on Créer: its parameter had to be
  // written by hand in the workflow and its controller (test of 2026-12-13, J34).
  it("takes a parameter of its path as a field of its input, which its route reads in the path (J34)", async () => {
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await screen.getByRole("button", { name: "Nouveau workflow" }).click();
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    await dialog.getByRole("textbox", { name: "Nom" }).fill("Expédier");
    const path = dialog.getByRole("textbox", { name: "Chemin" });
    await expect
      .element(path)
      .toHaveAccessibleDescription(
        "Un paramètre s'écrit :nom, entre deux / : /chantiers/:id/terminer.",
      );
    await path.fill("/orders/:orderId/lines/:line");
    await expect
      .element(path)
      .toHaveAccessibleDescription(
        ":orderId et :line deviennent des champs texte de l'entrée du workflow, que la route lit dans le chemin.",
      );
    await path.fill("/orders/:id/ship");
    await expect
      .element(path)
      .toHaveAccessibleDescription(
        ":id devient un champ texte de l'entrée du workflow, que la route lit dans le chemin.",
      );
    await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect
      .element(screen.getByRole("heading", { level: 1, name: "expedier.workflow.ts" }), SOON)
      .toBeVisible();
    const [workflow, , controller] = batches[0]!.map((draft) => draft.content);
    expect(workflow).toContain("export const expedierInput = z.object({ id: z.string() });");
    expect(workflow).toContain('route: { method: "POST", path: "/orders/:id/ship" },');
    expect(controller).toContain(
      "@Param({ schema: z.object(expedierInput.shape).pick({ id: true }) })",
    );
    expect(controller).toContain(
      "@Body({ schema: z.object(expedierInput.shape).omit({ id: true }) })",
    );
    expect(controller).toContain(
      "return this.workflows.run(ExpedierWorkflow, { ...body, ...params });",
    );
  });

  // An action (« terminer ») answered 201 Created, Nest's own for a POST, with no way to change it
  // in the form (test of 2026-12-13, J41).
  it("chooses the code its route answers, Nest's own until another is chosen (J41)", async () => {
    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await screen.getByRole("button", { name: "Nouveau workflow" }).click();
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    await dialog.getByRole("textbox", { name: "Nom" }).fill("Terminer");
    const answer = dialog.getByRole("combobox", { name: "Réponse" });
    await expect.element(answer).toHaveValue("201");
    await expect.element(answer).toHaveAccessibleDescription("201 par défaut pour un POST.");
    const method = dialog.getByRole("combobox", { name: "Méthode" });
    await method.selectOptions("GET");
    await expect.element(answer).toHaveValue("200");
    await method.selectOptions("POST");
    await answer.selectOptions("204");
    await expect
      .element(answer)
      .toHaveAccessibleDescription("Ce que rend le workflow ne part pas.");
    await answer.selectOptions("200");
    await dialog.getByRole("textbox", { name: "Chemin" }).fill("/chantiers/:id/terminer");
    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect
      .element(screen.getByRole("heading", { level: 1, name: "terminer.workflow.ts" }), SOON)
      .toBeVisible();
    const [, , controller] = batches[0]!.map((draft) => draft.content);
    expect(controller).toContain('@Post("/chantiers/:id/terminer")\n  @HttpCode(200)\n');
  });

  // From the home of the editor, it went in apps/api/src/ with no way to change it: the workflow
  // and its route out of the module of the folder meant (test of 2026-12-13, J27).
  it("goes in a folder of its application chosen in its window, provided by its module (J27)", async () => {
    const screen = await renderApp(editor);
    await screen
      .getByRole("region", { name: "Créer" })
      .getByRole("button", { name: "Nouveau workflow" })
      .click();
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    const place = dialog.getByRole("combobox", { name: "Dossier" });
    await expect.element(place).toHaveValue("apps/api/src");
    // The source of the application and the folders right under it, named from the application:
    // not admin nor health, the code the tool provides (test of 2026-12-15, K34).
    await expect
      .poll(
        () =>
          [...(place.element() as HTMLSelectElement).options].map((option) => [
            option.value,
            option.textContent,
          ]),
        SOON,
      )
      .toEqual([
        ["apps/api/src", "src/"],
        ["apps/api/src/orders", "src/orders/"],
        ["apps/api/src/workflows", "src/workflows/"],
      ]);

    await place.selectOptions("apps/api/src/orders");
    await expect.element(dialog.getByText("Dans apps/api/src/orders/")).toBeVisible();
    // Its file once it has a name: « Crée .workflow.ts » said nothing (K15).
    await expect.element(dialog.getByRole("button", { name: "Créer" }), SOON).toBeEnabled();
    expect(dialog.getByRole("note").query()).toBeNull();
    await dialog.getByRole("textbox", { name: "Nom" }).fill("Prévenir le transporteur");
    await expect
      .element(dialog.getByRole("note"), SOON)
      .toHaveTextContent(
        "Crée prevenir-le-transporteur.workflow.ts et l'ajoute aux providers de orders.module.ts. Sa route va dans orders.controller.ts. En brouillon, jusqu'au commit.",
      );
    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect
      .element(
        screen.getByRole("heading", { level: 1, name: "prevenir-le-transporteur.workflow.ts" }),
        SOON,
      )
      .toBeVisible();
    expect(batches).toHaveLength(1);
    expect(batches[0]!.map(({ path }) => path)).toEqual([
      "apps/api/src/orders/prevenir-le-transporteur.workflow.ts",
      MODULE,
      CONTROLLER,
    ]);
    expect(batches[0]![1]!.content).toContain(
      "providers: [CheckoutWorkflow, PrevenirLeTransporteurWorkflow],",
    );
  });

  it("in the folder of the engine, is provided by the module of the application, never the engine's", async () => {
    const screen = await renderApp(editor);
    const tree = screen.getByRole("tree");
    for (const name of ["api", "src", "workflows"]) {
      await tree.getByRole("treeitem", { name, exact: true }).click();
    }
    await screen
      .getByRole("navigation", { name: "Explorateur" })
      .getByRole("button", { name: "Nouveau workflow" })
      .click();
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    await expect.element(dialog.getByText("apps/api/src/workflows/")).toBeVisible();
    await dialog.getByRole("textbox", { name: "Nom" }).fill("Créer une commande");
    await expect
      .element(dialog.getByRole("note"), SOON)
      .toHaveTextContent(
        "Crée creer-une-commande.workflow.ts et l'ajoute aux providers de app.module.ts. Crée aussi app.controller.ts, qui sert sa route, et l'ajoute aux controllers du module. En brouillon, jusqu'au commit.",
      );

    await dialog.getByRole("button", { name: "Créer" }).click();

    await expect.element(dialog, SOON).not.toBeInTheDocument();
    const [batch] = batches;
    expect(batch!.map(({ path }) => path)).toEqual([
      "apps/api/src/workflows/creer-une-commande.workflow.ts",
      APP_MODULE,
      "apps/api/src/app.controller.ts",
    ]);
    // The pipe kept, the workflow after it; the engine's module untouched.
    expect(batch![1]!.content).toContain(
      "providers: [{ provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() }, CreerUneCommandeWorkflow],",
    );
  });

  it("starts on an event of its application, in the folder chosen in the tree", async () => {
    const screen = await renderApp(editor);
    const tree = screen.getByRole("tree");
    // `apps` is open from the start.
    for (const name of ["api", "src", "orders"]) {
      await tree.getByRole("treeitem", { name, exact: true }).click();
    }
    // The button of the explorer: the home of the editor has its own.
    await screen
      .getByRole("navigation", { name: "Explorateur" })
      .getByRole("button", { name: "Nouveau workflow" })
      .click();
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    await expect.element(dialog.getByText("apps/api/src/orders/")).toBeVisible();

    await dialog.getByRole("textbox", { name: "Nom" }).fill("Envoyer le reçu");
    await dialog.getByRole("button", { name: "Événement" }).click();
    const event = dialog.getByRole("combobox", { name: "Événement" });
    // Only those of its application.
    await expect
      .poll(
        () => [...event.element().querySelectorAll("option")].map((option) => option.textContent),
        SOON,
      )
      .toEqual(["order.paid"]);
    await expect
      .element(dialog.getByText("Le workflow reçoit la charge de l'événement : order_id, amount."))
      .toBeVisible();
    // No route: no controller.
    await expect
      .element(dialog.getByRole("note"))
      .toHaveTextContent(
        "Crée envoyer-le-recu.workflow.ts et l'ajoute aux providers de orders.module.ts. En brouillon, jusqu'au commit.",
      );

    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "envoyer-le-recu.workflow.ts" }), SOON)
      .toBeVisible();
    expect(batches[0]!.map((draft) => draft.path)).toEqual([
      "apps/api/src/orders/envoyer-le-recu.workflow.ts",
      MODULE,
    ]);
    const workflow = batches[0]![0]!.content;
    expect(workflow).toContain(
      'import { orderPaidEvent } from "#src/orders/events/order-paid.event";',
    );
    expect(workflow).toContain('trigger: { type: "event", event: orderPaidEvent.name },');
  });

  // « Nouvel événement », then « Nouveau workflow », nothing committed: its application had no
  // event, while the add menu of the steps knew it (test of 2026-12-13).
  it("starts on an event still in draft", async () => {
    drafts.set("apps/api/src/orders/events/order-created.event.ts", {
      content: [
        'import { defineEvent } from "@repo/workflow";',
        'import { z } from "zod";',
        "",
        'export const orderCreatedEvent = defineEvent("order.created", z.object({ order_id: z.uuid() }));',
        "",
      ].join("\n"),
      base: HEAD,
      baseSha: null,
    });
    const screen = await renderApp(editor);
    const tree = screen.getByRole("tree");
    for (const name of ["api", "src", "orders"]) {
      await tree.getByRole("treeitem", { name, exact: true }).click();
    }
    await screen
      .getByRole("navigation", { name: "Explorateur" })
      .getByRole("button", { name: "Nouveau workflow" })
      .click();
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    await dialog.getByRole("textbox", { name: "Nom" }).fill("Préparer la commande");
    await dialog.getByRole("button", { name: "Événement" }).click();
    const event = dialog.getByRole("combobox", { name: "Événement" });
    await expect
      .poll(
        () => [...event.element().querySelectorAll("option")].map((option) => option.textContent),
        SOON,
      )
      .toContain("order.created");
    await event.selectOptions("order.created");

    await dialog.getByRole("button", { name: "Créer" }).click();
    await expect
      .element(
        screen.getByRole("heading", { level: 1, name: "preparer-la-commande.workflow.ts" }),
        SOON,
      )
      .toBeVisible();
    expect(batches[0]![0]!.content).toContain(
      'import { orderCreatedEvent } from "#src/orders/events/order-created.event";',
    );
  });

  it("creates nothing while a save of its module waits to be tried again: it would write over the new list once it lands", async () => {
    let down = true;
    worker.use(
      http.put("*/projects/:projectId/repository/drafts", () =>
        down
          ? HttpResponse.json(
              { statusCode: 503, problem: "executor_unavailable", message: "Down" },
              { status: 503 },
            )
          : undefined,
      ),
    );
    const screen = await renderApp(`${editor}?path=${MODULE}`);
    await expect
      .poll(() => document.querySelector(".cm-content")?.textContent)
      .toContain("OrdersModule");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await userEvent.keyboard("{Control>}{End}{/Control}// gardé");
    await expect.element(screen.getByText("Non enregistré", { exact: true }), SOON).toBeVisible();

    const create = async () => {
      await screen.getByRole("button", { name: "Nouveau workflow" }).click();
      const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
      await dialog.getByRole("textbox", { name: "Nom" }).fill("Payer");
      await expect.element(dialog.getByText("Libre dans le projet"), SOON).toBeVisible();
      await dialog.getByRole("button", { name: "Créer" }).click();
      return dialog;
    };
    const dialog = await create();
    await expect
      .element(dialog.getByRole("alert"), SOON)
      .toHaveTextContent(`Le brouillon de ${MODULE} n'est pas enregistré : rien n'est créé avant.`);
    expect(batches).toEqual([]);
    await dialog.getByRole("button", { name: "Annuler" }).click();

    // The tool answers again: the module's save lands, then the workflow goes in its list.
    down = false;
    await screen.getByRole("button", { name: "Réessayer" }).click();
    await expect.element(screen.getByText("Brouillon enregistré"), SOON).toBeVisible();
    await create();
    await expect.poll(() => batches.length, SOON).toBe(1);
    const module = batches[0]!.find((draft) => draft.path === MODULE)!.content;
    expect(module).toContain("// gardé");
    expect(module).toContain("providers: [CheckoutWorkflow, PayerWorkflow],");
  });

  it("says what stops it, and creates nothing", async () => {
    // At the root: no application.
    const root = await renderApp(editor);
    await root
      .getByRole("navigation", { name: "Explorateur" })
      .getByRole("button", { name: "Nouveau workflow" })
      .click();
    const outside = root.getByRole("dialog", { name: "Nouveau workflow" });
    await expect
      .element(outside.getByRole("alert"))
      .toHaveTextContent(
        "Choisissez dans l'explorateur un dossier d'une application : apps/<application>/src, ou un dossier en dessous.",
      );
    await expect.element(outside.getByRole("button", { name: "Créer" })).toBeDisabled();
    await outside.getByRole("button", { name: "Annuler" }).click();
    await root.unmount();

    const screen = await renderApp(`${editor}?path=${CHECKOUT}`);
    await screen.getByRole("button", { name: "Nouveau workflow" }).click();
    const dialog = screen.getByRole("dialog", { name: "Nouveau workflow" });
    const name = dialog.getByRole("textbox", { name: "Nom" });
    const create = dialog.getByRole("button", { name: "Créer" });

    // A slug taken, said as it is typed, and again on Créer.
    await name.fill("Checkout");
    await expect
      .element(dialog.getByText("Déjà le slug de checkout.workflow.ts"), SOON)
      .toBeVisible();
    await create.click();
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        "Le slug checkout est déjà celui de apps/api/src/orders/workflows/checkout.workflow.ts.",
      );

    // A route taken in its application.
    await name.fill("Payer");
    await dialog.getByRole("textbox", { name: "Chemin" }).fill("/checkout");
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("POST /checkout est déjà la route de checkout.");
    // The same for the server, which does not read the names of the parameters (K12).
    await dialog.getByRole("textbox", { name: "Chemin" }).fill("/orders/:orderId/lines");
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        "POST /orders/:orderId/lines est déjà la route de add-line, /orders/:id/lines : pour le serveur, c'est le même chemin, quel que soit le nom de ses paramètres.",
      );
    expect(batches).toEqual([]);

    // A file the branch got meanwhile: the API refuses them all, the window stays.
    await dialog.getByRole("textbox", { name: "Chemin" }).fill("/payer");
    fileExists = true;
    await create.click();
    await expect
      .element(dialog.getByRole("alert"), SOON)
      .toHaveTextContent(
        "Rien n'est créé : Ce fichier existe déjà sur la branche, ou en brouillon.",
      );
    expect(batches).toHaveLength(1);
    expect(drafts.size).toBe(0);
    await expect.element(dialog).toBeVisible();
  });
});
