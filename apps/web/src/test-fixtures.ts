import type { EnvironmentState } from "@repo/schemas";

import type {
  AdminEngine,
  AdminMeta,
  AdminRows,
  AdminRun,
  AdminRuns,
  AdminStep,
  AdminTables,
  AdminWorkflows,
  ApplicationRoutes,
  EnvironmentHealth,
  Project,
  Repository,
} from "#src/api/generated/api.schemas";

// What the tests of the pages make the API answer: a project with two environments, and the runs
// of one of them, as a project of revision 1 of the admin API gives them.

export const PROJECT = "0198f0b2-0000-7000-8000-000000000001";
export const LOCAL = "0198f0b2-0000-7000-8000-000000000002";
export const PRODUCTION = "0198f0b2-0000-7000-8000-000000000003";
export const RUN = "0198f0b2-0000-7000-8000-000000000004";
export const OTHER_RUN = "0198f0b2-0000-7000-8000-000000000005";
/** The API of the project, deployed in both environments. */
export const MAIN_API = "0198f0b2-0000-7000-8000-000000000006";

export const project: Project = {
  id: PROJECT,
  slug: "boutique",
  name: "Boutique",
  icon: null,
  color: null,
  description: "",
  tags: [],
  group: null,
  createdAt: "2026-11-10T09:00:00.000Z",
  applications: [
    {
      id: MAIN_API,
      slug: "api",
      name: "API principale",
      type: "api",
      group: null,
      missingSince: null,
      upcoming: false,
    },
  ],
  environments: [
    {
      id: LOCAL,
      slug: "local",
      name: "Local",
      icon: null,
      color: null,
      branch: null,
      protected: false,
      deployedByTool: false,
      readByBrowser: false,
      createdAt: "2026-11-10T09:00:00.000Z",
      deployments: [
        {
          applicationId: MAIN_API,
          url: "http://localhost:3000",
          keySetAt: "2026-11-10T09:00:00.000Z",
        },
      ],
    },
    {
      id: PRODUCTION,
      slug: "production",
      name: "Production",
      icon: null,
      color: null,
      branch: null,
      protected: false,
      deployedByTool: false,
      readByBrowser: false,
      createdAt: "2026-11-10T09:01:00.000Z",
      deployments: [
        {
          applicationId: MAIN_API,
          url: "https://api.boutique.example",
          keySetAt: "2026-11-10T09:01:00.000Z",
        },
      ],
    },
  ],
};

/** An environment that answers, as a project of revision 1 counts its runs. */
export const up: Extract<EnvironmentState, { state: "up" }> = {
  state: "up",
  runs: { running: 2, waiting: 1 },
  counts: "active",
  recent: { hours: 24, runs: 30, failed: 3 },
  workflows: 2,
  revision: 1,
};

export const meta: AdminMeta = {
  api: "admin",
  version: 1,
  revision: 1,
  features: ["meta", "workflows.counts", "runs.detail", "engine"],
  limits: { runs: 100, steps: 2000 },
  now: "2026-11-10T12:00:00.000Z",
};

/** Revision 6: the tables of the shop, an order pointing at its product. */
export const tables: AdminTables = {
  writes: true,
  tables: [
    {
      name: "orders",
      columns: [
        { name: "id", type: "uuid", notNull: true, hasDefault: true, primaryKey: true },
        { name: "product_id", type: "uuid", notNull: true, hasDefault: false, primaryKey: false },
        { name: "quantity", type: "integer", notNull: true, hasDefault: false, primaryKey: false },
        { name: "status", type: "text", notNull: false, hasDefault: false, primaryKey: false },
        {
          name: "created_at",
          type: "timestamp with time zone",
          notNull: true,
          hasDefault: true,
          primaryKey: false,
        },
      ],
      primaryKey: ["id"],
      foreignKeys: [{ columns: ["product_id"], table: "products", foreignColumns: ["id"] }],
    },
    {
      name: "products",
      columns: [
        { name: "id", type: "uuid", notNull: true, hasDefault: true, primaryKey: true },
        { name: "name", type: "text", notNull: true, hasDefault: false, primaryKey: false },
        { name: "spec", type: "jsonb", notNull: false, hasDefault: false, primaryKey: false },
      ],
      primaryKey: ["id"],
      foreignKeys: [],
    },
  ],
};

export const ORDER = "01a1c9f4-2e18-7a3b-9c41-6d2f8e0b1a57";
export const PRODUCT = "019e4b20-7c13-7d4a-8e52-1f6a3c9d0b48";

/** A page of the orders: the first of 1 204, one with no status. */
export const orderRows: AdminRows = {
  rows: [
    {
      id: ORDER,
      product_id: PRODUCT,
      quantity: 2,
      status: "pending",
      created_at: "2026-11-15T09:42:17.000Z",
    },
    {
      id: "01a1c9e8-913c-7f02-b6d5-2a7e4c1f9d30",
      product_id: PRODUCT,
      quantity: 1,
      status: null,
      created_at: "2026-11-15T09:38:05.000Z",
    },
  ],
  total: 1204,
};

export const engine: AdminEngine = {
  now: "2026-11-10T12:00:00.000Z",
  outbox: { pending: 2, oldest: "2026-11-10T11:59:59.000Z" },
  overdue: { seconds: 5, runs: 1, oldest: "2026-11-10T11:58:00.000Z" },
  leases: { running: 2, expired: 0 },
  workers: [{ worker: "worker-1", running: 2 }],
  openWaits: 1,
};

/** The routes of the API, as its OpenAPI gives them: its health, and the payment of an order. */
export const apiRoutes: ApplicationRoutes = {
  readAt: "2026-11-12T09:00:00.000Z",
  routes: [
    {
      method: "GET",
      path: "/health",
      operationId: "checkHealth",
      module: null,
      system: false,
      summary: null,
      description: null,
      parameters: [],
      body: null,
      responses: [{ status: "200", description: null, schema: null }],
    },
    {
      method: "POST",
      path: "/orders/{id}/pay",
      operationId: "payOrder",
      module: "orders",
      system: false,
      summary: "Payer une commande",
      description: "Encaisse le **paiement** de la commande.",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          description: null,
          schema: { type: "string", format: "uuid" },
        },
      ],
      body: {
        required: true,
        schema: {
          title: "PayOrderBody",
          type: "object",
          properties: {
            method: { type: "string", enum: ["card", "transfer"] },
            note: { type: "string", maxLength: 500 },
          },
          required: ["method"],
        },
      },
      responses: [
        {
          status: "200",
          description: null,
          schema: { type: "object", properties: { paid: { type: "boolean" } } },
        },
        { status: "404", description: "Not Found", schema: null },
      ],
    },
  ],
};

export const workflows: AdminWorkflows = {
  workflows: [
    {
      slug: "fulfill-order",
      name: "Préparer la commande",
      enabled: true,
      currentVersion: 2,
      versions: [
        { version: 1, status: "active", trigger: "event", createdAt: null },
        { version: 2, status: "active", trigger: "event", createdAt: null },
      ],
      runs: { running: 2 },
      counts: "active",
      recent: { hours: 24, since: "2026-11-09T12:00:00.000Z", runs: 25, failed: 3 },
      lastRunAt: "2026-11-10T11:59:00.000Z",
    },
    {
      slug: "ship-order",
      name: "ship-order",
      enabled: false,
      currentVersion: 1,
      versions: [{ version: 1, status: "active", trigger: "event", createdAt: null }],
      runs: { waiting: 1 },
      counts: "active",
      recent: { hours: 24, since: "2026-11-09T12:00:00.000Z", runs: 5, failed: 0 },
      lastRunAt: null,
    },
  ],
};

const summary = {
  id: RUN,
  workflow: "fulfill-order",
  version: 1,
  status: "failed" as const,
  createdAt: "2026-11-10T10:00:00.000Z",
  finishedAt: "2026-11-10T10:00:01.200Z",
  wakeAt: null,
};

export const runs: AdminRuns = {
  runs: [
    summary,
    {
      ...summary,
      id: OTHER_RUN,
      workflow: "ship-order",
      status: "waiting",
      createdAt: "2026-11-10T09:00:00.000Z",
      finishedAt: null,
      wakeAt: "2026-11-17T09:00:00.000Z",
    },
  ],
  next: null,
};

/** A page of `count` runs like the first of `runs`, each with an id of its own. */
export function manyRuns(count: number): AdminRuns {
  return {
    runs: Array.from({ length: count }, (_, index) => ({
      ...runs.runs[0]!,
      id: `0198f0b2-0000-7000-8000-1${String(index).padStart(11, "0")}`,
    })),
    next: null,
  };
}

export const run: AdminRun = {
  ...summary,
  input: { order_id: "o-1" },
  output: null,
  error: {
    name: "Error",
    message: "POST https://carrier.example/labels answered 500",
    stack: [
      "Error: POST https://carrier.example/labels answered 500",
      "    at label (/app/apps/api/src/orders/workflows/fulfill-order.ts:48:13)",
      "    at executeStep (/app/packages/workflow/src/runner.ts:211:24)",
      "    at async runStep (/app/packages/workflow/src/runner.ts:168:7)",
      "    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)",
    ].join("\n"),
  },
  leaseUntil: null,
  leaseOwner: null,
  idempotencyKey: "fulfill-order:o-1",
  trigger: {
    occurrenceId: "0198f0b2-0000-7000-8000-0000000000aa",
    event: "order.created",
    at: "2026-11-10T09:59:59.900Z",
  },
  now: "2026-11-10T12:00:00.000Z",
  steps: [
    {
      key: "reserve",
      kind: "step",
      role: "step",
      status: "completed",
      attempts: 1,
      wakeAt: null,
      startedAt: "2026-11-10T10:00:00.000Z",
      finishedAt: "2026-11-10T10:00:00.040Z",
      error: null,
    },
    {
      key: "label",
      kind: "step",
      role: "step",
      status: "failed",
      attempts: 3,
      wakeAt: null,
      startedAt: "2026-11-10T10:00:00.100Z",
      finishedAt: "2026-11-10T10:00:01.200Z",
      error: { name: "Error", message: "answered 500" },
    },
    {
      key: "undo:reserve",
      kind: "step",
      role: "undo",
      status: "completed",
      attempts: 1,
      wakeAt: null,
      startedAt: "2026-11-10T10:00:01.150Z",
      finishedAt: "2026-11-10T10:00:01.190Z",
      error: null,
    },
  ],
  truncated: false,
};

export const step: AdminStep = {
  key: "label",
  kind: "step",
  role: "step",
  status: "failed",
  attempts: 3,
  wakeAt: null,
  startedAt: "2026-11-10T10:00:00.100Z",
  finishedAt: "2026-11-10T10:00:01.200Z",
  input: { url: "https://carrier.example/labels" },
  output: null,
  error: {
    name: "Error",
    message: "answered 500",
    stack:
      "Error: answered 500\n    at label (/app/apps/api/src/orders/workflows/fulfill-order.ts:48:13)",
  },
  event: null,
  match: null,
  matchedOccurrenceId: null,
};

/**
 * How the API of the project answers in each environment, as the health of revision 2 says it:
 * it answers, with its failures of the last 24 h, the last one an hour before the clock of the
 * tests.
 */
export const health: EnvironmentHealth = {
  checkedAt: "2026-11-10T10:00:00.000Z",
  applications: [
    {
      applicationId: MAIN_API,
      state: "up",
      self: "api",
      revision: 2,
      http: null,
      figures: {
        active: 3,
        recent: { hours: 24, runs: 12, failed: 2 },
        lastFailedAt: "2026-11-10T09:00:00.000Z",
        overdue: 0,
      },
    },
  ],
  environment: {
    state: "up",
    reader: MAIN_API,
    revision: 2,
    runs: { running: 2, waiting: 1 },
    counts: "active",
    recent: { hours: 24, runs: 12, failed: 2 },
    workflows: 2,
    lastFailedAt: "2026-11-10T09:00:00.000Z",
    overdue: { runs: 0, oldest: null, workflows: [] },
    outbox: { pending: 0, oldest: null },
    unattributed: { workflows: [], recent: { runs: 0, failed: 0 } },
  },
  notices: [],
};

/**
 * The health of an environment whose one API answers as `state` says, as the former check of an
 * environment told it: what the tests of the overview were written with.
 */
export function healthFrom(
  state: EnvironmentState,
  applicationId: string = MAIN_API,
): EnvironmentHealth {
  if (state.state === "up") {
    const active = ["pending", "running", "sleeping", "waiting"].reduce(
      (sum, status) => sum + (state.runs[status as keyof typeof state.runs] ?? 0),
      0,
    );
    return {
      checkedAt: health.checkedAt,
      applications: [
        {
          applicationId,
          state: "up",
          self: null,
          revision: state.revision,
          http: null,
          figures: { active, recent: state.recent, lastFailedAt: null, overdue: null },
        },
      ],
      environment: {
        state: "up",
        reader: applicationId,
        revision: state.revision,
        runs: state.runs,
        counts: state.counts,
        recent: state.recent,
        workflows: state.workflows,
        lastFailedAt: null,
        overdue: null,
        outbox: null,
        unattributed: { workflows: [], recent: { runs: 0, failed: 0 } },
      },
      notices: [],
    };
  }
  return {
    checkedAt: health.checkedAt,
    applications: [
      {
        applicationId,
        state: state.state,
        message: state.message,
        self: null,
        revision: null,
        http: null,
        figures: null,
      },
    ],
    environment: { state: "unread", message: state.message },
    notices: [],
  };
}

/** A project without a repository yet. */
export const noRepository: Repository = {
  createdAt: null,
  remote: null,
  fetchedAt: null,
  commitConvention: { kind: "none" },
  workspace: null,
};

/** A repository made from scratch, whose code lives in the executor only. */
export const localRepository: Repository = {
  createdAt: "2026-11-15T09:00:00.000Z",
  remote: null,
  fetchedAt: null,
  commitConvention: { kind: "none" },
  workspace: {
    defaultBranch: "main",
    branches: [{ name: "main", head: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b" }],
  },
};

/** The same, linked to a remote with a token. */
export const linkedRepository: Repository = {
  ...localRepository,
  remote: {
    url: "https://github.com/equipe/boutique.git",
    tokenHint: "3f9a",
    tokenSetAt: "2026-11-15T09:05:00.000Z",
    host: { kind: "github", chosen: false },
  },
  fetchedAt: "2026-11-15T09:05:00.000Z",
};
