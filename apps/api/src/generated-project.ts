// oxlint-disable unicorn/no-thenable -- `then` is a key of the format, holding an array

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { generate, readDefinition } from "@repo/generator";

// For generated.test.ts: a project written by the generator, next to this app so that it finds
// the same dependencies. The file is apart from the test, for `vi.mock` to import it.

export const PROJECT = join(import.meta.dirname, "..", "generated-check");

const BOUTIQUE = join(import.meta.dirname, "../../../packages/definition/src/fixtures/boutique");

// A block is code written by hand: the generator only calls it.
const SEND_INVOICE = `import { z } from "zod";

import { defineBlock } from "../../generated/runtime";

export default defineBlock({
  name: "Envoyer une facture",
  input: z.object({ order_id: z.uuid(), email: z.email() }),
  output: z.object({ invoice_url: z.url() }),
  async run(ctx, input) {
    if (!ctx.db) {
      throw new Error("A block works with the database");
    }
    return { invoice_url: \`https://invoices.example/\${input.order_id}/\${ctx.attempt}\` };
  },
});
`;

// The physical tables are those of the migrations: \`@repo/db\` gains the generated ones here.
const DB_WITH_GENERATED = `export * from "../../../packages/db/src/index";
export * from "./packages/db/src/generated";
`;

const TSCONFIG = {
  extends: "../tsconfig.json",
  compilerOptions: {
    rootDir: "../../..",
    paths: { "@repo/db": ["./db-with-generated.ts"] },
    types: ["node"],
  },
  include: ["apps", "packages", "db-with-generated.ts"],
};

const JOB_STARTED = {
  id: "job.started",
  version: 1,
  payload: { product_id: { type: "uuid" }, url: { type: "string" } },
};

const JOB_SIGNAL = {
  id: "job.signal",
  version: 1,
  payload: { product_id: { type: "uuid" }, amount: { type: "int" } },
};

const JOB_DATED = {
  id: "job.dated",
  version: 1,
  payload: { product_id: { type: "uuid" }, at: { type: "datetime" } },
};

// Never queried: it shows what every type of column becomes, and that it compiles.
const GADGETS = {
  id: "gadgets",
  version: 1,
  columns: {
    title: { type: "string", unique: true },
    weight: { type: "number", optional: true },
    active: { type: "boolean", default: true },
    released: { type: "datetime", default: "2030-01-01T00:00:00.000Z" },
    spec: { type: "json", optional: true },
    parent_id: { type: "uuid", optional: true, references: "gadgets" },
  },
};

const job = (id: string, steps: unknown[], rest: object = {}) => ({
  id,
  version: 1,
  trigger: { type: "event", event: "job.started" },
  steps,
  ...rest,
});

const call = (id: string, rest: object = {}, method = "POST") => ({
  id,
  op: "http.request",
  method,
  url: { ref: "input.url" },
  ...rest,
});

const setStock = (id: string, stock: unknown, rest: object = {}) => ({
  id,
  op: "db.update",
  table: "products",
  where: { id: { ref: "input.product_id" } },
  set: { stock },
  ...rest,
});

const failure = (id: string) => ({ id, op: "fail", status: 500, message: "Boom" });

const cancel = (id: string, rest: object = {}) => ({
  steps: [
    {
      id,
      op: "http.request",
      method: "DELETE",
      url: { expr: "`${input.url}/${call.body.id}`" },
    },
  ],
  ...rest,
});

const cancelFirst = {
  steps: [
    {
      id: "revert_first",
      op: "http.request",
      method: "DELETE",
      url: { expr: "`${input.url}/${first.body.id}`" },
    },
  ],
};

const HTTP_WORKFLOWS = [
  {
    id: "get-order",
    version: 1,
    trigger: { type: "http", method: "GET", path: "/generated-orders/:id" },
    input: { id: { type: "uuid" } },
    steps: [
      {
        id: "order",
        op: "db.get",
        table: "orders",
        where: { id: { ref: "input.id" } },
        or_fail: { status: 404, message: "Unknown order" },
      },
    ],
    response: { ref: "order" },
  },
  {
    id: "read-query",
    version: 1,
    trigger: { type: "http", method: "GET", path: "/generated-query" },
    input: {
      count: { type: "int", min: 1, max: 1000 },
      ratio: { type: "number", optional: true },
      active: { type: "boolean" },
      limit: { type: "int", default: 10 },
    },
    steps: [],
    response: {
      count: { ref: "input.count" },
      ratio: { expr: "input.ratio ?? null" },
      active: { ref: "input.active" },
      limit: { ref: "input.limit" },
    },
  },
  {
    id: "peek-product",
    version: 1,
    trigger: { type: "http", method: "GET", path: "/generated-products/:id" },
    input: { id: { type: "uuid" } },
    steps: [{ id: "item", op: "db.get", table: "products", where: { id: { ref: "input.id" } } }],
    response: {
      found: { expr: "item !== null" },
      stock: { ref: "item.stock" },
    },
  },
  {
    id: "insert-or-skip",
    version: 1,
    trigger: { type: "http", method: "POST", path: "/generated-skip" },
    steps: [
      {
        id: "written",
        op: "db.insert",
        table: "orders",
        values: { product_id: "00000000-0000-7000-8000-000000000000", quantity: 1 },
        on_failure: { action: "skip", value: null },
      },
      {
        id: "saved",
        op: "transaction",
        on_failure: { action: "skip", value: null },
        steps: [
          {
            id: "again",
            op: "db.insert",
            table: "orders",
            values: { product_id: "00000000-0000-7000-8000-000000000000", quantity: 1 },
          },
        ],
      },
    ],
    response: { first: { ref: "written.id" }, second: { ref: "again.id" } },
  },
  {
    id: "compare-stock",
    version: 1,
    trigger: { type: "http", method: "POST", path: "/generated-compare" },
    input: { product_id: { type: "uuid" }, n: { type: "int" } },
    steps: [
      ...["gte", "gt", "lte", "lt", "ne"].map((operator) => ({
        id: `test_${operator}`,
        op: "db.update",
        table: "products",
        where: { id: { ref: "input.product_id" }, stock: { [operator]: { ref: "input.n" } } },
        set: { name: "Compared" },
      })),
      {
        id: "test_null",
        op: "db.update",
        table: "gadgets",
        where: { parent_id: null },
        set: { title: "Absent" },
        // This table has no migration in the tests: the point is that a null filter compiles.
        on_failure: { action: "skip", value: null },
      },
    ],
    response: {
      gte: { ref: "test_gte.count" },
      gt: { ref: "test_gt.count" },
      lte: { ref: "test_lte.count" },
      lt: { ref: "test_lt.count" },
      ne: { ref: "test_ne.count" },
    },
  },
  {
    id: "choose-branch",
    version: 1,
    trigger: { type: "http", method: "POST", path: "/generated-branch" },
    input: { product_id: { type: "uuid" }, big: { type: "boolean" } },
    steps: [
      {
        id: "size",
        op: "if",
        cond: { ref: "input.big" },
        then: [setStock("set_big", 100)],
        else: [setStock("set_small", 1)],
      },
    ],
  },
  {
    id: "refuse-plainly",
    version: 1,
    trigger: { type: "http", method: "DELETE", path: "/generated-refuse" },
    steps: [{ id: "no", op: "fail", status: 418 }],
  },
  {
    id: "echo-date",
    version: 1,
    trigger: { type: "http", method: "PUT", path: "/generated-date" },
    input: {
      when: { type: "datetime" },
      note: { type: "string", max: 3, optional: true },
      extra: { type: "json" },
    },
    steps: [
      {
        id: "year",
        op: "code",
        code: "return { value: input.when.getUTCFullYear() };",
        output: { value: { type: "int" } },
      },
    ],
    response: { when: { ref: "input.when" }, year: { ref: "year.value" } },
  },
  {
    id: "refuse-with-value",
    version: 1,
    trigger: { type: "http", method: "POST", path: "/generated-refuse" },
    input: { reason: { type: "string" } },
    steps: [{ id: "no", op: "fail", status: 422, message: { ref: "input.reason" } }],
  },
];

const JOBS = [
  job("job-retry", [
    call("call", {
      retry: { attempts: 3, backoff: "5ms" },
      headers: { "X-Shop": { ref: "input.product_id" } },
      body: { sent_for: { ref: "input.product_id" } },
    }),
    setStock("done", { expr: "call.status" }),
  ]),
  job("job-journal", [
    {
      id: "found",
      op: "db.get",
      table: "products",
      where: { id: { ref: "input.product_id" }, stock: { gte: 0 } },
    },
    call("call", {
      headers: { Authorization: "Bearer a-secret" },
      body: { for: { ref: "input.product_id" } },
    }),
    setStock("bump", { increment: 1 }),
    {
      id: "added",
      op: "db.insert",
      table: "orders",
      values: { product_id: { ref: "input.product_id" }, quantity: 1 },
    },
    {
      id: "invoice",
      op: "custom",
      block: "send-invoice",
      input: { order_id: { ref: "added.id" }, email: "a@example.com" },
    },
  ]),
  job("job-rollback-run", [
    call("first", { undo: cancelFirst }),
    {
      id: "guarded",
      op: "try",
      steps: [failure("boom")],
      catch: [{ id: "cancel_all", op: "rollback", scope: "run" }],
    },
  ]),
  {
    id: "job-dated",
    version: 1,
    trigger: { type: "event", event: "job.dated" },
    steps: [setStock("done", { expr: "input.at.getUTCFullYear()" })],
  },
  job("job-skip", [
    call("call", { on_failure: { action: "skip", value: null } }),
    setStock("done", { expr: "call === null ? 1 : 2" }),
  ]),
  job(
    "job-undo",
    [call("call", { undo: cancel("revert", { attempts: 3, backoff: "5ms" }) }), failure("boom")],
    {},
  ),
  job("job-no-undo", [call("call", { undo: cancel("revert") }), failure("boom")], {
    rollback_on_failure: false,
  }),
  job("job-try", [
    {
      id: "guarded",
      op: "try",
      steps: [call("call", { undo: cancel("revert") }), failure("boom")],
      catch: [{ id: "cancel_all", op: "rollback", scope: "block" }, setStock("recovered", 11)],
      finally: [setStock("always", { increment: 1 })],
    },
    setStock("after", { increment: 100 }),
  ]),
  job("job-loop", [
    {
      id: "rounds",
      op: "loop",
      items: { expr: "[1, 2, 3]" },
      as: "round",
      steps: [setStock("bump", { increment: { ref: "round" } })],
    },
  ]),
  job("job-memo", [
    {
      id: "pick",
      op: "if",
      cond: {
        expr: "((globalThis as any).generatedEvaluations = ((globalThis as any).generatedEvaluations ?? 0) + 1) > 0",
      },
      then: [{ id: "nap", op: "sleep", duration: "20ms" }, setStock("picked", 42)],
    },
  ]),
  job("job-wait", [
    {
      id: "signal",
      op: "wait_for",
      event: "job.signal",
      match: { product_id: { ref: "input.product_id" } },
      timeout: "30s",
    },
    setStock("done", { expr: "signal === null ? 0 : signal.amount" }),
  ]),
  job("job-timeout", [
    {
      id: "signal",
      op: "wait_for",
      event: "job.signal",
      match: { product_id: { ref: "input.product_id" } },
      timeout: "20ms",
    },
    // Read through a reference, which must not fail on the null of a wait that expired.
    { id: "known", op: "if", cond: { ref: "signal.amount" }, then: [failure("boom")] },
    setStock("done", { expr: "signal === null ? 77 : 1" }),
  ]),
  job("job-atomic", [
    {
      id: "all_or_nothing",
      op: "transaction",
      steps: [setStock("change", 99), failure("boom")],
    },
  ]),
  job("job-block", [
    {
      id: "invoice",
      op: "custom",
      block: "send-invoice",
      input: { order_id: { ref: "input.product_id" }, email: "a@example.com" },
    },
    {
      id: "apply",
      op: "transaction",
      steps: [
        {
          id: "compute",
          op: "code",
          code: 'return { n: invoice.invoice_url.endsWith("/1") ? 7 : 0 };',
          output: { n: { type: "int" } },
        },
        {
          id: "maybe",
          op: "if",
          cond: { expr: "compute.n > 0" },
          then: [setStock("write", { ref: "compute.n" })],
        },
      ],
    },
  ]),
  job("job-skip-transaction", [
    {
      id: "save",
      op: "transaction",
      on_failure: { action: "skip", value: null },
      steps: [
        {
          id: "written",
          op: "db.insert",
          table: "orders",
          // Refused by the foreign key: this id is the one of no product.
          values: { product_id: "00000000-0000-7000-8000-000000000000", quantity: 1 },
        },
      ],
    },
    setStock("done", { expr: "written === undefined ? 3 : 4" }),
  ]),
];

function documents(versioned: unknown[]) {
  const { documents: boutique, issues } = readDefinition(BOUTIQUE);
  if (issues.length > 0) {
    throw new Error(JSON.stringify(issues));
  }
  return {
    ...boutique,
    tables: [...boutique.tables, GADGETS],
    events: [...boutique.events, JOB_STARTED, JOB_SIGNAL, JOB_DATED],
    workflows: [...boutique.workflows, ...HTTP_WORKFLOWS, ...JOBS, job("job-versioned", versioned)],
  };
}

// Generated twice, with a change that breaks the runs under way: the old version stays.
const VERSIONED_BEFORE = [setStock("first", 1), setStock("second", 2)];
const VERSIONED_AFTER = [setStock("second", 20), setStock("first", 10)];

function write(path: string, content: string) {
  const target = join(PROJECT, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

let written = false;

/** Writes the project, once per run of the tests. */
export function writeGeneratedProject() {
  if (written) {
    return;
  }
  written = true;
  rmSync(PROJECT, { recursive: true, force: true });
  const { versions } = generate(documents(VERSIONED_BEFORE));
  for (const file of generate(documents(VERSIONED_AFTER), versions).files) {
    write(file.path, file.content);
  }
  write("apps/api/src/custom/blocks/send-invoice.ts", SEND_INVOICE);
  write("db-with-generated.ts", DB_WITH_GENERATED);
  write("tsconfig.json", JSON.stringify(TSCONFIG, null, 2));
}
