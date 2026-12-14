// oxlint-disable unicorn/no-thenable -- `then` is a key of the format, holding an array

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import type { Event, Issue, Workflow } from "@repo/definition";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  blockDocument,
  blockFolders,
  blockFoldersOf,
  blockIds,
  compareEvents,
  compareWorkflows,
  DefinitionError,
  formatFiles,
  formatOptionsOf,
  generate,
  generateInto,
  generateMonorepo,
  type GeneratedFile,
  projectName,
  readDefinition,
  mergeGeneration,
} from "./index";
import { BASE_OPERATIONS } from "./layout";
import { baseFiles, testsAfter } from "./monorepo";
import { compareText } from "./names";

// What the generated code does is tested by running it in a project apart: check-project.ts.
// Here, what surrounds it: the files, the versions and the documents.

// The documents are edited as loose JSON, to break them.
type Json = any;

const BOUTIQUE = join(import.meta.dirname, "../../definition/src/fixtures/boutique");

function boutique(): Json {
  return readDefinition(BOUTIQUE).documents;
}

function contentOf(files: GeneratedFile[], path: string) {
  const file = files.find((candidate) => candidate.path === path);
  if (!file) {
    throw new Error(`No file ${path}`);
  }
  return file.content;
}

const SRC = "apps/api/src";
const ORDERS = `${SRC}/orders`;
const step = (id: string) => ({ id, op: "sleep", duration: "1s" }) as Json;
const byId = (documents: Json[], id: string): Json =>
  documents.find((document) => document.id === id);
const durable = (steps: Json[], extra: object = {}): Workflow => ({
  id: "w",
  version: 1,
  trigger: { type: "event", event: "e" },
  steps,
  ...extra,
});
const httpWorkflow = (id: string, module?: string): Json => ({
  id,
  version: 1,
  ...(module === undefined ? {} : { module }),
  trigger: { type: "http", method: "POST", path: `/${id}` },
  steps: [],
});

/** The issues a generation is refused with; none when it passes. */
function issuesOf(run: () => unknown): Issue[] {
  try {
    run();
  } catch (error) {
    if (error instanceof DefinitionError) {
      return error.issues;
    }
    throw error;
  }
  return [];
}

/**
 * The methods of a controller that a decorator of a route marks: each is an operation of the API.
 * Its members are indented once, the lines of a decorator's arguments more.
 */
function routeMethods(source: string) {
  const methods: string[] = [];
  let routed = false;
  for (const line of source.split("\n")) {
    if (/^ {2}@(Get|Post|Put|Patch|Delete|All|Head|Options)\(/.test(line)) {
      routed = true;
    }
    const method = /^ {2}(?:async )?([A-Za-z_$][\w$]*)\(/.exec(line);
    if (routed && method) {
      methods.push(method[1]!);
      routed = false;
    }
  }
  return methods;
}

/** The workflow of the operations that refuses a line over ten: a loop that uses no context. */
function checkLines(): Json {
  const path = join(import.meta.dirname, "../fixtures/operations/workflows/check-lines.json");
  return JSON.parse(readFileSync(path, "utf8"));
}

const temporary: string[] = [];

/** A folder for one test, removed after it. */
function temporaryFolder(prefix: string) {
  const folder = mkdtempSync(join(tmpdir(), prefix));
  temporary.push(folder);
  return folder;
}

afterEach(() => {
  for (const folder of temporary.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

describe("generate", () => {
  it("writes the files of the project, in the same order every time", () => {
    const first = generate(boutique()).files.map((file) => file.path);
    const documents = boutique();
    documents.workflows.reverse();
    documents.tables.reverse();

    expect(generate(documents).files.map((file) => file.path)).toEqual(first);
  });

  it("orders by code unit, whatever the language of the machine", () => {
    const documents = boutique();
    documents.tables.push(
      { id: "a_b", version: 1, columns: {} },
      { id: "a1", version: 1, columns: {} },
    );

    const tables = generate(documents)
      .files.map((file) => file.path)
      .filter((path) => path.startsWith("packages/db/src/tables/"));

    expect(tables).toEqual(
      ["a1", "a_b", "orders", "products"].map((id) => `packages/db/src/tables/${id}.table.ts`),
    );
    expect(["b", "a_b", "a1", "B", "a-b"].toSorted(compareText)).toEqual([
      "B",
      "a-b",
      "a1",
      "a_b",
      "b",
    ]);
  });

  it("files the code by module, as a project written by hand", () => {
    const paths = generate(boutique()).files.map((file) => file.path);

    expect(paths).toEqual(
      expect.arrayContaining([
        "packages/db/src/schema.ts",
        "packages/db/src/tables/orders.table.ts",
        "packages/db/src/tables/products.table.ts",
        `${SRC}/app.module.ts`,
        `${ORDERS}/orders.module.ts`,
        `${ORDERS}/orders.controller.ts`,
        `${ORDERS}/events/order-created.event.ts`,
        `${ORDERS}/events/order-delivered.event.ts`,
        `${ORDERS}/workflows/create-order.workflow.ts`,
        `${ORDERS}/workflows/fulfill-order.workflow.ts`,
        `${ORDERS}/shipping/shipping.module.ts`,
        `${ORDERS}/shipping/events/shipping-failed.event.ts`,
        `${ORDERS}/shipping/workflows/ship-order.workflow.ts`,
      ]),
    );
    expect(contentOf(generate(boutique()).files, "packages/db/src/schema.ts")).toContain(
      `export * from "./tables/orders.table";`,
    );
    // Nothing that only the platform would read: no copy of the definition, no state.
    expect(paths.filter((path) => path.endsWith(".json"))).toEqual([]);
    expect(paths.some((path) => path.includes("generated"))).toBe(false);
  });

  it("gives a module a controller only when it has routes", () => {
    const paths = generate(boutique()).files.map((file) => file.path);

    // orders/shipping has a durable workflow and an event, and no route.
    expect(paths).not.toContain(`${ORDERS}/shipping/shipping.controller.ts`);
  });

  it("makes a workflow a class its module provides, and declares the module's events", () => {
    const { files } = generate(boutique());
    const orders = contentOf(files, `${ORDERS}/orders.module.ts`);

    expect(orders).toContain("providers: [CreateOrderWorkflow, FulfillOrderWorkflow]");
    expect(orders).toContain(
      "WorkflowsModule.forFeature({ events: [orderCreatedEvent, orderDeliveredEvent] })",
    );
    expect(orders).toContain("imports: [WorkflowsModule.forFeature");
    expect(orders).toContain("OrdersShippingModule");
    const fulfil = contentOf(files, `${ORDERS}/workflows/fulfill-order.workflow.ts`);
    expect(fulfil).toContain("@Workflow({");
    expect(fulfil).toContain("export class FulfillOrderWorkflow implements WorkflowRun<");
    expect(fulfil).toContain('trigger: { type: "event", event: orderCreatedEvent.name }');
  });

  it("says in the decorator the route of a request, and what the steps emit and wait for", () => {
    const { files } = generate(boutique());
    const create = contentOf(files, `${ORDERS}/workflows/create-order.workflow.ts`);
    const ship = contentOf(files, `${ORDERS}/shipping/workflows/ship-order.workflow.ts`);
    const fulfil = contentOf(files, `${ORDERS}/workflows/fulfill-order.workflow.ts`);

    expect(create).toContain('route: { method: "POST", path: "/orders" },');
    // In a transaction: as deep as it is.
    expect(create).toContain('emits: ["order.created"],');
    expect(create).not.toContain("waits:");
    expect(ship).toContain('emits: ["shipping.failed"],');
    expect(ship).toContain('waits: ["order.delivered"],');
    expect(ship).not.toContain("route:");
    expect(fulfil).not.toMatch(/emits:|waits:|route:/);
  });

  it("lists each event once, in order, wherever the steps are: branches, loops, catch, undo", () => {
    const documents = boutique();
    const emit = (id: string, event: string) => ({ id, op: "emit", event, payload: {} });
    const wait = (id: string, event: string) => ({ id, op: "wait_for", event, timeout: "1h" });
    documents.events.push(
      { id: "a.one", version: 1, payload: {} },
      { id: "b.two", version: 1, payload: {} },
      { id: "c.three", version: 1, payload: {} },
    );
    documents.workflows.push(
      durable(
        [
          {
            id: "branch",
            op: "if",
            cond: { expr: "1 > 0" },
            then: [emit("then_b", "b.two")],
            else: [emit("else_b", "b.two")],
          },
          {
            id: "attempt",
            op: "try",
            steps: [
              {
                id: "each",
                op: "loop",
                items: [1, 2],
                as: "item",
                steps: [emit("inside", "a.one")],
              },
            ],
            catch: [wait("caught", "c.three")],
          },
        ],
        { id: "deep", trigger: { type: "event", event: "order.created" } },
      ),
    );

    const deep = contentOf(generate(documents).files, `${SRC}/workflows/deep.workflow.ts`);

    expect(deep).toContain('emits: ["a.one","b.two"],');
    expect(deep).toContain('waits: ["c.three"],');
  });

  it("gives a module with no route, no workflow and no event no Nest module", () => {
    const documents = boutique();
    documents.tables.push({ id: "notes", version: 1, module: "archive", columns: {} });

    const paths = generate(documents).files.map((file) => file.path);

    expect(paths.some((path) => path.includes("/archive/"))).toBe(false);
  });

  it("nests a module in its parent, which the app imports", () => {
    const documents = boutique();
    documents.workflows.push(httpWorkflow("list-items", "shop/items"));

    const { files } = generate(documents);

    const shop = contentOf(files, `${SRC}/shop/shop.module.ts`);
    expect(shop).toContain(`import { ShopItemsModule } from "#src/shop/items/items.module";`);
    expect(shop).toContain("imports: [ShopItemsModule]");
    // shop has no route of its own: no controller, and no empty list.
    expect(shop).not.toContain("controllers");
    expect(contentOf(files, `${SRC}/shop/items/items.module.ts`)).toContain(
      "controllers: [ShopItemsController]",
    );
    const app = contentOf(files, `${SRC}/app.module.ts`);
    expect(app).toContain("ShopModule");
    expect(app).not.toContain("ShopItemsModule");
  });

  it("puts what has no module at the root of the app", () => {
    const documents = boutique();
    documents.workflows.push(httpWorkflow("ping"));

    const { files } = generate(documents);

    expect(contentOf(files, `${SRC}/app.controller.ts`)).toContain("export class AppController");
    expect(contentOf(files, `${SRC}/app.module.ts`)).toContain("controllers: [AppController]");
    expect(files.map((file) => file.path)).toContain(`${SRC}/workflows/ping.workflow.ts`);
  });

  it("runs the workflows of a request through the workflows of the app", () => {
    const controller = contentOf(generate(boutique()).files, `${ORDERS}/orders.controller.ts`);

    expect(controller).toContain(
      "constructor(@Inject(Workflows) private readonly workflows: Workflows)",
    );
    expect(controller).toContain("this.workflows.run(CreateOrderWorkflow, body)");
  });

  it("imports the events and the blocks of other modules", () => {
    const { files } = generate(boutique());
    const ship = contentOf(files, `${ORDERS}/shipping/workflows/ship-order.workflow.ts`);

    expect(ship).toContain(`from "#src/orders/events/order-created.event"`);
    expect(ship).toContain(`import sendInvoiceBlock from "#src/billing/blocks/send-invoice"`);
    // The helpers of generated code come with the engine: a package may use them too.
    expect(ship).toContain(`from "@repo/workflow/runtime"`);
  });

  it("writes a field named ref as a field, not as a reference", () => {
    const documents = boutique();
    byId(documents.events, "order.created").payload.ref = { type: "string", optional: true };
    byId(documents.workflows, "create-order").steps[2].steps[1].payload.ref = "abc";

    expect(
      contentOf(generate(documents).files, `${ORDERS}/workflows/create-order.workflow.ts`),
    ).toContain('ref: "abc"');
  });

  it("imports the table a column references from its .table file", () => {
    const orders = contentOf(generate(boutique()).files, "packages/db/src/tables/orders.table.ts");

    expect(orders).toContain('import { productsTable } from "./products.table";');
  });

  it("writes the label of a table as a comment, whatever it holds", async () => {
    const documents = boutique();
    byId(documents.tables, "orders").label = "Commandes */ export const leaked = 1; /* TTC\nou HT";
    const path = "packages/db/src/tables/orders.table.ts";

    const [file] = await formatFiles([
      { path, content: contentOf(generate(documents).files, path) },
    ]);

    expect(file?.content).toContain("/** Commandes *\\/ export const leaked = 1; /* TTC ou HT */");
    expect(file?.content).not.toMatch(/^export const leaked/m);
  });

  it("writes a column named expr as a column, not as code", () => {
    const documents = boutique();
    byId(documents.tables, "orders").columns.expr = { type: "string", optional: true };
    byId(documents.workflows, "create-order").steps[2].steps[0].values.expr = "abc";

    const source = contentOf(
      generate(documents).files,
      `${ORDERS}/workflows/create-order.workflow.ts`,
    );

    expect(source).toContain(`expr: "abc"`);
  });

  it.each(["ref", "expr"])("reads what a setting next to a column named %s mentions", (name) => {
    const documents = boutique();
    byId(documents.tables, "orders").columns[name] = { type: "string", optional: true };
    const fulfil = byId(documents.workflows, "fulfill-order");
    // `reserve` is read only by the expression next to it.
    fulfil.steps[0].steps[1].set[name] = "abc";

    const source = contentOf(
      generate(documents).files,
      `${ORDERS}/workflows/fulfill-order.workflow.ts`,
    );

    expect(source).toContain("const reserve = { count: reserveRows.length };");
  });

  it("reads what a value with an op key mentions, as a value", () => {
    const documents = boutique();
    documents.workflows.push({
      ...httpWorkflow("probe"),
      input: { q: { type: "string" } },
      steps: [
        // It does not read the input itself: the body does.
        { id: "product", op: "db.get", table: "products", where: { name: "x" } },
        {
          id: "call",
          op: "http.request",
          method: "POST",
          url: "https://example.com",
          body: { op: "search", where: { ref: "product.id" }, input: { ref: "input.q" } },
        },
      ],
    });

    const source = contentOf(generate(documents).files, `${SRC}/workflows/probe.workflow.ts`);

    expect(source).toContain("const product =");
    expect(source).toContain("type Input = z.output<typeof probeInput>;");
    expect(source).toContain("async run(input: Input)");
  });

  it("gives a route its label and its documentation, and the decorator of its workflow the documentation", () => {
    const documents = boutique();
    const create = byId(documents.workflows, "create-order");
    create.label = "Créer une commande";
    create.description = "# Créer\n\nRéserve le **stock**, puis émet `order.created`.";

    const { files } = generate(documents);
    const controller = contentOf(files, `${ORDERS}/orders.controller.ts`);
    const workflow = contentOf(files, `${ORDERS}/workflows/create-order.workflow.ts`);

    expect(controller).toContain(
      '@ApiOperation({ summary: "Créer une commande", description: "# Créer\\n\\nRéserve le **stock**, puis émet `order.created`." })',
    );
    expect(workflow).toContain(
      'description: "# Créer\\n\\nRéserve le **stock**, puis émet `order.created`.",',
    );
  });

  it("files a workflow and the routes of a module under the path of that module", () => {
    const { files } = generate(boutique());
    const controller = contentOf(files, `${ORDERS}/orders.controller.ts`);
    const ship = contentOf(files, `${ORDERS}/shipping/workflows/ship-order.workflow.ts`);

    expect(controller).toContain('@ApiTags("orders")\n@Controller()');
    // Its module is where its file is, and the NestJS module that declares it: the decorator names none.
    expect(ship).not.toContain("module:");
  });

  it("gives a route with neither label nor documentation no operation", () => {
    const documents = boutique();
    const create = byId(documents.workflows, "create-order");
    delete create.label;
    delete create.description;

    const controller = contentOf(generate(documents).files, `${ORDERS}/orders.controller.ts`);

    expect(controller).not.toContain("@ApiOperation");
  });

  it("documents the parameters of the path and of the query, which OpenAPI asks for", () => {
    const documents = boutique();
    documents.workflows.push({
      id: "find-orders",
      version: 1,
      trigger: { type: "http", method: "GET", path: "/products/:product_id/orders" },
      input: {
        product_id: { type: "uuid" },
        limit: { type: "int", optional: true },
        status: { type: "enum", values: ["pending", "confirmed"] },
      },
      steps: [],
    });

    const source = contentOf(generate(documents).files, `${SRC}/app.controller.ts`);

    expect(source).toContain(
      `@ApiParam({ name: "product_id", required: true, schema: {"type":"string","format":"uuid"} })`,
    );
    expect(source).toContain(
      `@ApiQuery({ name: "limit", required: false, schema: {"type":"integer"} })`,
    );
    expect(source).toContain(
      `@ApiQuery({ name: "status", required: true, schema: {"type":"string","enum":["pending","confirmed"]} })`,
    );
  });

  it("stays valid without tables, events or workflows", () => {
    const { files } = generate({
      project: boutique().project,
      apps: boutique().apps,
      tables: [],
      events: [],
      workflows: [],
      blocks: [],
    });

    expect(contentOf(files, "packages/db/src/schema.ts")).toContain(
      `export * from "@repo/workflow/tables";`,
    );
    const app = contentOf(files, `${SRC}/app.module.ts`);
    expect(app).not.toContain("controllers");
    expect(app).not.toContain("forFeature");
  });

  it("imports nothing a workflow does not use", () => {
    const documents = boutique();
    documents.workflows.push(httpWorkflow("ping"));

    const ping = contentOf(generate(documents).files, `${SRC}/workflows/ping.workflow.ts`);

    expect(ping).toContain("async run() {");
    expect(ping).not.toContain("WorkflowContext");
  });

  it("puts the workflows and the events of the root in the module of the app", () => {
    const documents = boutique();
    documents.workflows.push(httpWorkflow("ping"));
    documents.events.push({ id: "pinged", version: 1, payload: {} });

    const app = contentOf(generate(documents).files, `${SRC}/app.module.ts`);

    expect(app).toContain("WorkflowsModule.forFeature({ events: [pingedEvent] })");
    expect(app).toContain("PingWorkflow,");
  });

  it("refuses a definition that is not valid, with its issues", () => {
    const documents = boutique();
    documents.workflows[0].steps = "nope";

    expect(issuesOf(() => generate(documents))[0]).toMatchObject({
      document: "workflows/create-order",
      path: "steps",
      code: "invalid_document",
    });
  });

  it("refuses two steps of a workflow whose ids would be one name in the code", () => {
    const documents = boutique();
    byId(documents.workflows, "create-order").steps.push(
      { id: "items_1", op: "loop", items: [1], as: "x", steps: [] },
      { id: "items1", op: "loop", items: [1], as: "y", steps: [] },
    );

    // Both loops would declare `const items1Items`.
    expect(issuesOf(() => generate(documents))).toEqual([
      {
        document: "workflows/create-order",
        path: "steps",
        code: "same_variable",
        message: "items1 and items_1 would have the same name in the code",
      },
    ]);
  });

  it("leaves the address and the headers of a call out of the journal: it shows what a step takes", () => {
    const ship = contentOf(
      generate(boutique()).files,
      `${ORDERS}/shipping/workflows/ship-order.workflow.ts`,
    );

    // The address is made inside the step; the journal shows its arguments, secrets masked.
    expect(ship).toContain(
      'async label(input: Input, invoice: StepOutput<ShipOrderWorkflow, "invoice">)',
    );
    expect(ship).not.toContain("shownUrl");
  });

  it("refuses two ids that would be one variable", () => {
    const documents = boutique();
    documents.tables.push(
      { id: "or_ders", version: 1, columns: {} },
      { id: "or__ders", version: 1, columns: {} },
    );

    expect(issuesOf(() => generate(documents))[0]).toMatchObject({
      document: "data/or_ders",
      code: "same_variable",
    });
  });

  it.each([
    ["two modules", "shop-items", "shop/items"],
    ["a module and the parent of another", "shop-items/list", "shop/items"],
  ])("refuses %s that would be one class", (_name, first, second) => {
    const documents = boutique();
    documents.workflows.push(httpWorkflow("a", first), httpWorkflow("b", second));

    expect(issuesOf(() => generate(documents)).map((issue) => issue.code)).toContain(
      "same_variable",
    );
  });

  it.each([
    ["health", "the folder of the health checks"],
    ["admin", "the folder of the admin API"],
    ["workflows", "the folder of the engine"],
    ["app", "the module of the app"],
    ["env", "a module of the base"],
    ["database", "a module of the base"],
    ["logger", "the module of the logs"],
    ["valkey", "a module of the base"],
    ["shop/workflows", "the folder of the workflows of a module"],
    ["shop/blocks", "the folder of the blocks of a module"],
    ["shop/events", "the folder of the events of a module"],
  ])("refuses the module %s: it is %s", (module) => {
    const documents = boutique();
    documents.workflows.push(httpWorkflow("x", module));

    expect(issuesOf(() => generate(documents))[0]).toMatchObject({
      code: "reserved_module",
      path: "module",
    });
  });

  it.each([
    ["/health", "the health checks"],
    ["/Docs/", "the documentation of the API"],
    ["/docs-json", "the documentation of the API, in JSON"],
    ["/docs-yaml", "the documentation of the API, in YAML"],
  ])("refuses a workflow on GET %s: the base answers it with %s", (path) => {
    const documents = boutique();
    documents.workflows.push({
      ...httpWorkflow("x"),
      trigger: { type: "http", method: "GET", path },
    });

    expect(issuesOf(() => generate(documents))).toContainEqual(
      expect.objectContaining({
        document: "workflows/x",
        path: "trigger.path",
        code: "same_route",
      }),
    );
  });

  it("lets a workflow answer another method on a route of the base", () => {
    const documents = boutique();
    documents.workflows.push({
      ...httpWorkflow("x"),
      trigger: { type: "http", method: "POST", path: "/health" },
    });

    expect(issuesOf(() => generate(documents))).toEqual([]);
  });

  it("refuses an HTTP workflow whose method would be the operation of the health checks", () => {
    const documents = boutique();
    documents.workflows.push(httpWorkflow("check-health"));

    expect(issuesOf(() => generate(documents))).toEqual([
      {
        document: "workflows/check-health",
        path: "id",
        code: "same_operation",
        message: "The app has an operation checkHealth already, for its health checks",
      },
    ]);
  });

  it.each([
    ["GET", "/admin"],
    ["POST", "/admin/v1/runs"],
    ["GET", "/Admin/v2/anything/"],
  ])(
    "refuses a workflow on %s %s: the admin API holds every route under /admin",
    (method, path) => {
      const documents = boutique();
      documents.workflows.push({ ...httpWorkflow("x"), trigger: { type: "http", method, path } });

      expect(issuesOf(() => generate(documents))).toContainEqual(
        expect.objectContaining({
          document: "workflows/x",
          path: "trigger.path",
          code: "same_route",
        }),
      );
    },
  );

  it("lets a workflow answer a route that only starts like /admin", () => {
    const documents = boutique();
    documents.workflows.push({
      ...httpWorkflow("x"),
      trigger: { type: "http", method: "GET", path: "/administration" },
    });

    expect(issuesOf(() => generate(documents))).toEqual([]);
  });

  it.each(["admin-list-runs", "admin-run-facets", "admin-test-start-run"])(
    "refuses an HTTP workflow %s, whose method would be an operation of the admin API",
    (id) => {
      const documents = boutique();
      documents.workflows.push(httpWorkflow(id));

      expect(issuesOf(() => generate(documents))).toContainEqual(
        expect.objectContaining({ document: `workflows/${id}`, code: "same_operation" }),
      );
    },
  );

  it("knows every operation of the controllers of the base", () => {
    const api = join(import.meta.dirname, "../base/apps/api/src");
    const operations = readdirSync(api, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".controller.ts"))
      .flatMap((file) => routeMethods(readFileSync(join(api, file), "utf8")));

    expect(operations.length).toBeGreaterThan(10);
    expect(operations.toSorted()).toEqual([...BASE_OPERATIONS.keys()].toSorted());
  });

  it("gives every app the admin API", () => {
    const { files } = generate(withShipping());

    for (const app of ["api", "shipping"]) {
      const module = contentOf(files, `apps/${app}/src/app.module.ts`);
      expect(module).toContain(`import { AdminModule } from "#src/admin/admin.module";`);
      expect(module).toContain("HealthModule, AdminModule, TelemetryModule");
      // Its lines to the standard output and to the end of the log the admin API reads.
      expect(module).toContain("pinoHttp: [createLoggerOptions(env.LOG_LEVEL), logDestination()]");
    }
  });

  it("does not expose a step that nothing reads", () => {
    const { files } = generate(boutique());
    const source = contentOf(files, `${ORDERS}/workflows/fulfill-order.workflow.ts`);

    // Read by the next step of its transaction, and by nothing after it.
    expect(source).toContain("const reserve =");
    expect(source).not.toContain("{ reserve }");
    expect(source).not.toContain("setStatusRows");
  });

  it("reads ne: null as is not null, which <> never finds", () => {
    const documents = boutique();
    byId(documents.workflows, "create-order").steps[0].where.name = { ne: null };

    const source = contentOf(
      generate(documents).files,
      `${ORDERS}/workflows/create-order.workflow.ts`,
    );

    expect(source).toContain("isNotNull(productsTable.name)");
  });

  it("lets a response leave out an optional input, which a request may not give", () => {
    const documents = boutique();
    documents.workflows.push({
      ...httpWorkflow("note"),
      input: { note: { type: "string", optional: true } },
      response: { note: { ref: "input.note" } },
    });

    const controller = contentOf(generate(documents).files, `${SRC}/app.controller.ts`);

    expect(controller).toContain("z.object({ note: z.string().nullish() })");
  });

  it("lets a response give back a field that defaults to null", () => {
    const documents = boutique();
    documents.workflows.push({
      ...httpWorkflow("note"),
      input: { note: { type: "string", default: null } },
      response: { note: { ref: "input.note" } },
    });

    const controller = contentOf(generate(documents).files, `${SRC}/app.controller.ts`);

    expect(controller).toContain("z.object({ note: z.string().nullish() })");
  });

  it("gives null for what a skipped transaction would have written", () => {
    const documents = boutique();
    byId(documents.workflows, "create-order").steps[2].on_failure = { action: "skip", value: null };

    const source = contentOf(
      generate(documents).files,
      `${ORDERS}/workflows/create-order.workflow.ts`,
    );

    expect(source).toContain("const order = saveResult?.order ?? null;");
  });

  it("gives each round of a loop a group of its own, in a branch too", () => {
    const documents = boutique();
    documents.workflows.push({
      id: "nest",
      version: 1,
      trigger: { type: "event", event: "order.delivered" },
      steps: [
        {
          id: "x",
          op: "if",
          cond: true,
          then: [
            {
              id: "x_then",
              op: "loop",
              items: [1],
              as: "item",
              steps: [step("nap")],
            },
          ],
        },
      ],
    });

    const source = contentOf(generate(documents).files, `${SRC}/workflows/nest.workflow.ts`);

    expect(source).toContain("await group(`x_then[${itemIndex}]`, async () => {");
    expect(source).not.toContain("scope(");
  });

  it("gives a loop whose steps record nothing no group, and goes over its items as they are", () => {
    const documents = boutique();
    documents.workflows.push(checkLines());

    const source = contentOf(generate(documents).files, `${SRC}/workflows/check-lines.workflow.ts`);

    expect(source).toContain("for (const line of eachLineItems) {");
    expect(source).not.toContain("LoopCtx");
    expect(source).not.toContain("lineIndex");
    expect(source).toContain("async run(input: Input)");
  });

  it("gives a branch whose loop uses no context no context of its own", () => {
    const documents = boutique();
    const lines = checkLines();
    documents.workflows.push({
      ...lines,
      steps: [{ id: "when", op: "if", cond: true, then: lines.steps }],
    });

    const source = contentOf(generate(documents).files, `${SRC}/workflows/check-lines.workflow.ts`);

    expect(source).toContain("for (const line of eachLineItems) {");
    expect(source).not.toContain("ThenCtx");
  });

  /** A workflow with one loop over two rounds. */
  const rounds = (body: Json[], items: Json = [1, 2], trigger?: Json): Json => ({
    id: "rounds-job",
    version: 1,
    trigger: trigger ?? { type: "event", event: "order.delivered" },
    steps: [{ id: "rounds", op: "loop", items, as: "round", steps: body }],
  });
  const roundsSource = (workflow: Json) => {
    const documents = boutique();
    documents.workflows.push(workflow);
    return contentOf(generate(documents).files, `${SRC}/workflows/rounds-job.workflow.ts`);
  };
  const refuse = (id = "refuse") => ({ id, op: "fail", status: 400 });

  it.each([
    [
      "steps that have a group per round",
      [step("nap")],
      undefined,
      "[roundIndex, _round] of roundsItems.entries()",
    ],
    [
      "steps that use no context",
      [refuse()],
      { type: "http", method: "POST", path: "/rounds" },
      "_round of roundsItems",
    ],
  ])("does not name the item of a loop its %s do not read", (_name, body, trigger, header) => {
    const source = roundsSource(rounds(body, [1, 2], trigger));

    expect(source).toContain(`for (const ${header}) {`);
    expect(source).not.toMatch(/[\s,[]round\b/);
  });

  it("still journals the items of a durable loop that come from an expression", () => {
    const body = [{ id: "too_big", op: "if", cond: { ref: "round" }, then: [refuse()] }];

    const source = roundsSource(rounds(body, { expr: "[1, 2]" }));

    expect(source).toContain('@Step({ key: "rounds" })');
    expect(source).toContain("const roundsItems = await this.roundsItems();");
    expect(source).toContain("for (const round of roundsItems) {");
    expect(source).toContain("async run() {");
  });

  it("keeps a group per round for a condition journaled in a loop: each round has its key", () => {
    const body = [{ id: "too_big", op: "if", cond: { expr: "round > 1" }, then: [refuse()] }];

    const source = roundsSource(rounds(body));

    expect(source).toContain("for (const [roundIndex, round] of roundsItems.entries()) {");
    expect(source).toContain("await group(`rounds[${roundIndex}]`, async () => {");
    expect(source).toContain('if (await step("too_big", async () => (round > 1))) {');
  });

  it("journals a condition of a branch under its own key, with no context", () => {
    const inner = { id: "inner", op: "if", cond: { expr: "1 > 0" }, then: [refuse()] };

    const source = roundsSource({
      ...rounds([]),
      steps: [{ id: "x", op: "if", cond: true, then: [inner] }],
    });

    expect(source).toContain('await step("inner"');
    expect(source).not.toContain("Ctx");
  });

  it("journals a condition next to a loop in a branch under its own key", () => {
    const inner = { id: "inner", op: "if", cond: { expr: "1 > 0" }, then: [refuse()] };
    const loop = rounds([refuse("too_many")]).steps[0];

    const source = roundsSource({
      ...rounds([]),
      steps: [{ id: "x", op: "if", cond: true, then: [loop, inner] }],
    });

    expect(source).toContain('if (await step("inner", async () => (1 > 0))) {');
    expect(source).not.toContain("scope(");
  });

  /** A request with a step `order` that nothing reads, unless the code of the step after it does. */
  const readByCode = (code: string) => {
    const documents = boutique();
    documents.workflows.push({
      ...httpWorkflow("probe"),
      steps: [
        { id: "order", op: "db.get", table: "products", where: { name: "x" } },
        { id: "note", op: "code", code },
      ],
    });
    return contentOf(generate(documents).files, `${SRC}/workflows/probe.workflow.ts`);
  };

  it.each([
    ["a property", "void globalThis.order;"],
    ["an optional property", "void globalThis?.order;"],
    ["a string", `void "order"; void 'order';`],
    ["the text of a template", "void `order ${1}`;"],
    ["a comment", "// order\nvoid 0;"],
    ["a block comment", "/* order */ void 0;"],
    ["a regular expression", "void /order/.test('');"],
  ])("does not read a step that code names in %s", (_name, code) => {
    expect(readByCode(code)).not.toContain("const order =");
  });

  it.each([
    ["in a template", "void `${order.id}`;"],
    ["in a template in a template", "void `a${`b${order.id}`}`;"],
    ["spread", "void { ...order };"],
    ["as a shorthand", "void { order };"],
    ["after a regular expression with a quote", "void (/'/g.test('') && order.id);"],
    ["between two divisions", "void ((1 + 2) / order.id / 3);"],
    ["after a slash it cannot read", "if (true) {}\n/'/.test('') && void order;"],
  ])("reads a step that code names %s", (_name, code) => {
    expect(readByCode(code)).toContain("const order =");
  });

  it("takes no input that code names in a string or a comment only", () => {
    const documents = boutique();
    documents.workflows.push({
      ...httpWorkflow("probe"),
      input: { q: { type: "string" } },
      steps: [{ id: "note", op: "code", code: '// input\nvoid "input.q";' }],
    });

    const source = contentOf(generate(documents).files, `${SRC}/workflows/probe.workflow.ts`);

    expect(source).toContain("async run() {");
  });

  it("names no context that an expression says only in a string", () => {
    const documents = boutique();
    documents.workflows.push({
      ...httpWorkflow("probe"),
      steps: [{ id: "no", op: "fail", status: 400, message: { expr: "'no ctx here'" } }],
    });

    const source = contentOf(generate(documents).files, `${SRC}/workflows/probe.workflow.ts`);

    expect(source).toContain("async run() {");
  });

  it("reads a key that starts with a digit as a string, and an index as a number", () => {
    const documents = boutique();
    const ship = byId(documents.workflows, "ship-order");
    ship.steps[1].steps[0].undo.steps[0].url = { ref: "label.body.3ds.01.0" };

    const source = contentOf(
      generate(documents).files,
      `${ORDERS}/shipping/workflows/ship-order.workflow.ts`,
    );

    expect(source).toContain(`label.body["3ds"]["01"][0]`);
  });

  it("takes no input it does not read, whatever its messages say", () => {
    const documents = boutique();
    documents.workflows.push({
      ...httpWorkflow("ping"),
      steps: [{ id: "refuse", op: "fail", status: 400, message: "Invalid input" }],
    });

    const ping = contentOf(generate(documents).files, `${SRC}/workflows/ping.workflow.ts`);

    expect(ping).toContain("async run() {");
  });

  it("takes no context it does not use, whatever its messages say", () => {
    const documents = boutique();
    documents.workflows.push({
      ...httpWorkflow("ping"),
      steps: [{ id: "refuse", op: "fail", status: 400, message: "Bad ctx." }],
    });

    const ping = contentOf(generate(documents).files, `${SRC}/workflows/ping.workflow.ts`);

    expect(ping).toContain("async run() {");
  });

  it("has no context to give: run takes the input alone, whatever an expression says", () => {
    const documents = boutique();
    documents.workflows.push({
      ...httpWorkflow("ping"),
      steps: [{ id: "refuse", op: "fail", status: 400, message: { expr: "typeof ctx" } }],
    });

    const ping = contentOf(generate(documents).files, `${SRC}/workflows/ping.workflow.ts`);

    expect(ping).toContain("async run() {");
    expect(ping).not.toContain("WorkflowContext");
  });
});

/** The boutique, with a second API for the shipping of the orders. */
function withShipping(documents = boutique()) {
  documents.apps.push({
    id: "shipping",
    version: 1,
    type: "api",
    modules: ["orders/shipping"],
    port: 3001,
  });
  return documents;
}

const SHIPPING = "apps/shipping/src";

describe("several apps", () => {
  it("puts a module in the app that serves it, and the rest in the main one", () => {
    const paths = generate(withShipping()).files.map((file) => file.path);

    expect(paths).toContain(`${SHIPPING}/orders/shipping/workflows/ship-order.workflow.ts`);
    expect(paths).toContain(`${SHIPPING}/orders/shipping/events/shipping-failed.event.ts`);
    expect(paths).toContain(`${ORDERS}/workflows/create-order.workflow.ts`);
    expect(paths.filter((path) => path.startsWith(`${ORDERS}/shipping/`))).toEqual([]);
    // Each app has its own module of the app.
    expect(paths).toContain(`${SRC}/app.module.ts`);
    expect(paths).toContain(`${SHIPPING}/app.module.ts`);
  });

  it("tells each app which one it is: its id, its port, and what it serves", () => {
    const { files } = generate(withShipping());

    expect(contentOf(files, `${SHIPPING}/identity.ts`)).toContain(
      [
        "export const IDENTITY: Identity = {",
        '  id: "shipping",',
        "  port: 3001,",
        '  serves: { root: false, modules: ["orders/shipping"] },',
        "};",
      ].join("\n"),
    );
    // The main app lists no module, and has no port in its document.
    expect(contentOf(files, `${SRC}/identity.ts`)).toContain(
      ['  id: "api",', "  port: 3000,", "  serves: { root: true, modules: [] },"].join("\n"),
    );
  });

  it("nests the module in its parent in the other app too, which holds nothing else", () => {
    const { files } = generate(withShipping());

    const orders = contentOf(files, `${SHIPPING}/orders/orders.module.ts`);
    expect(orders).toContain("@Module({ imports: [OrdersShippingModule] })");
    expect(contentOf(files, `${SHIPPING}/app.module.ts`)).toContain("OrdersModule");
    expect(contentOf(files, `${ORDERS}/orders.module.ts`)).not.toContain("OrdersShippingModule");
  });

  it("puts the events two apps use in the package of their module, and imports them from it", () => {
    const { files } = generate(withShipping());
    const paths = files.map((file) => file.path);

    expect(paths).toContain("packages/orders/src/events/order-created.event.ts");
    expect(paths).toContain("packages/orders/src/events/order-delivered.event.ts");
    expect(paths).not.toContain(`${ORDERS}/events/order-created.event.ts`);
    expect(
      contentOf(files, `${SHIPPING}/orders/shipping/workflows/ship-order.workflow.ts`),
    ).toContain(`from "@repo/orders/events/order-created.event"`);
    // The module that owns them declares them from the package too.
    expect(contentOf(files, `${ORDERS}/orders.module.ts`)).toContain(
      `import { orderCreatedEvent } from "@repo/orders/events/order-created.event";`,
    );
    // One app only uses it: it stays there.
    expect(contentOf(files, `${SHIPPING}/orders/shipping/shipping.module.ts`)).toContain(
      `from "#src/orders/shipping/events/shipping-failed.event"`,
    );
  });

  it("imports from the package a block of a module of another app", () => {
    const { files } = generate(withShipping());

    // billing is the main app's, and shipping calls its block.
    expect(
      contentOf(files, `${SHIPPING}/orders/shipping/workflows/ship-order.workflow.ts`),
    ).toContain(`import sendInvoiceBlock from "@repo/billing/blocks/send-invoice"`);
    const billing = JSON.parse(contentOf(files, "packages/billing/package.json"));
    expect(billing.name).toBe("@repo/billing");
    expect(billing.exports).toEqual({ "./*": "./src/*.ts" });
    // A block written by hand may read the tables.
    expect(billing.dependencies).toHaveProperty("@repo/db");
    expect(
      JSON.parse(contentOf(files, "packages/orders/package.json")).dependencies,
    ).not.toHaveProperty("@repo/db");
    expect(contentOf(files, "packages/orders/tsconfig.json")).toContain(
      "@repo/tsconfig/library.json",
    );
  });

  it("declares to each engine its own events, and those of other apps its workflows use", () => {
    const { files } = generate(withShipping());

    expect(contentOf(files, `${ORDERS}/orders.module.ts`)).toContain(
      "WorkflowsModule.forFeature({ events: [orderCreatedEvent, orderDeliveredEvent] })",
    );
    expect(contentOf(files, `${SHIPPING}/orders/shipping/shipping.module.ts`)).toContain(
      "WorkflowsModule.forFeature({ events: [orderCreatedEvent, orderDeliveredEvent, shippingFailedEvent] })",
    );
  });

  it("gives each app the packages it imports", () => {
    const { apps } = generate(withShipping());

    expect(apps.map(({ app, packages }) => [app.id, packages])).toEqual([
      // The main app declares the events of orders; it calls no block of billing.
      ["api", ["orders"]],
      ["shipping", ["billing", "orders"]],
    ]);
  });

  it("gives an app no package it does not import, though it serves the module", () => {
    const documents = withShipping();
    documents.apps.push({
      id: "billing",
      version: 1,
      type: "api",
      modules: ["billing"],
      port: 3002,
    });

    const { apps } = generate(documents);

    // billing owns the block, which shipping calls: billing itself imports nothing.
    expect(apps.map(({ app, packages }) => [app.id, packages])).toEqual([
      ["api", ["orders"]],
      ["billing", []],
      ["shipping", ["billing", "orders"]],
    ]);
  });

  it("keeps everything in the app when one app uses it", () => {
    const { files, apps } = generate(boutique());

    expect(files.some((file) => file.path.startsWith("packages/orders/"))).toBe(false);
    expect(apps).toEqual([{ app: boutique().apps[0], packages: [] }]);
  });

  it("puts the shared events of the root in the package shared", () => {
    const documents = withShipping();
    documents.events.push({ id: "pinged", version: 1, payload: {} });
    documents.workflows.push({
      ...httpWorkflow("ping", "orders/shipping"),
      steps: [{ id: "tell", op: "emit", event: "pinged", payload: {} }],
    });

    const paths = generate(documents).files.map((file) => file.path);

    expect(paths).toContain("packages/shared/src/events/pinged.event.ts");
  });

  it("does not read a value shaped like a step as a use of the event it names", () => {
    const documents = withShipping();
    documents.workflows.push({
      id: "ping",
      version: 1,
      module: "orders/shipping",
      trigger: { type: "event", event: "order.created" },
      steps: [
        {
          id: "call",
          op: "http.request",
          method: "POST",
          url: "https://example.com",
          body: { op: "emit", event: "no.such" },
        },
      ],
    });

    const shipping = contentOf(
      generate(documents).files,
      `${SHIPPING}/orders/shipping/shipping.module.ts`,
    );

    expect(shipping).not.toContain("no-such");
  });

  it("generates the old version of a workflow in the app that runs it now", () => {
    const documents = withShipping();
    const ship = byId(documents.workflows, "ship-order");
    // Version 1 was in orders, in the main app; version 2 breaks it, in shipping.
    const before = structuredClone({ ...ship, module: "orders" });
    const previous = {
      workflows: { "ship-order": { version: 1, definition: before, kept: [] } },
      events: {},
    };
    ship.steps = [step("other")];

    const { files } = generate(documents, previous as Json);

    const kept = contentOf(
      files,
      `${SHIPPING}/orders/shipping/workflows/ship-order.v1.workflow.ts`,
    );
    expect(kept).toContain("export class ShipOrderWorkflowV1");
    // Its block, called by the old version only, is still imported where it runs.
    expect(kept).toContain(`from "@repo/billing/blocks/send-invoice"`);
    expect(files.some((file) => file.path.startsWith(`${ORDERS}/workflows/ship-order`))).toBe(
      false,
    );
  });

  it.each(["queue", "workflow"])(
    "refuses a shared module that would be the package %s, which the project has already",
    (module) => {
      const documents = withShipping();
      byId(documents.events, "order.created").module = module;

      expect(issuesOf(() => generate(documents))).toContainEqual(
        expect.objectContaining({ document: "events/order.created", code: "package_taken" }),
      );
    },
  );

  it("refuses a module named shared when the root shares its own", () => {
    const documents = withShipping();
    byId(documents.events, "order.created").module = "shared";
    documents.events.push({ id: "pinged", version: 1, payload: {} });
    documents.workflows.push({
      ...httpWorkflow("ping", "orders/shipping"),
      steps: [{ id: "tell", op: "emit", event: "pinged", payload: {} }],
    });

    expect(issuesOf(() => generate(documents)).map((issue) => issue.code)).toContain(
      "package_taken",
    );
  });
});

describe("blockFolders", () => {
  it("finds the blocks written by hand, with the module of their folder", () => {
    const directory = temporaryFolder("api-");
    for (const folder of ["blocks", "billing/blocks", "shop/items/blocks", "shop/workflows"]) {
      mkdirSync(join(directory, folder), { recursive: true });
    }

    const found = blockFolders(directory).map((folder) => folder.module);

    // In the order of the folders, whatever the disk gives.
    expect(found).toEqual(["billing", undefined, "shop/items"]);
  });

  it("finds them in every app, and in the packages of the shared modules", () => {
    const directory = temporaryFolder("project-");
    for (const folder of [
      "apps/api/src/billing/blocks",
      "apps/shipping/src/orders/shipping/blocks",
      "packages/orders-shipping/src/blocks",
      "packages/shared/src/blocks",
      // Not a module of the definition: not read.
      "packages/db/src/blocks",
    ]) {
      mkdirSync(join(directory, folder), { recursive: true });
    }

    const found = blockFoldersOf(directory, boutique()).map((folder) => [
      folder.path.slice(directory.length + 1).replaceAll("\\", "/"),
      folder.module,
    ]);

    expect(found).toEqual([
      ["apps/api/src/billing/blocks", "billing"],
      ["apps/shipping/src/orders/shipping/blocks", "orders/shipping"],
      // The module, and not the name of its package.
      ["packages/orders-shipping/src/blocks", "orders/shipping"],
      ["packages/shared/src/blocks", undefined],
    ]);
  });

  it("takes the .ts files of a folder as its blocks, not their tests", () => {
    const directory = temporaryFolder("blocks-");
    for (const file of ["send.ts", "send.test.ts", "notes.md"]) {
      writeFileSync(join(directory, file), "");
    }

    expect(blockIds(directory)).toEqual(["send"]);
  });
});

describe("the command blocks", () => {
  /** The command line, as `pnpm --filter @repo/generator blocks` runs it. */
  function blocks(project: string, definition: string) {
    const loader = pathToFileURL(join(import.meta.dirname, "loader.ts")).href;
    const cli = join(import.meta.dirname, "cli.ts");
    return spawnSync(process.execPath, ["--import", loader, cli, "blocks", project, definition], {
      encoding: "utf8",
    });
  }

  it("refuses a block id found in two folders, naming both, before it reads or writes a block", () => {
    const project = temporaryFolder("project-");
    const definition = temporaryFolder("definition-");
    const folders = ["apps/api/src/blocks", "apps/api/src/billing/blocks"];
    for (const folder of folders) {
      mkdirSync(join(project, folder), { recursive: true });
      // A block that is imported stops the command.
      writeFileSync(join(project, folder, "send.ts"), 'throw new Error("imported");\n');
    }

    const result = blocks(project, definition);

    expect(result.status).toBe(1);
    for (const folder of folders) {
      expect(result.stderr).toContain(`  ${folder}\n`);
    }
    expect(result.stderr).not.toContain("imported");
    expect(existsSync(join(definition, "blocks"))).toBe(false);
  }, 30_000);
});

describe("generateMonorepo", () => {
  const files = () => generateMonorepo(boutique()).files;

  it("gives a whole project, named after it", () => {
    const generated = files();
    const paths = generated.map((file) => file.path);

    expect(JSON.parse(contentOf(generated, "package.json")).name).toBe("boutique");
    expect(contentOf(generated, "docker/compose.yaml")).toContain(`name: "boutique"`);
    // A marker the formatter of Markdown leaves as it is.
    expect(contentOf(generated, "README.md").startsWith("# boutique\n")).toBe(true);
    expect(paths).toEqual(
      expect.arrayContaining([
        ".gitignore",
        "pnpm-workspace.yaml",
        "turbo.json",
        "scripts/bootstrap.ts",
        "oxlint.config.ts",
        ".github/workflows/ci.yml",
        "apps/api/src/main.ts",
        "packages/workflow/src/engine.ts",
        "tooling/tsconfig/base.json",
        // And the code of the definition.
        "apps/api/src/orders/orders.controller.ts",
        "packages/db/src/tables/orders.table.ts",
      ]),
    );
    expect(generated.some((file) => file.content.includes("{{PROJECT_"))).toBe(false);
  });

  it("takes nothing from the template of the owner's apps", () => {
    const paths = files().map((file) => file.path);

    for (const path of [
      "template.json",
      "AGENTS.md",
      "renovate.json",
      "gitignore",
      "oxlint-config.ts",
    ]) {
      expect(paths).not.toContain(path);
    }
    expect(paths.filter((path) => /^(scripts\/features|apps\/web|docs\/)/.test(path))).toEqual([]);
    // Nor what it says of its own apps: features, decisions, the bot, the SPA and its e2e.
    expect(
      files()
        .filter((file) =>
          /feature:|pnpm features|ADR[\s*]+\d|docs\/decisions|\bbot\b|Discord|\.tanstack|apps\/(web|e2e)/.test(
            file.content,
          ),
        )
        .map((file) => file.path),
    ).toEqual([]);
  });

  it("leaves out of the base what its .gitignore keeps out of git", () => {
    const directory = temporaryFolder("base-");
    const written = [
      "package.json",
      "node_modules/.vite/x.json",
      ".turbo/cache",
      "packages/db/dist/index.js",
      ".vitest/results.json",
      "packages/db/.env",
      ".env.prod",
      "apps/api/openapi.json",
    ];
    for (const file of written) {
      mkdirSync(dirname(join(directory, file)), { recursive: true });
      writeFileSync(join(directory, file), "");
    }

    const found = baseFiles(directory).map((path) =>
      relative(directory, path).replaceAll("\\", "/"),
    );

    expect(found).toEqual(["package.json"]);
  });

  const engineOf = (generated: { path: string; content: string }[]) =>
    generated.filter((file) => file.path.startsWith("packages/workflow/"));
  const isEngineTest = (path: string) =>
    /\.test\.ts$|\/robustness\/|\/testing\/|vitest\.config\.ts$|turbo\.json$|\.env\.example$/.test(
      path,
    );

  it("brings the engine without its tests, which stay in the platform", () => {
    const engine = engineOf(files());
    const manifest = JSON.parse(contentOf(engine, "packages/workflow/package.json"));

    expect(engine.length).toBeGreaterThan(10);
    expect(engine.filter((file) => isEngineTest(file.path))).toEqual([]);
    expect(manifest.scripts).not.toHaveProperty("test");
    expect(Object.keys(manifest.devDependencies)).not.toContain("vitest");
    // The tests of the other packages stay.
    expect(files().map((file) => file.path)).toContain("packages/db/vitest.config.ts");
  });

  it("keeps the tests of the engine for check-project, which runs them", () => {
    const engine = engineOf(generateMonorepo(boutique(), undefined, { engineTests: true }).files);
    const manifest = JSON.parse(contentOf(engine, "packages/workflow/package.json"));
    const tests = engine.map((file) => file.path).filter(isEngineTest);

    expect(tests).toEqual(
      expect.arrayContaining([
        "packages/workflow/vitest.config.ts",
        "packages/workflow/turbo.json",
        "packages/workflow/.env.example",
        "packages/workflow/src/testing/harness.ts",
        "packages/workflow/src/codec.test.ts",
      ]),
    );
    expect(tests.filter((path) => path.includes("/robustness/")).length).toBeGreaterThan(5);
    expect(manifest.scripts.test).toBe("vitest run");
    expect(manifest.devDependencies).toHaveProperty("vitest");
  });

  it("writes each file once: the code of the definition does not overwrite the base", () => {
    const paths = files().map((file) => file.path);

    expect(new Set(paths).size).toBe(paths.length);
  });

  it.each([
    ["Ma Boutique", "ma-boutique"],
    ["Café crème", "cafe-creme"],
    ["  --shop__2--", "shop-2"],
  ])("names the project %s as %s", (title, name) => {
    expect(projectName(title)).toBe(name);
  });

  it("writes the name of the project as it is, whatever $ it holds", () => {
    const documents = boutique();
    documents.project.name = "Prix $& $$ $' $`";

    const readme = contentOf(generateMonorepo(documents).files, "README.md");

    expect(readme.split("\n")[0]).toBe("# Prix $& $$ $' $`");
  });

  // A project made by the tool has no remote: « La CI de GitHub fait la même chose à chaque push »
  // promised a CI it does not have (test of 2026-12-13).
  it("says in the README that the CI runs once the repository is on GitHub", () => {
    const readme = contentOf(generateMonorepo(boutique()).files, "README.md");

    expect(readme).toContain(
      "Poussé sur GitHub, le dépôt fait la même chose à chaque push (`.github/workflows/ci.yml`).",
    );
    expect(readme).not.toContain("La CI de GitHub fait la même chose");
  });

  // The editor writes the binding of a read step before the step that uses it: committed in
  // between, the lint of each commit failed (first pass of the test of 2026-12-13).
  it("lets a workflow keep a row read for a step still to add, with a warning", () => {
    const config = join(import.meta.dirname, "..", "base", "oxlint-config.ts");
    const oxlint = join(
      dirname(createRequire(import.meta.url).resolve("oxlint/package.json")),
      "bin",
      "oxlint",
    );
    const folder = temporaryFolder("generated-lint-");
    const code = [
      "export class NotifyCarrier {",
      "  async run() {",
      "    const order = await this.order();",
      "  }",
      "",
      "  async order() {",
      "    return { id: 1 };",
      "  }",
      "}",
      "",
    ].join("\n");
    writeFileSync(join(folder, "notify-carrier.workflow.ts"), code);
    writeFileSync(join(folder, "notify-carrier.service.ts"), code);
    // Its report in JSON: the default one draws a warning « warning » in a terminal and « ! »
    // under turbo.
    const lint = (file: string) =>
      spawnSync(process.execPath, [oxlint, "-c", config, "--format", "json", join(folder, file)], {
        encoding: "utf8",
      });

    const workflow = lint("notify-carrier.workflow.ts");
    expect(workflow.status).toBe(0);
    expect(JSON.parse(workflow.stdout).diagnostics).toEqual([
      expect.objectContaining({
        code: "eslint(no-unused-vars)",
        severity: "warning",
        message: expect.stringContaining("Variable 'order'"),
      }),
    ]);
    // Anywhere else, an unused variable still fails.
    expect(lint("notify-carrier.service.ts").status).toBe(1);
  }, 60_000);

  it("says in the README what the package of a module holds, by its folders", () => {
    const readme = contentOf(generateMonorepo(withShipping()).files, "README.md");
    const row = readme.split("\n").find((line) => line.startsWith("| `packages/<module>`"));

    expect(row).toContain("événements (`src/events`)");
    expect(row).toContain("blocs écrits à la main (`src/blocks`)");
  });

  it("refuses a project whose name gives no name for its folders", () => {
    const documents = boutique();
    documents.project.name = "!!!";

    expect(issuesOf(() => generateMonorepo(documents))[0]).toMatchObject({
      document: "project",
      path: "name",
      code: "invalid_name",
    });
  });

  it("copies the model of an API for each app, with its name and its port", () => {
    const generated = generateMonorepo(withShipping()).files;
    const manifest = JSON.parse(contentOf(generated, "apps/shipping/package.json"));

    expect(manifest.name).toBe("shipping");
    expect(manifest.dependencies["@repo/billing"]).toBe("workspace:*");
    expect(manifest.dependencies["@repo/orders"]).toBe("workspace:*");
    expect(Object.keys(manifest.dependencies)).toEqual(
      Object.keys(manifest.dependencies).toSorted(),
    );
    expect(JSON.parse(contentOf(generated, "apps/api/package.json")).name).toBe("api");
    expect(contentOf(generated, "apps/shipping/.env.example")).toContain("PORT=3001");
    expect(contentOf(generated, "apps/api/.env.example")).toContain("PORT=3000");
    expect(contentOf(generated, "apps/shipping/src/workflows/workflows.module.ts")).toContain(
      "app: IDENTITY.id",
    );
    expect(contentOf(generated, "apps/shipping/Dockerfile")).toContain("turbo prune shipping");
    expect(contentOf(generated, "apps/shipping/src/server.ts")).toContain("migrateExclusively");
    expect(generated.some((file) => file.content.includes("{{APP_"))).toBe(false);
  });

  it("writes each app a short README: what it is, how to start it, its admin API in a line", () => {
    const readme = contentOf(generateMonorepo(withShipping()).files, "apps/shipping/README.md");

    expect(readme.startsWith("# shipping\n")).toBe(true);
    expect(readme).toContain("`.workflow.ts`, `.function.ts`, `.event.ts`");
    expect(readme).toContain("pnpm turbo run dev --filter=shipping");
    expect(readme).toContain("pnpm turbo run openapi --filter=shipping");
    expect(readme.match(/^.*\/admin\/v1.*$/gm)).toHaveLength(1);
    // The conventions before ADR 0020 and 0023 are gone: no blocks, no folder per kind of element.
    expect(readme).not.toMatch(/blocks\/|blocs|workflows\/|events\//);
    expect(readme.split("\n").length).toBeLessThanOrEqual(25);
  });

  it("copies the model for each app whatever its name, and leaves the model out", () => {
    const documents = withShipping();
    documents.apps[0].id = "shop";
    const generated = generateMonorepo(documents).files;
    const apps = new Set(
      generated
        .filter((file) => file.path.startsWith("apps/"))
        .map((file) => file.path.split("/")[1]),
    );

    expect(apps).toEqual(new Set(["shipping", "shop"]));
    // What an app writes when it runs is ignored, whatever its name; the owner's apps are not here.
    const ignored = contentOf(generated, ".gitignore");
    expect(ignored).toContain("apps/*/openapi.json");
    expect(ignored).not.toMatch(/apps\/(api|web|e2e)\/|routeTree/);
  });

  /** What the tests of an app wait for, as turbo reads its turbo.jsonc: without the comments. */
  function testsWaitFor(generated: GeneratedFile[], app: string): string[] {
    const jsonc = contentOf(generated, `apps/${app}/turbo.jsonc`);
    return JSON.parse(jsonc.replaceAll(/^\s*\/\/.*$/gm, "").replaceAll(/,(\s*[\]}])/g, "$1")).tasks
      .test.dependsOn;
  }
  const migrated = ["transit", "@repo/db#db:migrate:test"];
  const checked = () => generateMonorepo(withShipping(), undefined, { engineTests: true }).files;

  it("runs the tests of the apps one after the other: they share the database of the tests", () => {
    const generated = generateMonorepo(withShipping()).files;

    expect(testsWaitFor(generated, "api")).toEqual(migrated);
    expect(testsWaitFor(generated, "shipping")).toEqual([...migrated, "api#test"]);
  });

  it("runs the tests of every app after those of the engine for check-project: they empty its tables", () => {
    const generated = checked();

    expect(testsWaitFor(generated, "api")).toEqual([...migrated, "@repo/workflow#test"]);
    expect(testsWaitFor(generated, "shipping")).toEqual([
      ...migrated,
      "@repo/workflow#test",
      "api#test",
    ]);
  });

  it("keeps through the formatter the comments that say why the tests wait", async () => {
    const generated = checked();

    const [, turbo] = await formatFiles([
      { path: ".oxfmtrc.json", content: contentOf(generated, ".oxfmtrc.json") },
      { path: "turbo.jsonc", content: contentOf(generated, "apps/shipping/turbo.jsonc") },
    ]);

    expect(turbo?.content).toContain("// The tests of the engine empty its tables.");
    expect(turbo?.content).toContain("// The apps share the database of the tests");
  });

  it("stops when the model no longer runs its tests after the migrations, naming the file", () => {
    expect(() => testsAfter("apps/x/turbo.jsonc", "{}", [["a#test", "why"]])).toThrow(
      /apps\/x\/turbo.jsonc no longer runs its tests/,
    );
  });

  it("brings the helpers of generated code with the engine", () => {
    const engine = JSON.parse(contentOf(files(), "packages/workflow/package.json"));

    expect(engine.exports["./runtime"]).toBe("./src/runtime.ts");
    expect(files().map((file) => file.path)).toContain("packages/workflow/src/runtime.ts");
  });

  it("refuses an app named as the project: two packages would have one name", () => {
    const documents = withShipping();
    documents.apps[1].id = "boutique";

    expect(issuesOf(() => generateMonorepo(documents))[0]).toMatchObject({
      document: "apps/boutique",
      code: "same_name",
    });
  });
});

describe("formatFiles", () => {
  it("formats with the configuration of the project, sorting the imports", async () => {
    const [, file] = await formatFiles([
      { path: ".oxfmtrc.json", content: JSON.stringify({ sortImports: true }) },
      { path: "a.ts", content: `import { b } from "b";\nimport { a } from "a";\nconst x = {a:1}` },
    ]);

    expect(file?.content).toBe(
      `import { a } from "a";\nimport { b } from "b";\nconst x = { a: 1 };\n`,
    );
  });

  it("leaves alone what it does not format", async () => {
    const script = { path: "docker/init.sh", content: "echo  hi" };

    expect(await formatFiles([script])).toEqual([script]);
  });

  it("reports code that does not parse, with its file", async () => {
    await expect(
      formatFiles([{ path: "apps/api/src/x.ts", content: "const = ;" }]),
    ).rejects.toThrow("apps/api/src/x.ts");
  });
});

describe("formatOptionsOf", () => {
  it("keeps the settings that say how to write a file", () => {
    const settings = {
      printWidth: 100,
      semi: false,
      singleQuote: true,
      trailingComma: "es5",
      sortImports: { ignoreCase: true },
      jsdoc: true,
      embeddedLanguageFormatting: "off",
    };

    expect(formatOptionsOf(JSON.stringify({ $schema: "./x.json", ...settings }))).toEqual(settings);
  });

  // `oxfmt` still applies them, so that a project that has them sorted its imports, unlike the API.
  it("keeps the former names of the settings that sort", () => {
    const settings = { experimentalSortImports: {}, experimentalSortPackageJson: false };

    expect(formatOptionsOf(JSON.stringify(settings))).toEqual(settings);
  });

  // oxfmt runs the JS file that sortTailwindcss.config names, and reads its stylesheet.
  it("leaves out what names a file, the plugins, and what format() does not apply", () => {
    const options = formatOptionsOf(
      JSON.stringify({
        semi: false,
        sortTailwindcss: { config: "/tmp/tw.js", stylesheet: "/etc/x.css", functions: ["cn"] },
        experimentalTailwindcss: { config: "/tmp/tw.js" },
        svelte: true,
        astro: true,
        associations: [{ files: ["*.x"], language: "html" }],
        overrides: [{ files: ["*.ts"], options: { semi: true } }],
        ignorePatterns: ["dist"],
      }),
    );

    expect(options).toEqual({ semi: false });
  });

  it("gives none without settings, or for settings that are not an object", () => {
    expect(formatOptionsOf(undefined)).toEqual({});
    for (const text of ["null", "[]", "5", '"semi"']) {
      expect(formatOptionsOf(text)).toEqual({});
    }
    expect(() => formatOptionsOf("{")).toThrow(SyntaxError);
  });
});

describe("mergeGeneration", () => {
  let directory: string;

  /** A project as the user left it: its files, by path. */
  function project(files: Record<string, string>) {
    directory = temporaryFolder("project-");
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(directory, path)), { recursive: true });
      writeFileSync(join(directory, path), content);
    }
    return directory;
  }
  const contentOfFile = (path: string) =>
    existsSync(join(directory, path)) ? readFileSync(join(directory, path), "utf8") : undefined;
  const generated = (files: Record<string, string>) =>
    Object.entries(files).map(([path, content]) => ({ path, content }));

  const lines = (...items: string[]) => `${items.join("\n")}\n`;
  const BASE = lines("a", "b", "c", "d", "e");

  it("writes what is new, and what the project left as it was generated", () => {
    project({ "src/same.ts": BASE });

    const result = mergeGeneration(
      directory,
      generated({ "src/same.ts": lines("a", "b", "c", "d", "E"), "src/deep/new.ts": "new\n" }),
      { "src/same.ts": BASE },
    );

    expect(contentOfFile("src/same.ts")).toBe(lines("a", "b", "c", "d", "E"));
    expect(contentOfFile("src/deep/new.ts")).toBe("new\n");
    expect(result).toEqual({
      changed: ["src/deep/new.ts", "src/same.ts"],
      conflicts: [],
      unwritten: [],
    });
  });

  it("keeps what the project changed by hand, with what the generation changed", () => {
    project({ "src/w.ts": lines("a", "b", "mine", "c", "d", "e") });

    const result = mergeGeneration(
      directory,
      generated({ "src/w.ts": lines("a", "b", "c", "d", "e", "generated") }),
      { "src/w.ts": BASE },
    );

    expect(contentOfFile("src/w.ts")).toBe(lines("a", "b", "mine", "c", "d", "e", "generated"));
    expect(result.conflicts).toEqual([]);
  });

  it("leaves conflict markers where both changed the same lines, and says so", () => {
    project({ "src/w.ts": lines("a", "b", "mine", "d", "e") });

    const result = mergeGeneration(
      directory,
      generated({ "src/w.ts": lines("a", "b", "generated", "d", "e") }),
      { "src/w.ts": BASE },
    );

    const merged = contentOfFile("src/w.ts") ?? "";
    expect(merged).toContain("<<<<<<< project\nmine\n");
    expect(merged).toContain("=======\ngenerated\n>>>>>>> generation");
    expect(result).toEqual({ changed: ["src/w.ts"], conflicts: ["src/w.ts"], unwritten: [] });
  });

  it("leaves a file changed by hand alone when the generation has nothing new for it", () => {
    project({ "src/w.ts": "mine\n" });

    const result = mergeGeneration(directory, generated({ "src/w.ts": BASE }), {
      "src/w.ts": BASE,
    });

    expect(contentOfFile("src/w.ts")).toBe("mine\n");
    expect(result).toEqual({ changed: [], conflicts: [], unwritten: [] });
  });

  it("removes what is no longer generated, unless the project changed it", () => {
    project({ "src/gone.ts": BASE, "src/changed.ts": "mine\n", "src/mine.ts": "by hand\n" });

    const result = mergeGeneration(directory, [], {
      "src/gone.ts": BASE,
      "src/changed.ts": BASE,
    });

    expect(contentOfFile("src/gone.ts")).toBeUndefined();
    expect(contentOfFile("src/changed.ts")).toBe("mine\n");
    // Never generated: not the generation's to touch.
    expect(contentOfFile("src/mine.ts")).toBe("by hand\n");
    expect(result).toEqual({
      changed: ["src/gone.ts"],
      conflicts: ["src/changed.ts (changed here, no longer generated)"],
      unwritten: [],
    });
  });

  it("leaves removed what the project removed, and says so if the generation changed it", () => {
    project({});

    const result = mergeGeneration(
      directory,
      generated({ "src/unchanged.ts": BASE, "src/changed.ts": lines("a", "b", "c", "d", "E") }),
      { "src/unchanged.ts": BASE, "src/changed.ts": BASE },
    );

    expect(contentOfFile("src/unchanged.ts")).toBeUndefined();
    expect(contentOfFile("src/changed.ts")).toBeUndefined();
    expect(result.conflicts).toEqual(["src/changed.ts (removed here, changed by the generation)"]);
  });

  it("merges a file written by hand where the generation now writes one", () => {
    project({ "src/notify.ts": "by hand\n" });

    const result = mergeGeneration(directory, generated({ "src/notify.ts": "generated\n" }));

    expect(contentOfFile("src/notify.ts")).toContain("<<<<<<< project\nby hand\n");
    expect(result.conflicts).toEqual(["src/notify.ts"]);
  });

  it("does nothing where the project already has what the generation gives", () => {
    project({ "src/w.ts": "generated\n" });

    expect(mergeGeneration(directory, generated({ "src/w.ts": "generated\n" }))).toEqual({
      changed: [],
      conflicts: [],
      unwritten: [],
    });
  });

  it("puts a new file where an old one is no longer generated", () => {
    project({ "src/orders": BASE });

    const result = mergeGeneration(directory, generated({ "src/orders/orders.ts": "new\n" }), {
      "src/orders": BASE,
    });

    expect(contentOfFile("src/orders/orders.ts")).toBe("new\n");
    expect(result.conflicts).toEqual([]);
  });

  it("regenerates a whole project: an edit by hand stays, and the same definition writes nothing", async () => {
    project({});
    const first = await generateInto(directory, boutique());
    const path = "apps/api/src/orders/workflows/fulfill-order.workflow.ts";
    const edited = `// Written by hand.\n${contentOfFile(path)}`;
    writeFileSync(join(directory, path), edited);

    const same = await generateInto(directory, boutique(), first.state);
    const documents = boutique();
    byId(documents.workflows, "fulfill-order").steps.push(step("extra"));
    const changed = await generateInto(directory, documents, same.state);

    // The base is what was generated, formatted: not what the project made of it.
    expect(same.changed).toEqual([]);
    expect(same.state.files[path]).toBe(first.state.files[path]);
    expect(changed.conflicts).toEqual([]);
    expect(contentOfFile(path)).toContain("// Written by hand.\n");
    expect(contentOfFile(path)).toContain(`sleep("1s", { key: "extra" })`);
  });

  it.each([
    ["removed", () => rmSync(directory, { recursive: true, force: true })],
    [
      "emptied",
      () => {
        rmSync(directory, { recursive: true, force: true });
        mkdirSync(directory);
      },
    ],
  ])(
    "writes everything again into a project folder %s since the last generation",
    async (_name, clear) => {
      project({});
      const first = await generateInto(directory, boutique());
      clear();

      const again = await generateInto(directory, boutique(), first.state);

      expect(again.changed).toHaveLength(Object.keys(first.state.files).length);
      expect(again.conflicts).toEqual([]);
      expect(contentOfFile("package.json")).toBeDefined();
      expect(again.state.versions).toEqual(first.state.versions);
    },
  );

  it("writes nothing when the generation fails", async () => {
    project({});
    const documents = boutique();
    byId(documents.workflows, "create-order").response = { expr: "order." };

    await expect(generateInto(directory, documents)).rejects.toThrow(
      "create-order.workflow.ts cannot be formatted",
    );
    expect(readdirSync(directory)).toEqual([]);
  });

  it("does not write over a folder or into a file of the project", () => {
    project({ "src/a/inside.ts": "x\n", "src/b": "a file\n" });

    const result = mergeGeneration(
      directory,
      generated({ "src/a": "generated\n", "src/b/c.ts": "generated\n" }),
    );

    expect(result.conflicts).toEqual([
      "src/a (a folder here where the generation has a file)",
      "src/b/c.ts (a file here where the generation has a folder)",
    ]);
    expect(result.unwritten).toEqual(["src/a", "src/b/c.ts"]);
    expect(contentOfFile("src/b")).toBe("a file\n");
  });

  it("tries again a file it could not write, once the way is clear", async () => {
    const path = "apps/api/src/orders/orders.controller.ts";
    project({ [`${path}/by-hand.ts`]: "x\n" });
    const first = await generateInto(directory, boutique());
    rmSync(join(directory, path), { recursive: true });

    const again = await generateInto(directory, boutique(), first.state);

    expect(first.conflicts).toContain(`${path} (a folder here where the generation has a file)`);
    expect(again.changed).toContain(path);
  });

  it("keeps the previous base of a file it could not write", async () => {
    project({});
    const first = await generateInto(directory, boutique());
    const path = "apps/api/src/orders/workflows/fulfill-order.workflow.ts";
    rmSync(join(directory, path));
    mkdirSync(join(directory, path));
    const documents = boutique();
    byId(documents.workflows, "fulfill-order").steps.push(step("extra"));

    const changed = await generateInto(directory, documents, first.state);

    // The project did not take the new file: its base stays the one it last took.
    expect(changed.unwritten).toEqual([path]);
    expect(changed.state.files[path]).toBe(first.state.files[path]);
  });
});

describe("the versions of a workflow", () => {
  const fulfil = (documents: Json) => byId(documents.workflows, "fulfill-order");

  it("starts at 1", () => {
    expect(generate(boutique()).versions.workflows["fulfill-order"]?.version).toBe(1);
  });

  it("stays the same for a change a run can replay", () => {
    const { versions } = generate(boutique());
    const documents = boutique();
    fulfil(documents).steps.push(step("extra"));

    const next = generate(documents, versions);

    expect(next.versions.workflows["fulfill-order"]).toMatchObject({ version: 1, kept: [] });
    expect(next.files.map((file) => file.path)).not.toContain(
      `${ORDERS}/workflows/fulfill-order.v1.workflow.ts`,
    );
  });

  it("goes up for a breaking change, and keeps the old code for the runs under way", () => {
    const { versions } = generate(boutique());
    const documents = boutique();
    fulfil(documents).steps = [step("other")];

    const next = generate(documents, versions);

    expect(next.versions.workflows["fulfill-order"]?.version).toBe(2);
    expect(contentOf(next.files, `${ORDERS}/workflows/fulfill-order.workflow.ts`)).toContain(
      "version: 2",
    );
    const kept = contentOf(next.files, `${ORDERS}/workflows/fulfill-order.v1.workflow.ts`);
    expect(kept).toContain("version: 1");
    expect(kept).toContain("export class FulfillOrderWorkflowV1");
    expect(contentOf(next.files, `${ORDERS}/orders.module.ts`)).toContain(
      "providers: [CreateOrderWorkflow, FulfillOrderWorkflow, FulfillOrderWorkflowV1]",
    );
  });

  it("names an old version apart from a workflow whose id ends like it", () => {
    const { versions } = generate(boutique());
    const documents = boutique();
    fulfil(documents).steps = [step("other")];
    documents.workflows.push(httpWorkflow("fulfill-order-v1", "orders"));

    const orders = contentOf(generate(documents, versions).files, `${ORDERS}/orders.module.ts`);

    expect(orders).toContain(
      "providers: [CreateOrderWorkflow, FulfillOrderWorkflow, FulfillOrderWorkflowV1, FulfillOrderV1Workflow]",
    );
  });

  it("refuses to remove an event, a block or a table that an old version still uses", () => {
    const first = boutique();
    first.tables.push({ id: "notes", version: 1, columns: {} });
    fulfil(first).steps.push({ id: "note", op: "db.insert", table: "notes", values: {} });
    const { versions } = generate(first);
    // Version 2 of fulfill-order writes no note, and version 2 of ship-order neither calls
    // send-invoice nor waits for order.delivered: all three go.
    const documents = boutique();
    byId(documents.workflows, "ship-order").steps = [step("other")];
    documents.events = documents.events.filter((event: Json) => event.id !== "order.delivered");
    documents.blocks = [];

    const issues = issuesOf(() => generate(documents, versions));

    const kept = (workflow: string) => ({
      path: "id",
      code: "used_by_kept_version",
      message: `Version 1 of ${workflow}, kept for the runs under way, still uses it`,
    });
    expect(issues).toEqual([
      { document: "data/notes", ...kept("fulfill-order") },
      { document: "events/order.delivered", ...kept("ship-order") },
      { document: "blocks/send-invoice", ...kept("ship-order") },
    ]);
  });

  it("does not read a value shaped like a step of an old version as a use", () => {
    const first = boutique();
    fulfil(first).steps.push({
      id: "call",
      op: "http.request",
      method: "POST",
      url: "https://example.com",
      body: { op: "custom", block: "nothing" },
    });
    const { versions } = generate(first);
    const documents = boutique();
    fulfil(documents).steps = [step("other")];

    expect(issuesOf(() => generate(documents, versions))).toEqual([]);
  });

  it("keeps every old version, through several generations", () => {
    let versions = generate(boutique()).versions;
    for (const id of ["two", "three"]) {
      const documents = boutique();
      fulfil(documents).steps = [step(id)];
      versions = generate(documents, versions).versions;
    }

    expect(versions.workflows["fulfill-order"]?.version).toBe(3);
    expect(versions.workflows["fulfill-order"]?.kept.map((old) => old.version)).toEqual([1, 2]);
  });

  it("does not forget an old version at the next change that breaks nothing", () => {
    const first = generate(boutique()).versions;
    const breaking = boutique();
    fulfil(breaking).steps = [step("other")];
    const second = generate(breaking, first).versions;
    const compatible = boutique();
    fulfil(compatible).steps = [step("other"), step("extra")];

    const third = generate(compatible, second);

    expect(third.versions.workflows["fulfill-order"]?.kept.map((old) => old.version)).toEqual([1]);
    expect(third.files.map((file) => file.path)).toContain(
      `${ORDERS}/workflows/fulfill-order.v1.workflow.ts`,
    );
  });

  it("goes on from its last version when a workflow comes back: the runs of the old ones remain", () => {
    const first = generate(boutique()).versions;
    const breaking = boutique();
    fulfil(breaking).steps = [step("other")];
    const second = generate(breaking, first).versions;
    const without = boutique();
    without.workflows = without.workflows.filter(
      (workflow: Json) => workflow.id !== "fulfill-order",
    );
    // Gone for two generations: the second must not forget it either.
    const third = generate(without, second).versions;
    const fourth = generate(without, third).versions;

    const back = generate(boutique(), fourth);

    // Neither version 1 nor 2: the database has their runs, and would give them this code.
    expect(back.versions.workflows["fulfill-order"]).toMatchObject({ version: 3, kept: [] });
    expect(contentOf(back.files, `${ORDERS}/workflows/fulfill-order.workflow.ts`)).toContain(
      "version: 3",
    );
    expect(back.files.map((file) => file.path)).not.toContain(
      `${ORDERS}/workflows/fulfill-order.v1.workflow.ts`,
    );
  });

  it("refuses an event that comes back in a way its emissions under way cannot be read", () => {
    const first = boutique();
    first.events.push({ id: "note.added", version: 1, payload: { id: { type: "uuid" } } });
    // Gone for two generations: it stays in the state all the same.
    const removed = generate(
      boutique(),
      generate(boutique(), generate(first).versions).versions,
    ).versions;
    expect(removed.events["note.added"]).toBeDefined();
    const back = boutique();
    back.events.push({ id: "note.added", version: 1, payload: { id: { type: "string" } } });

    expect(issuesOf(() => generate(back, removed))).toContainEqual(
      expect.objectContaining({ document: "events/note.added", code: "breaking_event" }),
    );
  });

  it("never versions a workflow run in a request: no run outlives it", () => {
    const { versions } = generate(boutique());
    const documents = boutique();
    const createOrder = byId(documents.workflows, "create-order");
    createOrder.steps = [];
    createOrder.response = undefined;

    const next = generate(documents, versions);

    expect(next.versions.workflows["create-order"]).toMatchObject({ version: 1, kept: [] });
  });

  it("refuses an event that changes in a way the runs under way cannot read", () => {
    const { versions } = generate(boutique());
    const documents = boutique();
    byId(documents.events, "order.delivered").payload.order_id = { type: "string" };

    expect(issuesOf(() => generate(documents, versions))[0]).toMatchObject({
      document: "events/order.delivered",
      path: "payload.order_id",
      code: "breaking_event",
    });
  });
});

describe("compareWorkflows", () => {
  const save: Json = {
    id: "save",
    op: "transaction",
    steps: [{ id: "added", op: "db.insert", table: "x", values: {} }],
  };
  const tell: Json = { id: "tell", op: "emit", event: "e", payload: { id: { ref: "added.id" } } };

  it.each<[string, Json[], Json[]]>([
    ["nothing changed", [step("a"), step("b")], [step("a"), step("b")]],
    ["a step added at the end", [step("a")], [step("a"), step("b")]],
    ["a setting changed", [step("a")], [{ ...step("a"), duration: "5s" }]],
    ["a label changed", [step("a")], [{ ...step("a"), label: "Wait" }]],
    [
      "a value read after a transaction that already gave it",
      [save, tell],
      [save, tell, { ...tell, id: "tell_again" }],
    ],
    // An expression is journaled: a run that went through the condition reads it back.
    [
      "a condition that is another expression",
      [{ id: "a", op: "if", cond: { expr: "input.a > 1" }, then: [] }],
      [{ id: "a", op: "if", cond: { expr: "input.a > 2" }, then: [] }],
    ],
  ])("accepts %s", (_name, before, after) => {
    expect(compareWorkflows(durable(before), durable(after))).toEqual([]);
  });

  it.each<[string, Json[], Json[], string]>([
    ["a step removed", [step("a"), step("b")], [step("a")], "removed"],
    ["two steps swapped", [step("a"), step("b")], [step("b"), step("a")], "moved"],
    ["a step inserted before another", [step("a")], [step("b"), step("a")], "moved"],
    ["a step replaced", [step("a")], [step("b")], "replaced by b"],
    [
      "a step with another operation",
      [step("a")],
      [{ id: "a", op: "fail", status: 500 }],
      "operation",
    ],
    [
      "a step on another table",
      [{ id: "a", op: "db.get", table: "x", where: {} }],
      [{ id: "a", op: "db.get", table: "y", where: {} }],
      "table",
    ],
    [
      "a step calling another block",
      [{ id: "a", op: "custom", block: "x", input: {} }],
      [{ id: "a", op: "custom", block: "y", input: {} }],
      "block",
    ],
    [
      "a wait for another event",
      [{ id: "a", op: "wait_for", event: "x", timeout: "1s" }],
      [{ id: "a", op: "wait_for", event: "y", timeout: "1s" }],
      "event",
    ],
    [
      "a step added in a block",
      [{ id: "a", op: "if", cond: true, then: [step("b")] }],
      [{ id: "a", op: "if", cond: true, then: [step("b"), step("c")] }],
      "added in a block",
    ],
    [
      "a step removed in else",
      [{ id: "a", op: "if", cond: true, then: [], else: [step("b")] }],
      [{ id: "a", op: "if", cond: true, then: [], else: [] }],
      "removed",
    ],
    [
      "a step changed in a catch",
      [{ id: "a", op: "try", steps: [], catch: [step("b")] }],
      [{ id: "a", op: "try", steps: [], catch: [step("c")] }],
      "replaced",
    ],
    [
      "a step changed in a finally",
      [{ id: "a", op: "try", steps: [], finally: [step("b")] }],
      [{ id: "a", op: "try", steps: [], finally: [step("c")] }],
      "replaced",
    ],
    [
      "a step changed in a loop",
      [{ id: "a", op: "loop", items: [], as: "x", steps: [step("b")] }],
      [{ id: "a", op: "loop", items: [], as: "x", steps: [step("c")] }],
      "replaced",
    ],
    [
      "a value read after a transaction that did not give it",
      [save, step("pause")],
      [save, step("pause"), tell],
      "now gives added",
    ],
    // A reference is read again on replay: a run that went through `then` would take `else`.
    [
      "a condition on another reference",
      [{ id: "a", op: "if", cond: { ref: "input.a" }, then: [step("b")] }],
      [{ id: "a", op: "if", cond: { ref: "input.b" }, then: [step("b")] }],
      "changed its cond",
    ],
    [
      "a condition that becomes an expression",
      [{ id: "a", op: "if", cond: { ref: "input.a" }, then: [] }],
      [{ id: "a", op: "if", cond: { expr: "input.a > 1" }, then: [] }],
      "changed its cond",
    ],
    [
      "a loop over other items",
      [{ id: "a", op: "loop", items: { ref: "input.a" }, as: "x", steps: [step("b")] }],
      [{ id: "a", op: "loop", items: { ref: "input.b" }, as: "x", steps: [step("b")] }],
      "changed its items",
    ],
  ])("refuses %s", (_name, before, after, reason) => {
    const changes = compareWorkflows(durable(before), durable(after));

    expect(changes.map((change) => change.reason).join()).toContain(reason);
  });

  it("refuses another trigger", () => {
    const before = durable([]);
    const after = durable([], { trigger: { type: "event", event: "other" } });

    expect(compareWorkflows(before, after)[0]?.path).toBe("trigger");
  });

  it("says where the change is", () => {
    const before = durable([step("a"), { id: "b", op: "if", cond: true, then: [step("c")] }]);
    const after = durable([step("a"), { id: "b", op: "if", cond: true, then: [] }]);

    expect(compareWorkflows(before, after)[0]?.path).toBe("steps.1.then.0");
  });

  it("does not compare a workflow run in a request", () => {
    const http = (steps: Json[]) =>
      durable(steps, { trigger: { type: "http", method: "POST", path: "/x" } });

    expect(compareWorkflows(http([step("a")]), http([]))).toEqual([]);
  });

  it("accepts a workflow that moves from a request to the engine: no run was under way", () => {
    const before = durable([], { trigger: { type: "http", method: "POST", path: "/x" } });

    expect(compareWorkflows(before, durable([]))).toEqual([]);
  });

  it("refuses a workflow that moves from the engine to a request: its runs under way need the old one", () => {
    const after = durable([], { trigger: { type: "http", method: "POST", path: "/x" } });

    expect(compareWorkflows(durable([]), after)).toHaveLength(1);
  });
});

describe("compareEvents", () => {
  const event = (payload: Json): Event => ({ id: "e", version: 1, payload });
  const uuid = { type: "uuid" };

  it.each<[string, Json]>([
    ["an optional field", { id: uuid, note: { type: "string", optional: true } }],
    ["a field with a default", { id: uuid, n: { type: "int", default: 1 } }],
    ["nothing new", { id: uuid }],
  ])("accepts %s", (_name, payload) => {
    expect(compareEvents(event({ id: uuid }), event(payload))).toEqual([]);
  });

  it.each<[string, Json, string]>([
    ["a field removed", {}, "removed"],
    ["a field of another type", { id: { type: "string" } }, "changed"],
    ["a required field added", { id: uuid, other: uuid }, "not optional"],
  ])("refuses %s", (_name, payload, reason) => {
    expect(compareEvents(event({ id: uuid }), event(payload))[0]?.reason).toContain(reason);
  });
});

describe("readDefinition", () => {
  function folder() {
    const directory = temporaryFolder("definition-");
    mkdirSync(join(directory, "data"));
    writeFileSync(join(directory, "project.json"), JSON.stringify({ format_version: 1 }));
    return directory;
  }

  it("reads the documents of the boutique", () => {
    const { documents, issues } = readDefinition(BOUTIQUE);

    expect(issues).toEqual([]);
    expect(documents.tables).toHaveLength(2);
    expect(documents.workflows).toHaveLength(3);
  });

  it("does without the folders that do not exist", () => {
    const { documents, issues } = readDefinition(folder());

    expect(issues).toEqual([]);
    expect(documents.workflows).toEqual([]);
  });

  it("reports a file that is not JSON, with its name", () => {
    const path = folder();
    writeFileSync(join(path, "data", "orders.json"), "{ nope");

    expect(readDefinition(path).issues[0]).toMatchObject({
      document: "data/orders",
      code: "unreadable",
    });
  });

  it("reports a document that is null, and leaves it out", () => {
    const path = folder();
    writeFileSync(join(path, "data", "orders.json"), "null");

    const { documents, issues } = readDefinition(path);

    expect(issues).toEqual([
      expect.objectContaining({ document: "data/orders", path: "", code: "unreadable" }),
    ]);
    expect(documents.tables).toEqual([]);
  });

  it("reports a project that is missing", () => {
    expect(readDefinition(temporaryFolder("definition-")).issues[0]).toMatchObject({
      document: "project",
    });
  });

  it("reports a file whose name is not its id", () => {
    const path = folder();
    writeFileSync(join(path, "data", "orders.json"), JSON.stringify({ id: "other" }));

    expect(readDefinition(path).issues[0]).toMatchObject({
      document: "data/orders",
      code: "wrong_file_name",
    });
  });

  it("ignores what is not JSON", () => {
    const path = folder();
    writeFileSync(join(path, "data", "notes.txt"), "hello");

    expect(readDefinition(path)).toMatchObject({ issues: [], documents: { tables: [] } });
  });
});

describe("blockDocument", () => {
  const block = {
    name: "Envoyer",
    input: z.object({ email: z.email() }),
    output: z.object({ url: z.url() }),
  };

  it("describes a block with JSON Schema, for the editor", () => {
    const document = blockDocument("send", block);

    expect(document).toMatchObject({
      id: "send",
      version: 1,
      label: "Envoyer",
      input: { type: "object", required: ["email"] },
      output: { type: "object", required: ["url"] },
    });
  });

  it("leaves out of required an input with a default: the block fills it", () => {
    const document = blockDocument("send", {
      ...block,
      input: z.object({ email: z.email(), copy: z.boolean().default(false) }),
    });

    expect(document.input).toMatchObject({ required: ["email"] });
  });

  it("describes a date as a date and time in a string, and what JSON Schema cannot say as anything", () => {
    const document = blockDocument("stamp", {
      name: "Dater",
      input: z.object({ at: z.date(), since: z.coerce.date(), count: z.bigint() }),
      output: z.object({ at: z.date() }),
    });

    const dateTime = { type: "string", format: "date-time" };
    const input = document.input as Json;
    expect(input.properties).toEqual({ at: dateTime, since: dateTime, count: {} });
    expect(input.required).toEqual(["at", "since", "count"]);
    expect((document.output as Json).properties).toEqual({ at: dateTime });
  });

  it("files the block in the module of its folder, or at the root", () => {
    expect(blockDocument("send", block, undefined, "billing").module).toBe("billing");
    expect(blockDocument("send", block)).not.toHaveProperty("module");
  });

  it("keeps its version while nothing changes", () => {
    const first = blockDocument("send", block);

    expect(blockDocument("send", block, first).version).toBe(1);
  });

  it.each([
    ["its name", { ...block, name: "Autre" }],
    ["its input", { ...block, input: z.object({ phone: z.string() }) }],
    ["its output", { ...block, output: z.object({ done: z.boolean() }) }],
  ])("goes up a version when %s changes", (_name, changed) => {
    const first = blockDocument("send", block);

    expect(blockDocument("send", changed, first).version).toBe(2);
  });
});
