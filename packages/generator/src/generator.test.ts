// oxlint-disable unicorn/no-thenable -- `then` is a key of the format, holding an array

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Event, Workflow } from "@repo/definition";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  blockDocument,
  compareEvents,
  compareWorkflows,
  DefinitionError,
  generate,
  type GeneratedFile,
  readDefinition,
  wireProject,
} from "./index";

// What the generated code does is tested by running it: apps/api/src/generated.test.ts. Here,
// what surrounds it: the files, the versions, the documents and the connection to the template.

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

const API = "apps/api/src/generated";
const step = (id: string, op = "sleep") => ({ id, op, duration: "1s" }) as Json;
const durable = (steps: Json[], extra: object = {}): Workflow => ({
  id: "w",
  version: 1,
  trigger: { type: "event", event: "e" },
  steps,
  ...extra,
});

describe("generate", () => {
  it("writes the files of the project, in the same order every time", () => {
    const first = generate(boutique()).files.map((file) => file.path);
    const documents = boutique();
    documents.workflows.reverse();
    documents.tables.reverse();

    expect(generate(documents).files.map((file) => file.path)).toEqual(first);
    expect(first).toEqual(
      expect.arrayContaining([
        "packages/db/src/generated/index.ts",
        "packages/db/src/generated/orders.ts",
        `${API}/runtime.ts`,
        `${API}/events.ts`,
        `${API}/index.ts`,
        `${API}/module.ts`,
        `${API}/versions.json`,
        `${API}/workflows/create-order.ts`,
        `${API}/workflows/create-order.json`,
        `${API}/controllers/create-order.ts`,
      ]),
    );
  });

  it("gives the engine only the durable workflows, and a controller only to the others", () => {
    const { files } = generate(boutique());
    const index = contentOf(files, `${API}/index.ts`);

    expect(index).toContain("fulfillOrderWorkflow");
    expect(index).not.toContain("createOrderWorkflow");
    expect(files.map((file) => file.path)).not.toContain(`${API}/controllers/fulfill-order.ts`);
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

    const source = contentOf(generate(documents).files, `${API}/controllers/find-orders.ts`);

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

  it("keeps the definition next to its workflow", () => {
    const { files } = generate(boutique());
    const copy = JSON.parse(contentOf(files, `${API}/workflows/create-order.json`));

    expect(copy.id).toBe("create-order");
    expect(contentOf(files, `${API}/workflows/create-order.ts`)).toContain(
      "definition: workflowDefinition",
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

    expect(contentOf(files, "packages/db/src/generated/index.ts")).toBe("export {};");
    expect(contentOf(files, `${API}/events.ts`)).toContain("export {};");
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

    try {
      generate(documents);
      expect.unreachable();
    } catch (error) {
      expect((error as DefinitionError).issues[0]).toMatchObject({
        document: "data/or_ders",
        code: "same_variable",
      });
    }
  });

  it("does not expose a step that nothing reads", () => {
    const { files } = generate(boutique());
    const source = contentOf(files, `${API}/workflows/fulfill-order.ts`);

    // Read by the next step of its transaction, and by nothing after it.
    expect(source).toContain("const reserve =");
    expect(source).not.toContain("{ reserve }");
    expect(source).not.toContain("setStatusRows");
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
      `${API}/workflows/fulfill-order.v1.ts`,
    );
  });

  it("goes up for a breaking change, and keeps the old code for the runs under way", () => {
    const { versions } = generate(boutique());
    const documents = boutique();
    fulfil(documents).steps = [{ id: "other", op: "sleep", duration: "1s" }];

    const next = generate(documents, versions);

    expect(next.versions.workflows["fulfill-order"]?.version).toBe(2);
    expect(contentOf(next.files, `${API}/workflows/fulfill-order.ts`)).toContain("version: 2");
    const kept = contentOf(next.files, `${API}/workflows/fulfill-order.v1.ts`);
    expect(kept).toContain("version: 1");
    expect(kept).toContain("fulfillOrderV1Workflow");
    expect(contentOf(next.files, `${API}/index.ts`)).toContain("fulfillOrderV1Workflow");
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
    expect(third.files.map((file) => file.path)).toContain(`${API}/workflows/fulfill-order.v1.ts`);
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

describe("wireProject", () => {
  const TEMPLATE = {
    "packages/db/src/schema.ts": `export {};\n`,
    "apps/api/src/app.module.ts": `import { HealthModule } from "#src/health/health.module";\n\n@Module({\n  imports: [\n    HealthModule,\n  ],\n})\nexport class AppModule {}\n`,
    "apps/api/src/workflows/definitions.ts": `export const workflows: readonly WorkflowDefinition[] = [];\n\nexport const events: readonly EventDefinition[] = [one];\n`,
  };

  function project(files: Record<string, string> = TEMPLATE) {
    const content = new Map(Object.entries(files));
    return {
      content,
      files: {
        read: (path: string) => content.get(path) as string,
        write: (path: string, text: string) => void content.set(path, text),
      },
    };
  }

  it("connects the generated folders to the files of the template", () => {
    const { content, files } = project();

    wireProject(files);

    expect(content.get("packages/db/src/schema.ts")).toContain(`export * from "./generated";`);
    const appModule = content.get("apps/api/src/app.module.ts");
    // At its sorted place: the formatter would move it, with the feature marker above it.
    expect(appModule).toContain(
      `import { GeneratedModule } from "#src/generated/module";\nimport { HealthModule }`,
    );
    expect(appModule).toContain("    HealthModule,\n    GeneratedModule,\n");
    const definitions = content.get("apps/api/src/workflows/definitions.ts");
    // `#src/*` maps to `./src/*.ts`: a folder is not resolved.
    expect(definitions).toContain(`from "#src/generated/index";`);
    expect(definitions).toContain("WorkflowDefinition[] = [...generatedWorkflows, ]");
    expect(definitions).toContain("EventDefinition[] = [...generatedEvents, one]");
  });

  it("does nothing the second time", () => {
    const { content, files } = project();
    wireProject(files);
    const once = new Map(content);

    wireProject(files);

    expect(content).toEqual(once);
  });

  it.each([
    ["apps/api/src/app.module.ts", `import { HealthModule } from "#src/health/health.module";\n`],
    ["apps/api/src/app.module.ts", "@Module({\n    HealthModule,\n})"],
    ["apps/api/src/workflows/definitions.ts", "export const workflows = [];"],
    [
      "apps/api/src/workflows/definitions.ts",
      "export const events: readonly EventDefinition[] = [];",
    ],
    [
      "apps/api/src/workflows/definitions.ts",
      "export const workflows: readonly WorkflowDefinition[] = [];",
    ],
  ])("says what it cannot find in %s, instead of half connecting it", (path, content) => {
    const { files } = project({ ...TEMPLATE, [path]: content });

    expect(() => wireProject(files)).toThrow(/Cannot connect/);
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
