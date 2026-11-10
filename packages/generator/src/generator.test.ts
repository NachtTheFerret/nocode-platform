// oxlint-disable unicorn/no-thenable -- `then` is a key of the format, holding an array

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Event, Workflow } from "@repo/definition";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  blockDocument,
  blockFolders,
  compareEvents,
  compareWorkflows,
  DefinitionError,
  formatFiles,
  generate,
  generateMonorepo,
  type GeneratedFile,
  projectName,
  readDefinition,
  writeGeneration,
} from "./index";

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
const step = (id: string, op = "sleep") => ({ id, op, duration: "1s" }) as Json;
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

function issuesOf(documents: Json) {
  try {
    generate(documents);
  } catch (error) {
    return (error as DefinitionError).issues;
  }
  return [];
}

describe("generate", () => {
  it("writes the files of the project, in the same order every time", () => {
    const first = generate(boutique()).files.map((file) => file.path);
    const documents = boutique();
    documents.workflows.reverse();
    documents.tables.reverse();

    expect(generate(documents).files.map((file) => file.path)).toEqual(first);
  });

  it("files the code by module, as a project written by hand", () => {
    const paths = generate(boutique()).files.map((file) => file.path);

    expect(paths).toEqual(
      expect.arrayContaining([
        "packages/db/src/schema.ts",
        "packages/db/src/tables/orders.ts",
        "packages/db/src/tables/products.ts",
        `${SRC}/app.module.ts`,
        `${SRC}/workflows/runtime.ts`,
        `${ORDERS}/orders.module.ts`,
        `${ORDERS}/orders.controller.ts`,
        `${ORDERS}/events/order-created.ts`,
        `${ORDERS}/events/order-delivered.ts`,
        `${ORDERS}/workflows/create-order.ts`,
        `${ORDERS}/workflows/fulfill-order.ts`,
        `${ORDERS}/shipping/shipping.module.ts`,
        `${ORDERS}/shipping/events/shipping-failed.ts`,
        `${ORDERS}/shipping/workflows/ship-order.ts`,
      ]),
    );
    expect(contentOf(generate(boutique()).files, "packages/db/src/schema.ts")).toContain(
      `export * from "./tables/orders";`,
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
    const fulfil = contentOf(files, `${ORDERS}/workflows/fulfill-order.ts`);
    expect(fulfil).toContain("@Workflow({");
    expect(fulfil).toContain("export class FulfillOrderWorkflow implements WorkflowRun<");
    expect(fulfil).toContain('trigger: { type: "event", event: orderCreatedEvent.name }');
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
    expect(files.map((file) => file.path)).toContain(`${SRC}/workflows/ping.ts`);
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
    const ship = contentOf(files, `${ORDERS}/shipping/workflows/ship-order.ts`);

    expect(ship).toContain(`from "#src/orders/events/order-created"`);
    expect(ship).toContain(`import sendInvoiceBlock from "#src/billing/blocks/send-invoice"`);
    expect(ship).toContain(`from "#src/workflows/runtime"`);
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
      app: boutique().app,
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

    const ping = contentOf(generate(documents).files, `${SRC}/workflows/ping.ts`);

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

    expect(() => generate(documents)).toThrow(DefinitionError);
  });

  it("refuses two ids that would be one variable", () => {
    const documents = boutique();
    documents.tables.push(
      { id: "or_ders", version: 1, columns: {} },
      { id: "or__ders", version: 1, columns: {} },
    );

    expect(issuesOf(documents)[0]).toMatchObject({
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

    expect(issuesOf(documents).map((issue) => issue.code)).toContain("same_variable");
  });

  it.each([
    ["health", "the folder of the health checks"],
    ["workflows", "the folder of the engine"],
    ["app", "the module of the app"],
    ["shop/workflows", "the folder of the workflows of a module"],
    ["shop/blocks", "the folder of the blocks of a module"],
    ["shop/events", "the folder of the events of a module"],
  ])("refuses the module %s: it is %s", (module) => {
    const documents = boutique();
    documents.workflows.push(httpWorkflow("x", module));

    expect(issuesOf(documents)[0]).toMatchObject({ code: "reserved_module", path: "module" });
  });

  it.each(["runtime"])(
    "refuses a workflow named %s at the root, where the engine has that file",
    (id) => {
      const documents = boutique();
      documents.workflows.push(httpWorkflow(id));

      expect(issuesOf(documents)[0]).toMatchObject({ code: "reserved_name" });
    },
  );

  it("does not expose a step that nothing reads", () => {
    const { files } = generate(boutique());
    const source = contentOf(files, `${ORDERS}/workflows/fulfill-order.ts`);

    // Read by the next step of its transaction, and by nothing after it.
    expect(source).toContain("const reserve =");
    expect(source).not.toContain("{ reserve }");
    expect(source).not.toContain("setStatusRows");
  });
});

describe("blockFolders", () => {
  let directory: string;

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("finds the blocks written by hand, with the module of their folder", () => {
    directory = mkdtempSync(join(tmpdir(), "api-"));
    for (const folder of ["blocks", "billing/blocks", "shop/items/blocks", "shop/workflows"]) {
      mkdirSync(join(directory, folder), { recursive: true });
    }

    const found = blockFolders(directory).map((folder) => folder.module);

    // In the order of the folders, whatever the disk gives.
    expect(found).toEqual(["billing", undefined, "shop/items"]);
  });
});

describe("generateMonorepo", () => {
  const files = () => generateMonorepo(boutique()).files;

  it("gives a whole project, named after the app", () => {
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
        "packages/db/src/tables/orders.ts",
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
    expect(files().some((file) => /feature:|pnpm features|ADR \d/.test(file.content))).toBe(false);
  });

  it("brings the engine without its tests, which stay in the platform", () => {
    const engine = files().filter((file) => file.path.startsWith("packages/workflow/"));

    expect(engine.length).toBeGreaterThan(10);
    expect(engine.filter((file) => /\.test\.ts$|\/torture\/|\/testing\//.test(file.path))).toEqual(
      [],
    );
    expect(
      JSON.parse(contentOf(engine, "packages/workflow/package.json")).scripts,
    ).not.toHaveProperty("test");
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

  it("refuses an app whose name gives no name for the project", () => {
    const documents = boutique();
    documents.app.name = "!!!";

    expect(() => generateMonorepo(documents)).toThrow(DefinitionError);
  });
});

describe("formatFiles", () => {
  it("formats with the configuration of the project, sorting the imports", async () => {
    const [file] = await formatFiles([
      { path: ".oxfmtrc.json", content: JSON.stringify({ sortImports: true }) },
      { path: "a.ts", content: `import { b } from "b";\nimport { a } from "a";\nconst x = {a:1}` },
    ]).then((formatted) => formatted.slice(1));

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

describe("writeGeneration", () => {
  let directory: string;

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("writes the new files, and removes those the last generation wrote and this one does not", () => {
    directory = mkdtempSync(join(tmpdir(), "project-"));
    mkdirSync(join(directory, "src"));
    writeFileSync(join(directory, "src/gone.ts"), "old");
    writeFileSync(join(directory, "src/kept.ts"), "old");
    writeFileSync(join(directory, "src/mine.ts"), "written by hand");

    writeGeneration(
      directory,
      [
        { path: "src/kept.ts", content: "new" },
        { path: "src/deep/added.ts", content: "added" },
      ],
      ["src/gone.ts", "src/kept.ts"],
    );

    expect(existsSync(join(directory, "src/gone.ts"))).toBe(false);
    expect(readFileSync(join(directory, "src/kept.ts"), "utf8")).toBe("new");
    expect(readFileSync(join(directory, "src/deep/added.ts"), "utf8")).toBe("added");
    expect(readFileSync(join(directory, "src/mine.ts"), "utf8")).toBe("written by hand");
  });
});

describe("the versions of a workflow", () => {
  const fulfil = (documents: Json) =>
    documents.workflows.find((workflow: Json) => workflow.id === "fulfill-order");

  it("starts at 1", () => {
    expect(generate(boutique()).versions.workflows["fulfill-order"]?.version).toBe(1);
  });

  it("stays the same for a change a run can replay", () => {
    const { versions } = generate(boutique());
    const documents = boutique();
    fulfil(documents).steps.push({ id: "extra", op: "sleep", duration: "1s" });

    const next = generate(documents, versions);

    expect(next.versions.workflows["fulfill-order"]).toMatchObject({ version: 1, kept: [] });
    expect(next.files.map((file) => file.path)).not.toContain(
      `${ORDERS}/workflows/fulfill-order.v1.ts`,
    );
  });

  it("goes up for a breaking change, and keeps the old code for the runs under way", () => {
    const { versions } = generate(boutique());
    const documents = boutique();
    fulfil(documents).steps = [{ id: "other", op: "sleep", duration: "1s" }];

    const next = generate(documents, versions);

    expect(next.versions.workflows["fulfill-order"]?.version).toBe(2);
    expect(contentOf(next.files, `${ORDERS}/workflows/fulfill-order.ts`)).toContain("version: 2");
    const kept = contentOf(next.files, `${ORDERS}/workflows/fulfill-order.v1.ts`);
    expect(kept).toContain("version: 1");
    expect(kept).toContain("export class FulfillOrderV1Workflow");
    expect(contentOf(next.files, `${ORDERS}/orders.module.ts`)).toContain(
      "providers: [CreateOrderWorkflow, FulfillOrderWorkflow, FulfillOrderV1Workflow]",
    );
  });

  it("keeps every old version, through several generations", () => {
    let versions = generate(boutique()).versions;
    for (const id of ["two", "three"]) {
      const documents = boutique();
      fulfil(documents).steps = [{ id, op: "sleep", duration: "1s" }];
      versions = generate(documents, versions).versions;
    }

    expect(versions.workflows["fulfill-order"]?.version).toBe(3);
    expect(versions.workflows["fulfill-order"]?.kept.map((old) => old.version)).toEqual([1, 2]);
  });

  it("does not forget an old version at the next change that breaks nothing", () => {
    const first = generate(boutique()).versions;
    const breaking = boutique();
    fulfil(breaking).steps = [{ id: "other", op: "sleep", duration: "1s" }];
    const second = generate(breaking, first).versions;
    const compatible = boutique();
    fulfil(compatible).steps = [
      { id: "other", op: "sleep", duration: "1s" },
      { id: "extra", op: "sleep", duration: "1s" },
    ];

    const third = generate(compatible, second);

    expect(third.versions.workflows["fulfill-order"]?.kept.map((old) => old.version)).toEqual([1]);
    expect(third.files.map((file) => file.path)).toContain(
      `${ORDERS}/workflows/fulfill-order.v1.ts`,
    );
  });

  it("never versions a workflow run in a request: no run outlives it", () => {
    const { versions } = generate(boutique());
    const documents = boutique();
    documents.workflows.find((workflow: Json) => workflow.id === "create-order").steps = [];
    documents.workflows.find((workflow: Json) => workflow.id === "create-order").response =
      undefined;

    const next = generate(documents, versions);

    expect(next.versions.workflows["create-order"]).toMatchObject({ version: 1, kept: [] });
  });

  it("refuses an event that changes in a way the runs under way cannot read", () => {
    const { versions } = generate(boutique());
    const documents = boutique();
    const event = documents.events.find((candidate: Json) => candidate.id === "order.delivered");
    delete event.payload.order_id;
    event.payload.other = { type: "uuid", optional: true };
    const wait = (documents.workflows as Json[]).find((workflow) => workflow.id === "ship-order");
    const text = JSON.stringify(wait).replaceAll(
      '"match":{"order_id":{"ref":"input.order_id"}}',
      '"match":{"other":{"ref":"input.order_id"}}',
    );
    Object.assign(wait, JSON.parse(text));

    try {
      generate(documents, versions);
      expect.unreachable();
    } catch (error) {
      expect((error as DefinitionError).issues[0]).toMatchObject({
        document: "events/order.delivered",
        code: "breaking_event",
      });
    }
  });
});

describe("compareWorkflows", () => {
  it.each<[string, Json[], Json[]]>([
    ["nothing changed", [step("a"), step("b")], [step("a"), step("b")]],
    ["a step added at the end", [step("a")], [step("a"), step("b")]],
    ["a setting changed", [step("a")], [{ ...step("a"), duration: "5s" }]],
    ["a label changed", [step("a")], [{ ...step("a"), label: "Wait" }]],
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

  it("refuses a workflow that moves from a request to the engine", () => {
    const before = durable([], { trigger: { type: "http", method: "POST", path: "/x" } });

    expect(compareWorkflows(before, durable([]))).toHaveLength(1);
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
  let directory: string;

  function folder() {
    directory = mkdtempSync(join(tmpdir(), "definition-"));
    mkdirSync(join(directory, "data"));
    writeFileSync(join(directory, "app.json"), JSON.stringify({ format_version: 1 }));
    return directory;
  }

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("reads the documents of the boutique", () => {
    const { documents, issues } = readDefinition(BOUTIQUE);

    expect(issues).toEqual([]);
    expect(documents.tables).toHaveLength(2);
    expect(documents.workflows).toHaveLength(3);
    directory = mkdtempSync(join(tmpdir(), "definition-"));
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

  it("reports an app that is missing", () => {
    directory = mkdtempSync(join(tmpdir(), "definition-"));

    expect(readDefinition(directory).issues[0]).toMatchObject({ document: "app" });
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
