// A fake admin API for the e2e: version 1 as a generated project serves it, over the fixed runs
// of #fixtures/data. One server, one mode per path prefix, so that each environment of the e2e
// points at the answer it needs:
//   /ok/admin/v1/…            revision 1, every run;
//   /old/admin/v1/…           revision 0: no meta, no engine, every run counted, fewer fields;
//   /closed/admin/v1/…        no ADMIN_API_KEY on the project: 404 to everything;
//   /garbage/…                a web page where the admin API should be: 200, not JSON;
//   /live/<scope>/admin/v1/…  revision 1, plus the runs a test adds (POST …/control/runs);
//   /r2/<app>/admin/v1/…      revision 3, the app `<app>` of DESCRIPTIONS: who it is, what it
//                             serves, its workflows and their events (GET …/app), the filters
//                             of the runs and their facets; its OpenAPI at /r2/<app>/docs-json;
//                             and the tables of the shop (`tables`, revision 6), whose rows
//                             it answers writes of without keeping them.
// Each prefix keeps a journal of what it was asked (GET <prefix>/control/requests), which
// POST <prefix>/control/reset clears with the added runs. GET /health says it is up.
// Run with `node fixtures/fake-admin-api.ts` (Node 26 strips the types); E2E_ADMIN_PORT sets the
// port.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import {
  ACTIVE_STATUSES,
  ADMIN_KEY,
  type FakeRun,
  type FakeStep,
  liveRun,
  NOW,
  orderId,
  RUN_STATUSES,
  type RunStatus,
  RUNS,
  SYNC,
  WORKFLOWS,
} from "#fixtures/data";
import { ADMIN_PORT, type Journal } from "#fixtures/servers";

const MAX_RUNS = 100;
const MAX_STEPS = 2000;
const RECENT_HOURS = 24;
const OVERDUE_SECONDS = 5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString());

/** A refusal, as Nest writes it. No parameter property: Node only strips types, it does not transform. */
class Refusal extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
const notFound = (method: string, path: string) => new Refusal(404, `Cannot ${method} ${path}`);

/** What each prefix was asked, and the runs added to each live scope. */
const journals = new Map<string, Journal[]>();
const added = new Map<string, FakeRun[]>();

function journalOf(prefix: string) {
  let journal = journals.get(prefix);
  if (!journal) {
    journal = [];
    journals.set(prefix, journal);
  }
  return journal;
}

function runsOf(prefix: string): readonly FakeRun[] {
  const extra = added.get(prefix);
  return extra ? [...extra.toReversed(), ...RUNS] : RUNS;
}

const role = (key: string, kind: string) => {
  if (key.startsWith("undo:")) {
    return "undo";
  }
  if (kind === "sleep" || kind === "wait") {
    return kind;
  }
  return /(?:^|\.)emit:.+#\d+$/.test(key) ? "emit" : "step";
};

function summary(run: FakeRun) {
  return {
    id: run.id,
    workflow: run.workflow,
    version: run.version,
    status: run.status,
    createdAt: iso(run.createdAt),
    finishedAt: iso(run.finishedAt),
    wakeAt: iso(run.wakeAt),
  };
}

function stepSummary(step: FakeStep, revision: number) {
  return {
    key: step.key,
    kind: step.kind,
    ...(revision >= 1 && { role: role(step.key, step.kind) }),
    status: step.status,
    attempts: step.attempts,
    wakeAt: iso(step.wakeAt),
    startedAt: iso(step.startedAt),
    finishedAt: iso(step.finishedAt),
    // The engine cuts the message at 300 characters: the step itself holds it whole.
    error: step.error ? { name: step.error.name, message: step.error.message.slice(0, 300) } : null,
  };
}

function workflows(runs: readonly FakeRun[], revision: number, query: URLSearchParams) {
  const counts = revision >= 1 ? (query.get("counts") ?? "all") : "all";
  if (counts !== "all" && counts !== "active") {
    throw new Refusal(400, 'counts: Invalid option: expected one of "all"|"active"');
  }
  return {
    workflows: WORKFLOWS.toSorted((a, b) => (a.slug < b.slug ? -1 : 1)).map((workflow) => {
      const own = runs.filter((item) => item.workflow === workflow.slug);
      const byStatus: Partial<Record<RunStatus, number>> = {};
      for (const item of own) {
        if (counts === "all" || ACTIVE_STATUSES.includes(item.status)) {
          byStatus[item.status] = (byStatus[item.status] ?? 0) + 1;
        }
      }
      const since = NOW - RECENT_HOURS * 3_600_000;
      const last = own.reduce<number | null>(
        (latest, item) => (latest === null || item.createdAt > latest ? item.createdAt : latest),
        null,
      );
      return {
        slug: workflow.slug,
        name: workflow.name,
        enabled: workflow.enabled,
        currentVersion: workflow.currentVersion,
        versions: workflow.versions.map((version) => ({
          ...version,
          createdAt: iso(version.createdAt),
        })),
        runs: byStatus,
        ...(revision >= 1 && {
          counts,
          recent: {
            hours: RECENT_HOURS,
            since: iso(since),
            runs: own.filter((item) => item.createdAt >= since).length,
            failed: own.filter(
              (item) =>
                item.status === "failed" && item.finishedAt !== null && item.finishedAt >= since,
            ).length,
          },
          lastRunAt: iso(last),
        }),
        ...(revision >= 2 && {
          lastFailedAt: iso(
            own
              .filter((item) => item.status === "failed" && item.finishedAt !== null)
              .reduce<number | null>(
                (latest, item) =>
                  latest === null || item.finishedAt! > latest ? item.finishedAt : latest,
                null,
              ),
          ),
        }),
      };
    }),
  };
}

function engine(runs: readonly FakeRun[], revision: number) {
  const running = runs.filter((item) => item.status === "running");
  const overdue = runs.filter(
    (item) =>
      (item.status === "pending" || item.status === "sleeping" || item.status === "waiting") &&
      item.wakeAt !== null &&
      item.wakeAt < NOW - OVERDUE_SECONDS * 1000,
  );
  const workers = new Map<string, number>();
  for (const item of running) {
    if (item.leaseOwner !== null) {
      // A lease is `<worker>:<claim>`: the worker is what comes before the last colon.
      const worker = item.leaseOwner.replace(/:[^:]*$/, "");
      workers.set(worker, (workers.get(worker) ?? 0) + 1);
    }
  }
  const oldest = (dates: number[]) => (dates.length ? iso(Math.min(...dates)) : null);
  return {
    now: iso(NOW),
    outbox: { pending: 2, oldest: iso(NOW - 1200) },
    overdue: {
      seconds: OVERDUE_SECONDS,
      runs: overdue.length,
      oldest: oldest(overdue.map((item) => item.wakeAt ?? NOW)),
      ...(revision >= 2 && {
        workflows: [...new Set(overdue.map((item) => item.workflow))].toSorted().map((slug) => {
          const late = overdue.filter((item) => item.workflow === slug);
          return {
            slug,
            runs: late.length,
            oldest: oldest(late.map((item) => item.wakeAt ?? NOW)),
          };
        }),
      }),
    },
    leases: {
      running: running.length,
      expired: running.filter((item) => item.leaseUntil !== null && item.leaseUntil <= NOW).length,
    },
    workers: [...workers]
      .map(([worker, count]) => ({ worker, running: count }))
      .toSorted((a, b) => b.running - a.running || (a.worker < b.worker ? -1 : 1)),
    openWaits: runs
      .flatMap((item) => item.steps)
      .filter((item) => item.kind === "wait" && item.status === "pending").length,
  };
}

/** Several values of a parameter, with commas (revision 3), or one; none when it is not there. */
function listOf(query: URLSearchParams, name: string, revision: number) {
  const value = query.get(name);
  if (value === null) {
    return null;
  }
  const parts = revision >= 3 ? value.split(",") : [value];
  if (parts.some((part) => part === "")) {
    throw new Refusal(400, `${name}: One value, or several with commas`);
  }
  return parts;
}

/** How long a run lasted, or lasts so far. */
const durationOf = (run: FakeRun) => (run.finishedAt ?? NOW) - run.createdAt;

/**
 * The conditions of a filter of runs, as packages/workflow's admin reads them: before revision 3,
 * one workflow and one status only, the rest of the query unread.
 */
function conditionsOf(query: URLSearchParams, revision: number) {
  const workflows = listOf(query, "workflow", revision);
  const statuses = listOf(query, "status", revision);
  for (const status of statuses ?? []) {
    if (!(RUN_STATUSES as readonly string[]).includes(status)) {
      throw new Refusal(400, `status: Invalid option: expected one of ${RUN_STATUSES.join("|")}`);
    }
  }
  const at = (name: string) => {
    const value = revision >= 3 ? query.get(name) : null;
    if (value === null) {
      return null;
    }
    const time = Date.parse(value);
    if (Number.isNaN(time)) {
      throw new Refusal(400, `${name}: Invalid ISO datetime`);
    }
    return time;
  };
  const number = (name: string) => {
    const value = revision >= 3 ? query.get(name) : null;
    if (value === null) {
      return null;
    }
    if (!/^\d+$/.test(value)) {
      throw new Refusal(400, `${name}: Expected a number`);
    }
    return Number(value);
  };
  const text = (name: string) =>
    revision >= 3 ? (query.get(name)?.toLocaleLowerCase("fr") ?? null) : null;
  const filter = {
    workflows,
    statuses,
    version: number("version"),
    from: at("from"),
    to: at("to"),
    minDuration: number("minDuration"),
    maxDuration: number("maxDuration"),
    error: text("error"),
    step: revision >= 3 ? query.get("step") : null,
    input: text("input"),
  };
  /** Whether a run is kept, all conditions but those of the dimension a facet counts by. */
  return (run: FakeRun, but?: "workflow" | "status" | "version") =>
    (filter.workflows === null || but === "workflow" || filter.workflows.includes(run.workflow)) &&
    (filter.statuses === null || but === "status" || filter.statuses.includes(run.status)) &&
    (filter.version === null || but === "version" || run.version === filter.version) &&
    (filter.from === null || run.createdAt >= filter.from) &&
    (filter.to === null || run.createdAt < filter.to) &&
    (filter.minDuration === null || durationOf(run) >= filter.minDuration) &&
    (filter.maxDuration === null || durationOf(run) <= filter.maxDuration) &&
    (filter.error === null ||
      JSON.stringify(run.error ?? null)
        .toLocaleLowerCase("fr")
        .includes(filter.error)) &&
    (filter.input === null ||
      JSON.stringify(run.input).toLocaleLowerCase("fr").includes(filter.input)) &&
    (filter.step === null || run.steps.some((step) => step.key === filter.step));
}

/** The runs, the most recent first, a page at a time, as packages/workflow's admin reads them. */
function listRuns(runs: readonly FakeRun[], query: URLSearchParams, revision: number) {
  const keeps = conditionsOf(query, revision);
  const sort = revision >= 3 ? (query.get("sort") ?? "createdAt") : "createdAt";
  const order = revision >= 3 ? (query.get("order") ?? "desc") : "desc";
  const after = query.get("after");
  const limitText = query.get("limit");
  const limit = limitText === null ? 50 : Number(limitText);
  if (!["createdAt", "duration"].includes(sort) || !["asc", "desc"].includes(order)) {
    throw new Refusal(400, "sort, order: Invalid option");
  }
  if (after !== null && !UUID.test(after)) {
    throw new Refusal(400, "after: Invalid UUID");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RUNS) {
    throw new Refusal(400, `limit: from 1 to ${MAX_RUNS}`);
  }
  const value = (run: FakeRun) => (sort === "duration" ? durationOf(run) : run.createdAt);
  const sign = order === "desc" ? -1 : 1;
  const compare = (a: FakeRun, b: FakeRun) =>
    sign * (value(a) - value(b)) || sign * (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  // The fixtures come the most recent first: only another order sorts them again.
  let list = runs.filter((run) => keeps(run));
  if (sort !== "createdAt" || order !== "desc") {
    list = list.toSorted(compare);
  }
  if (after !== null) {
    // From where the run of the cursor is; a cursor that names no run gives nothing, as in SQL.
    const cursor = runs.find((item) => item.id === after);
    list = cursor ? list.filter((item) => compare(item, cursor) > 0) : [];
  }
  const page = list.slice(0, limit);
  return { runs: page.map(summary), next: list.length > limit ? page.at(-1)!.id : null };
}

/** Revision 3: how many runs a filter keeps, by status, workflow and version. */
function facets(runs: readonly FakeRun[], query: URLSearchParams) {
  const keeps = conditionsOf(query, 3);
  const count = (but: "workflow" | "status" | "version", of: (run: FakeRun) => string) => {
    const counts: Record<string, number> = {};
    for (const run of runs) {
      if (keeps(run, but)) {
        counts[of(run)] = (counts[of(run)] ?? 0) + 1;
      }
    }
    return counts;
  };
  return {
    status: count("status", (run) => run.status),
    workflow: count("workflow", (run) => run.workflow),
    version: count("version", (run) => String(run.version)),
  };
}

function readRun(run: FakeRun, revision: number) {
  return {
    ...summary(run),
    input: run.input,
    output: run.output,
    error: run.error,
    leaseUntil: iso(run.leaseUntil),
    ...(revision >= 1 && {
      leaseOwner: run.leaseOwner,
      idempotencyKey: run.idempotencyKey,
      trigger: run.trigger && { ...run.trigger, at: iso(run.trigger.at) },
      now: iso(NOW),
    }),
    steps: run.steps.slice(0, MAX_STEPS).map((step) => stepSummary(step, revision)),
    truncated: run.truncated || run.steps.length > MAX_STEPS,
  };
}

function readStep(step: FakeStep, revision: number) {
  return {
    key: step.key,
    kind: step.kind,
    ...(revision >= 1 && { role: role(step.key, step.kind) }),
    status: step.status,
    attempts: step.attempts,
    input: step.input,
    output: step.output,
    error: step.error,
    wakeAt: iso(step.wakeAt),
    startedAt: iso(step.startedAt),
    finishedAt: iso(step.finishedAt),
    event: step.event,
    match: step.match,
    matchedOccurrenceId: step.matchedOccurrenceId,
  };
}

type Trigger = { type: string; method?: string; path?: string; event?: string };

/** The module of the definition each workflow is filed in; the others sit at the root. */
const MODULES: Record<string, string> = {
  "create-order": "orders",
  "fulfill-order": "orders",
  "pay-order": "orders",
  "send-invoice": "orders",
  "refund-order": "orders",
  "ship-order": "orders/shipping",
  "label-order": "orders/shipping",
};

const described = (
  slug: string,
  name: string,
  inRequest: boolean,
  versions: { version: number; trigger: Trigger; emits?: string[]; waits?: string[] }[],
  description: string | null = null,
) => ({
  slug,
  name,
  version: versions.at(-1)!.version,
  description,
  module: MODULES[slug] ?? null,
  inRequest,
  versions: versions.map((item) => ({ emits: [], waits: [], ...item })),
});

/** A column of a table, as revision 6 describes it. */
const column = (name: string, type: string, primaryKey = false) => ({
  name,
  type,
  notNull: primaryKey,
  hasDefault: primaryKey,
  primaryKey,
});

/**
 * The tables of the shop (revision 6): an order points at its product, a category at its parent.
 * A long name and a long value test what a narrow column cuts.
 */
const TABLES = {
  writes: true,
  tables: [
    {
      name: "categories",
      columns: [
        column("id", "uuid", true),
        column("label", "text"),
        column("parent_id", "uuid"),
        column("description_for_the_catalogue_of_the_shop", "text"),
      ],
      primaryKey: ["id"],
      foreignKeys: [{ columns: ["parent_id"], table: "categories", foreignColumns: ["id"] }],
    },
    {
      name: "orders",
      columns: [
        column("id", "uuid", true),
        column("product_id", "uuid"),
        column("quantity", "integer"),
        column("status", "text"),
        column("details", "jsonb"),
        column("created_at", "timestamp with time zone"),
      ],
      primaryKey: ["id"],
      foreignKeys: [{ columns: ["product_id"], table: "products", foreignColumns: ["id"] }],
    },
    {
      name: "products",
      columns: [column("id", "uuid", true), column("name", "text"), column("stock", "integer")],
      primaryKey: ["id"],
      foreignKeys: [],
    },
  ],
};

const PRODUCTS = [
  "019e4b20-7c13-7d4a-8e52-1f6a3c9d0b48",
  "019e4b20-7c14-7108-a3f9-6b2d5e8c0a17",
  "019e4b20-7c15-7b6e-9d01-3c8f2a5e7d64",
];

/** The rows of each table: 120 orders, three pages of 50. */
const ROWS: Record<string, Record<string, unknown>[]> = {
  categories: [
    {
      id: "019e4b20-0000-7000-8000-000000000001",
      label: "Maison",
      parent_id: null,
      description_for_the_catalogue_of_the_shop:
        "Tout ce qui se range, se pose, s'accroche ou s'allume dans une maison, du salon au jardin.",
    },
  ],
  orders: Array.from({ length: 120 }, (_, index) => ({
    id: orderId(index),
    product_id: PRODUCTS[index % PRODUCTS.length],
    quantity: (index % 4) + 1,
    status: index % 7 === 0 ? null : ["pending", "paid", "shipped"][index % 3],
    details: { gift: index % 2 === 0, note: "Laisser le colis chez la gardienne de l'immeuble" },
    created_at: new Date(NOW - index * 60_000).toISOString(),
  })),
  products: PRODUCTS.map((id, index) => ({
    id,
    name: ["Lampe de bureau", "Tapis de laine", "Théière en fonte"][index],
    stock: index * 12,
  })),
};

/** The new rows, numbered: each has an id of its own, never one of the fixed rows. */
let numbered = 0;

/**
 * A write of rows, as revision 6 answers it (POST, PATCH or DELETE /admin/v1/tables/:table/rows),
 * with its status. The fixed rows stay as they are, since every test of the run reads them: a row
 * added is answered and not kept, a change answered on a copy, a deletion counted. Each row is
 * named by its id.
 */
function writeRows(method: string, table: string, body: unknown): [number, unknown] {
  const all = ROWS[table];
  const declared = TABLES.tables.find((item) => item.name === table);
  if (!all || !declared) {
    throw new Refusal(404, `No table ${table} in the code of the project`);
  }
  const {
    values = {},
    key,
    keys = [],
  } = (body ?? {}) as {
    values?: Record<string, unknown>;
    key?: Record<string, unknown>;
    keys?: Record<string, unknown>[];
  };
  const names = declared.columns.map((column) => column.name);
  const unknown = Object.keys(values).find((name) => !names.includes(name));
  if (unknown !== undefined) {
    // As Postgres says it, which the project relays.
    throw new Refusal(400, `column "${unknown}" of relation "${table}" does not exist`);
  }
  const find = (wanted: Record<string, unknown> | undefined) =>
    all.find((row) => row.id === wanted?.id);
  if (method === "POST") {
    numbered += 1;
    const id = `01a1d2b6-4f0e-7c19-a8d3-${String(numbered).padStart(12, "0")}`;
    const empty = Object.fromEntries(names.map((name) => [name, null]));
    return [201, { row: { ...empty, id, ...values } }];
  }
  if (method === "PATCH") {
    const row = find(key);
    if (!row) {
      throw new Refusal(404, `No row of ${table} has this key`);
    }
    return [200, { row: { ...row, ...values } }];
  }
  return [200, { deleted: keys.filter((item) => find(item) !== undefined).length }];
}

/** The JSON body of a request, or undefined when it has none. */
async function bodyOf(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text === "") {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Refusal(400, "The body is not JSON");
  }
}

/** A page of the rows of a table, as revision 6 answers: no sort, no filter here. */
function rowsOf(table: string, query: URLSearchParams) {
  const all = ROWS[table];
  if (!all) {
    throw new Refusal(404, `No table ${table} in the code of the project`);
  }
  const limit = Number(query.get("limit") ?? 50);
  const offset = Number(query.get("offset") ?? 0);
  return { rows: all.slice(offset, offset + limit), total: all.length };
}

/**
 * What each app of the shop says of itself (GET /admin/v1/app, from revision 2): the chain of an
 * order, from its creation over HTTP to its label, across two APIs.
 */
const DESCRIPTIONS: Record<string, unknown> = {
  api: {
    id: "api",
    port: 3000,
    serves: { root: true, modules: ["orders"] },
    workflows: [
      described(
        "create-order",
        "Créer une commande",
        true,
        [
          {
            version: 1,
            trigger: { type: "http", method: "POST", path: "/orders" },
            emits: ["order.created"],
          },
        ],
        [
          "Réserve le **stock** du produit, crée la commande, puis émet `order.created` : sa préparation commence.",
          "",
          "- Refuse une quantité nulle",
          "- Répond la commande créée",
        ].join("\n"),
      ),
      described("fulfill-order", "Préparer la commande", false, [
        { version: 1, trigger: { type: "event", event: "order.created" } },
        { version: 2, trigger: { type: "event", event: "order.created" } },
      ]),
      described("pay-order", "Payer une commande", true, [
        {
          version: 1,
          trigger: { type: "http", method: "POST", path: "/orders/{id}/pay" },
          emits: ["order.paid"],
        },
      ]),
      described("send-invoice", "Envoyer la facture", false, [
        { version: 1, trigger: { type: "event", event: "order.delivered" } },
      ]),
      described("refund-order", "Rembourser une commande", false, [
        { version: 1, trigger: { type: "event", event: "order.cancelled" } },
      ]),
      described("nightly-report", "Rapport du soir", false, [
        { version: 1, trigger: { type: "cron" } },
      ]),
      described(
        SYNC,
        "Synchroniser le stock avec le système de gestion de l'entrepôt régional du Nord-Est",
        false,
        [{ version: 3, trigger: { type: "cron" } }],
      ),
    ],
    events: [
      { name: "order.created", label: "Une commande est créée" },
      { name: "order.paid", label: "Une commande est payée" },
    ],
  },
  shipping: {
    id: "shipping",
    port: 3001,
    serves: { root: false, modules: ["orders/shipping"] },
    workflows: [
      described(
        "ship-order",
        "Expédier la commande",
        false,
        [
          {
            version: 1,
            trigger: { type: "event", event: "order.paid" },
            emits: ["shipment.requested"],
            waits: ["order.delivered"],
          },
        ],
        "Expédie la commande une fois **payée**, puis attend `order.delivered` pour se terminer.",
      ),
      described("label-order", "Étiqueter le colis", false, [
        {
          version: 1,
          trigger: { type: "event", event: "shipment.requested" },
          emits: ["order.labelled"],
        },
      ]),
    ],
    events: [{ name: "shipment.requested", label: null }],
  },
};

/**
 * The OpenAPI an app serves at /docs-json from revision 2, as a generated API does: its routes run
 * in a request, what they take and give, the health check, and the admin API, tagged apart.
 */
function openApiOf(app: string) {
  const routes: Record<string, unknown> = {
    "/health": {
      get: { operationId: "checkHealth", responses: { "200": { description: "" } } },
    },
    "/admin/v1/meta": {
      get: { operationId: "readMeta", tags: ["admin"], responses: { "200": { description: "" } } },
    },
  };
  if (app === "api") {
    routes["/orders"] = {
      post: {
        operationId: "createOrder",
        tags: ["orders"],
        summary: "Créer une commande",
        description:
          "Réserve le **stock** du produit, crée la commande, puis émet `order.created`.",
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/CreateOrderBody" } },
          },
        },
        responses: {
          "201": {
            description: "",
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/CreateOrderResponse" } },
            },
          },
          "400": { description: "An input that is not valid" },
          "409": { description: "Le stock ne suffit pas" },
        },
      },
    };
    routes["/orders/{id}/pay"] = {
      post: {
        operationId: "payOrder",
        tags: ["orders"],
        summary: "Payer une commande",
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { method: { type: "string", enum: ["card", "transfer"] } },
                required: ["method"],
              },
            },
          },
        },
        responses: {
          "200": {
            description: "",
            content: {
              "application/json": {
                schema: { type: "object", properties: { paid: { type: "boolean" } } },
              },
            },
          },
          "404": { description: "Not Found" },
        },
      },
    };
  }
  return {
    openapi: "3.0.0",
    info: { title: "API", version: "1.0.0" },
    paths: routes,
    components: {
      schemas: {
        CreateOrderBody: {
          type: "object",
          properties: {
            product_id: { type: "string", format: "uuid", description: "Le produit commandé" },
            quantity: { type: "integer", minimum: 1 },
            note: { type: "string", maxLength: 500 },
          },
          required: ["product_id", "quantity"],
        },
        CreateOrderResponse: {
          type: "object",
          properties: {
            order: {
              type: "object",
              properties: {
                id: { type: "string", format: "uuid" },
                status: { type: "string", enum: ["pending", "confirmed"] },
              },
            },
          },
        },
      },
    },
  };
}

/** Answers a GET under /admin/v1, `path` its segments, still encoded. */
function admin(request: IncomingMessage, path: string[], query: URLSearchParams, prefix: string) {
  const app = prefix.startsWith("r2/") ? prefix.slice("r2/".length) : undefined;
  // An app of the Flux serves the latest revision: 3, its filters of the runs and their facets.
  const revision = app !== undefined ? 3 : prefix === "old" ? 0 : 1;
  const runs = runsOf(prefix);
  const method = request.method ?? "GET";
  const route = `/admin/v1/${path.join("/")}`;
  let parts: string[];
  try {
    parts = path.map((segment) => decodeURIComponent(segment));
  } catch {
    throw new Refusal(400, "A segment of the path does not decode");
  }
  // Route first, then the key: Nest matches the route before its guard runs.
  const known =
    method === "GET" &&
    ((parts.length === 1 && ["workflows", "runs"].includes(parts[0]!)) ||
      (revision >= 1 && parts.length === 1 && ["meta", "engine"].includes(parts[0]!)) ||
      (revision >= 2 && parts.length === 1 && parts[0] === "app") ||
      (app !== undefined &&
        parts[0] === "tables" &&
        (parts.length === 1 || (parts.length === 3 && parts[2] === "rows"))) ||
      (parts[0] === "runs" &&
        (parts.length === 2 || (parts.length === 4 && parts[2] === "steps"))));
  if (!known) {
    throw notFound(method, route);
  }
  if (request.headers.authorization !== `Bearer ${ADMIN_KEY}`) {
    throw new Refusal(401, "A key of the admin API is expected");
  }
  const [what, id, , key] = parts;
  if (what === "meta") {
    return {
      api: "admin",
      version: 1,
      revision,
      features: [
        "meta",
        "workflows.counts",
        "runs.detail",
        "engine",
        ...(revision >= 2
          ? ["meta.app", "app", "workflows.lastFailedAt", "engine.overdue.workflows"]
          : []),
        ...(revision >= 3 ? ["runs.filters", "runs.facets"] : []),
        // The tables of revision 6, without what revisions 4 and 5 add: the console asks a
        // project by its features.
        ...(app !== undefined ? ["tables"] : []),
      ],
      limits: { runs: MAX_RUNS, steps: MAX_STEPS },
      now: iso(NOW),
      ...(app !== undefined && { app: { id: app } }),
    };
  }
  if (what === "app") {
    const description = DESCRIPTIONS[app ?? ""];
    if (!description) {
      throw new Refusal(404, "No description of this app");
    }
    return description;
  }
  if (what === "engine") {
    return engine(runs, revision);
  }
  if (what === "tables") {
    return id === undefined ? TABLES : rowsOf(id, query);
  }
  if (what === "workflows") {
    return workflows(runs, revision, query);
  }
  if (id === undefined) {
    return listRuns(runs, query, revision);
  }
  // Revision 3 serves runs/facets before runs/:id. Before it, or under it (runs/facets/steps/…),
  // `facets` is the id of a run, which is not a UUID.
  if (revision >= 3 && parts.length === 2 && id === "facets") {
    return facets(runs, query);
  }
  if (!UUID.test(id)) {
    throw new Refusal(400, "id: Invalid UUID");
  }
  const run = runs.find((item) => item.id === id);
  if (!run) {
    throw new Refusal(404, "No such run");
  }
  if (key === undefined) {
    return readRun(run, revision);
  }
  const step = run.steps.find((item) => item.key === key);
  if (!step) {
    throw new Refusal(404, "No such step in this run");
  }
  return readStep(step, revision);
}

/** Answers a write under /admin/v1, `path` its segments, still encoded: of rows, in an app alone. */
function written(
  request: IncomingMessage,
  path: string[],
  prefix: string,
  body: unknown,
): [number, unknown] {
  const method = request.method ?? "POST";
  const route = `/admin/v1/${path.join("/")}`;
  let parts: string[];
  try {
    parts = path.map((segment) => decodeURIComponent(segment));
  } catch {
    throw new Refusal(400, "A segment of the path does not decode");
  }
  if (
    !prefix.startsWith("r2/") ||
    parts.length !== 3 ||
    parts[0] !== "tables" ||
    parts[2] !== "rows"
  ) {
    throw notFound(method, route);
  }
  if (request.headers.authorization !== `Bearer ${ADMIN_KEY}`) {
    throw new Refusal(401, "A key of the admin API is expected");
  }
  return writeRows(method, parts[1]!, body);
}

/** The requests of a test to the fake itself, under <prefix>/control. */
function control(request: IncomingMessage, action: string | undefined, prefix: string) {
  const method = request.method ?? "GET";
  if (method === "GET" && action === "requests") {
    return { requests: journalOf(prefix) };
  }
  if (method === "POST" && action === "reset") {
    journals.delete(prefix);
    added.delete(prefix);
    return { reset: prefix };
  }
  if (method === "POST" && action === "runs" && prefix.startsWith("live/")) {
    const list = added.get(prefix) ?? [];
    // 29 at most: the 30th would start at NOW, which the page takes for the present.
    if (list.length >= 29) {
      throw new Refusal(409, "29 runs added already: reset the scope first");
    }
    const run = liveRun(list.length + 1);
    added.set(prefix, [...list, run]);
    return summary(run);
  }
  throw notFound(method, `/${prefix}/control/${action ?? ""}`);
}

function send(response: ServerResponse, status: number, body: unknown) {
  response
    .writeHead(status, { "content-type": "application/json; charset=utf-8" })
    .end(JSON.stringify(body));
}

const WRITES = ["POST", "PATCH", "DELETE"];

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://fake");
  // Split before decoding: a step key may hold an encoded slash.
  const segments = url.pathname.split("/").slice(1);
  const [mode, ...rest] = segments;
  const method = request.method ?? "GET";
  try {
    if (url.pathname === "/health") {
      return send(response, 200, { status: "ok" });
    }
    if (mode === "garbage") {
      // What answers at an address that is not a project: a page, with a 200.
      return response
        .writeHead(200, { "content-type": "text/html; charset=utf-8" })
        .end("<!doctype html><title>Boutique</title><h1>Bienvenue dans la boutique</h1>");
    }
    let prefix: string;
    let path: string[];
    if (mode === "ok" || mode === "old" || mode === "closed") {
      prefix = mode;
      path = rest;
    } else if ((mode === "live" || mode === "r2") && rest[0]) {
      prefix = `${mode}/${rest[0]}`;
      path = rest.slice(1);
    } else {
      throw notFound(method, url.pathname);
    }
    if (path[0] === "control") {
      return send(response, 200, control(request, path[1], prefix));
    }
    // Its OpenAPI, public: an API serves it from revision 2.
    if (path.length === 1 && path[0] === "docs-json" && prefix.startsWith("r2/")) {
      return send(response, 200, openApiOf(prefix.slice("r2/".length)));
    }
    if (path[0] !== "admin" || path[1] !== "v1") {
      throw notFound(method, url.pathname);
    }
    const write = WRITES.includes(method);
    const body = write ? await bodyOf(request) : undefined;
    journalOf(prefix).push({
      method,
      path: path.slice(2).join("/"),
      query: Object.fromEntries(url.searchParams),
      authorized: request.headers.authorization === `Bearer ${ADMIN_KEY}`,
      ...(body !== undefined && { body }),
    });
    if (mode === "closed") {
      // No ADMIN_API_KEY: the admin API of the project answers as if it did not exist.
      throw notFound(method, `/${path.join("/")}`);
    }
    if (write) {
      const [status, answer] = written(request, path.slice(2), prefix, body);
      return send(response, status, answer);
    }
    return send(response, 200, admin(request, path.slice(2), url.searchParams, prefix));
  } catch (error) {
    if (error instanceof Refusal) {
      return send(response, error.status, { statusCode: error.status, message: error.message });
    }
    console.error(error);
    return send(response, 500, { statusCode: 500, message: "Internal server error" });
  }
});

server.listen(ADMIN_PORT, "127.0.0.1", () => {
  console.log(`Fake admin API of the e2e on http://127.0.0.1:${ADMIN_PORT} (${RUNS.length} runs)`);
});
