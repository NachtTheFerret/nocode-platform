// A fake admin API for the e2e: version 1 as a generated project serves it, over the fixed runs
// of #fixtures/data. One server, one mode per path prefix, so that each environment of the e2e
// points at the answer it needs:
//   /ok/admin/v1/…            revision 1, every run;
//   /old/admin/v1/…           revision 0: no meta, no engine, every run counted, fewer fields;
//   /closed/admin/v1/…        no ADMIN_API_KEY on the project: 404 to everything;
//   /garbage/…                a web page where the admin API should be: 200, not JSON;
//   /live/<scope>/admin/v1/…  revision 1, plus the runs a test adds (POST …/control/runs);
//   /r2/<app>/admin/v1/…      revision 2, the app `<app>` of DESCRIPTIONS: who it is, what it
//                             serves, its workflows and their events (GET …/app).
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
  RUN_STATUSES,
  type RunStatus,
  RUNS,
  SYNC,
  WORKFLOWS,
} from "#fixtures/data";
import { ADMIN_PORT } from "#fixtures/servers";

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

interface Journal {
  method: string;
  /** The path under /admin/v1, still encoded as it came. */
  path: string;
  query: Record<string, string>;
  authorized: boolean;
}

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

function engine(runs: readonly FakeRun[], revision = 1) {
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

/** The runs, the most recent first, a page at a time, as packages/workflow's admin reads them. */
function listRuns(runs: readonly FakeRun[], query: URLSearchParams) {
  const workflow = query.get("workflow");
  const status = query.get("status");
  const after = query.get("after");
  const limitText = query.get("limit");
  const limit = limitText === null ? 50 : Number(limitText);
  if (status !== null && !(RUN_STATUSES as readonly string[]).includes(status)) {
    throw new Refusal(400, `status: Invalid option: expected one of ${RUN_STATUSES.join("|")}`);
  }
  if (after !== null && !UUID.test(after)) {
    throw new Refusal(400, "after: Invalid UUID");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RUNS) {
    throw new Refusal(400, `limit: from 1 to ${MAX_RUNS}`);
  }
  let list = runs.filter(
    (item) =>
      (workflow === null || item.workflow === workflow) &&
      (status === null || item.status === status),
  );
  if (after !== null) {
    // From where the run of the cursor is; a cursor that names no run gives nothing, as in SQL.
    const cursor = runs.find((item) => item.id === after);
    list = cursor
      ? list.filter(
          (item) =>
            item.createdAt < cursor.createdAt ||
            (item.createdAt === cursor.createdAt && item.id < cursor.id),
        )
      : [];
  }
  const page = list.slice(0, limit);
  return { runs: page.map(summary), next: list.length > limit ? page.at(-1)!.id : null };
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

/**
 * What each app of the shop says of itself at revision 2 (GET /admin/v1/app): the chain of an
 * order, from its creation over HTTP to its label, across two APIs.
 */
export const DESCRIPTIONS: Record<string, unknown> = {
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
 * The OpenAPI an app of revision 2 serves at /docs-json, as a generated API does: its routes run
 * in a request, what they take and give, the health check, and the admin API, tagged apart.
 */
export function openApiOf(app: string) {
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
  const revision = app !== undefined ? 2 : prefix === "old" ? 0 : 1;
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
  if (what === "workflows") {
    return workflows(runs, revision, query);
  }
  if (id === undefined) {
    return listRuns(runs, query);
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

const server = createServer((request, response) => {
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
    // Its OpenAPI, public: an API of revision 2 serves it.
    if (path.length === 1 && path[0] === "docs-json" && prefix.startsWith("r2/")) {
      return send(response, 200, openApiOf(prefix.slice("r2/".length)));
    }
    if (path[0] !== "admin" || path[1] !== "v1") {
      throw notFound(method, url.pathname);
    }
    journalOf(prefix).push({
      method,
      path: path.slice(2).join("/"),
      query: Object.fromEntries(url.searchParams),
      authorized: request.headers.authorization === `Bearer ${ADMIN_KEY}`,
    });
    if (mode === "closed") {
      // No ADMIN_API_KEY: the admin API of the project answers as if it did not exist.
      throw notFound(method, `/${path.join("/")}`);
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
