// The runs the fake admin API of the e2e serves: a small shop and its warehouse, fixed, so that a
// page, a screenshot and a failure read the same at every run. Every date counts from NOW, the
// clock the tests give the page; every id is a uuid v7 of its date, numbered in the order the data
// are built. Nothing here is random.

/** The instant the data are written around, and the clock of the page in the tests. */
export const NOW = Date.parse("2026-11-10T12:00:00.000Z");

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The key the environments that answer are registered with: a test value, nothing real. */
export const ADMIN_KEY = "e2e-fake-admin-api-key-0123456789abcdef";
/** A key the fake refuses: its environment reads as refused. */
export const WRONG_KEY = "e2e-fake-admin-api-key-it-refuses-000000";

/** The statuses of a run as the platform reads them (`paused` included, which the engine may add). */
export const RUN_STATUSES = [
  "pending",
  "running",
  "sleeping",
  "waiting",
  "paused",
  "completed",
  "failed",
  "cancelled",
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
/** Counted by `workflows?counts=active`: the runs the engine still has to finish. */
export const ACTIVE_STATUSES: readonly RunStatus[] = ["pending", "running", "sleeping", "waiting"];

type StepKind = "step" | "sleep" | "wait";
type StepStatus = "pending" | "running" | "completed" | "failed" | "skipped";

interface FakeError {
  name: string;
  message: string;
  stack?: string;
  code?: string;
}

export interface FakeStep {
  key: string;
  kind: StepKind;
  status: StepStatus;
  attempts: number;
  wakeAt: number | null;
  startedAt: number | null;
  finishedAt: number | null;
  input: unknown;
  output: unknown;
  error: FakeError | null;
  event: string | null;
  match: unknown;
  matchedOccurrenceId: string | null;
}

export interface FakeRun {
  id: string;
  workflow: string;
  version: number;
  status: RunStatus;
  createdAt: number;
  finishedAt: number | null;
  wakeAt: number | null;
  input: unknown;
  output: unknown;
  error: FakeError | null;
  leaseUntil: number | null;
  leaseOwner: string | null;
  idempotencyKey: string | null;
  trigger: { occurrenceId: string; event: string; at: number } | null;
  steps: FakeStep[];
  /** The run has more steps than the admin API gives (2,000). */
  truncated: boolean;
}

interface FakeWorkflow {
  slug: string;
  name: string;
  enabled: boolean;
  currentVersion: number;
  versions: { version: number; status: string; trigger: string; createdAt: number }[];
}

/** A uuid v7 of `at`, told apart from the others of the same instant by `sequence`. */
function uuid7(at: number, sequence: number) {
  const time = Math.floor(at).toString(16).padStart(12, "0");
  const rest = sequence.toString(16).padStart(18, "0");
  return `${time.slice(0, 8)}-${time.slice(8)}-7${rest.slice(0, 3)}-8${rest.slice(3, 6)}-${rest.slice(6)}`;
}

let built = 0;
/** The next id of the fixed data: the same at each start, the data being built in one order. */
const nextId = (at: number) => uuid7(at, ++built);

const WORKER = "worker-5f2c9a1e-7b3d-4e8a-9c0f-2a1b3c4d5e6f";
const OTHER_WORKER = "worker-0b8e41d7-2c55-4f1a-8e3b-9d6c7a5f4e21";
const PRODUCTS = ["01a1c65e-8d5c-700f-8644-ff3fcfe62c5f", "01a1c65e-8d5c-73fd-b78f-70f0eb2785ed"];

/** The slug of the workflow with the longest names, which pages must show without breaking. */
export const SYNC = "synchronize-inventory-with-the-regional-warehouse";

/** The id of an order of the tables of the shop (revision 6): 120 of them, from 0. */
export const orderId = (index: number) =>
  `01a1c9f4-2e18-7a3b-9c41-${String(index).padStart(12, "0")}`;

/** The first order, first on the first page of its table. */
export const FIRST_ORDER = orderId(0);

export const WORKFLOWS: FakeWorkflow[] = [
  {
    slug: "fulfill-order",
    name: "Préparer la commande",
    enabled: true,
    currentVersion: 2,
    versions: [
      { version: 1, status: "draining", trigger: "event", createdAt: NOW - 30 * DAY },
      { version: 2, status: "active", trigger: "event", createdAt: NOW - 2 * DAY - 3 * HOUR },
    ],
  },
  {
    slug: "ship-order",
    name: "Expédier la commande",
    enabled: true,
    currentVersion: 1,
    versions: [{ version: 1, status: "active", trigger: "event", createdAt: NOW - 30 * DAY }],
  },
  {
    slug: "send-invoice",
    name: "Envoyer la facture",
    enabled: true,
    currentVersion: 1,
    versions: [{ version: 1, status: "active", trigger: "event", createdAt: NOW - 30 * DAY }],
  },
  {
    slug: "nightly-report",
    name: "Rapport du soir",
    enabled: true,
    currentVersion: 1,
    versions: [{ version: 1, status: "active", trigger: "cron", createdAt: NOW - 30 * DAY }],
  },
  {
    slug: "refund-order",
    name: "Rembourser une commande",
    enabled: false,
    currentVersion: 1,
    versions: [{ version: 1, status: "active", trigger: "event", createdAt: NOW - 30 * DAY }],
  },
  {
    slug: SYNC,
    name: "Synchroniser le stock avec le système de gestion de l'entrepôt régional du Nord-Est",
    enabled: true,
    currentVersion: 3,
    versions: [
      { version: 1, status: "retired", trigger: "cron", createdAt: NOW - 60 * DAY },
      { version: 2, status: "draining", trigger: "cron", createdAt: NOW - 20 * DAY },
      { version: 3, status: "active", trigger: "cron", createdAt: NOW - 2 * DAY },
    ],
  },
];

function stack(head: string, at: string) {
  return [
    head,
    `    at ${at}`,
    "    at executeStep (packages/workflow/src/runner.ts:211:24)",
    "    at async runStep (packages/workflow/src/runner.ts:168:7)",
    "    at async executeRun (packages/workflow/src/runner.ts:97:5)",
  ].join("\n");
}

function step(
  key: string,
  kind: StepKind,
  status: StepStatus,
  startedAt: number | null,
  finishedAt: number | null,
  more: Partial<FakeStep> = {},
): FakeStep {
  return {
    key,
    kind,
    status,
    attempts: kind === "step" && status !== "pending" ? 1 : 0,
    wakeAt: null,
    startedAt,
    finishedAt,
    input: null,
    output: null,
    error: null,
    event: null,
    match: null,
    matchedOccurrenceId: null,
    ...more,
  };
}

type RunFields = Pick<FakeRun, "workflow" | "version" | "status" | "createdAt" | "input" | "steps">;

function run(fields: RunFields & Partial<FakeRun>, id = nextId): FakeRun {
  return {
    id: id(fields.createdAt),
    finishedAt: null,
    wakeAt: null,
    output: null,
    error: null,
    leaseUntil: null,
    leaseOwner: null,
    idempotencyKey: null,
    trigger: null,
    truncated: false,
    ...fields,
  };
}

/** The emission that started a run, 50 ms before it. */
function triggeredBy(event: string, createdAt: number, id = nextId) {
  return { occurrenceId: id(createdAt - 50), event, at: createdAt - 50 };
}

function carrierError(status: number): FakeError {
  const message = `POST https://transporteur.example/v2/labels answered ${status}`;
  return {
    name: "Error",
    message,
    stack: stack(
      `Error: ${message}`,
      "label (apps/api/src/orders/workflows/fulfill-order.ts:48:13)",
    ),
  };
}

type FulfillOutcome = "completed" | "failed" | "paused";

/** An order prepared: stock reserved, a label bought, an emission and a mail from version 2. */
function fulfillOrder(
  createdAt: number,
  version: number,
  outcome: FulfillOutcome,
  turn: number,
  id = nextId,
): FakeRun {
  const order = id(createdAt - 200);
  const product = PRODUCTS[turn % PRODUCTS.length];
  const quantity = 1 + (turn % 3);
  const at = (ms: number) => createdAt + ms;
  const input = { order_id: order, product_id: product, quantity };
  const label = { url: "https://transporteur.example/v2/labels", body: { order_id: order } };
  const fields = {
    workflow: "fulfill-order",
    version,
    createdAt,
    input,
    trigger: triggeredBy("order.created", createdAt, id),
  };
  const steps = [
    step("reserve", "step", "completed", at(120), at(160), {
      input: { product_id: product, quantity },
      output: { count: 1 },
    }),
  ];
  if (outcome === "paused") {
    steps.push(step("label", "step", "pending", null, null, { input: label }));
    return run({ ...fields, status: "paused", steps }, id);
  }
  if (outcome === "failed") {
    steps.push(
      step("label", "step", "failed", at(200), at(6200), {
        attempts: 3,
        input: label,
        error: carrierError(503),
      }),
      step("undo:reserve", "step", "completed", at(6210), at(6240), {
        input: { product_id: product, quantity },
        output: { count: 1 },
      }),
    );
    return run(
      { ...fields, status: "failed", steps, finishedAt: at(6250), error: carrierError(503) },
      id,
    );
  }
  const tracking = `FR${(104_729 * (turn + 7)).toString().padStart(9, "0")}`;
  steps.push(
    step("label", "step", "completed", at(200), at(900), {
      attempts: turn % 5 === 0 ? 2 : 1,
      input: label,
      output: { label_id: `lbl_${tracking.toLowerCase()}`, tracking },
    }),
  );
  let end = at(950);
  if (version >= 2) {
    steps.push(
      step(EMISSION, "step", "completed", at(905), at(910), {
        output: { occurrence: id(at(905)) },
      }),
      step("notify", "step", "completed", at(950), at(1100), {
        input: { to: "client@boutique.example", template: "order-shipped" },
        output: { message_id: `msg_${tracking.slice(2, 8)}` },
      }),
    );
    end = at(1150);
  }
  return run(
    {
      ...fields,
      status: "completed",
      steps,
      finishedAt: end,
      output: { order_id: order, tracking },
    },
    id,
  );
}

type ShipOutcome = "completed" | "waiting" | "running" | "stale" | "pending" | "failed";

/** An order shipped: a pickup booked, then the delivery awaited for 7 days at most. */
function shipOrder(createdAt: number, outcome: ShipOutcome, turn: number): FakeRun {
  const order = nextId(createdAt - 200);
  const at = (ms: number) => createdAt + ms;
  const fields = {
    workflow: "ship-order",
    version: 1,
    createdAt,
    input: { order_id: order },
    trigger: triggeredBy("order.labelled", createdAt),
  };
  if (outcome === "pending") {
    return run({ ...fields, status: "pending", steps: [] });
  }
  const pickup = { url: "https://transporteur.example/v2/pickups", body: { order_id: order } };
  if (outcome === "running" || outcome === "stale") {
    const running = outcome === "running";
    return run({
      ...fields,
      status: "running",
      steps: [step("book", "step", "running", at(150), null, { attempts: 2, input: pickup })],
      // A stale lease: its worker stopped, another takes the run over.
      leaseUntil: running ? NOW + 25 * SECOND : NOW - 3 * MINUTE,
      leaseOwner: running ? `${WORKER}:${order.slice(-8)}` : `${OTHER_WORKER}:${order.slice(-8)}`,
    });
  }
  if (outcome === "failed") {
    const message = "The carrier refused the pickup: address incomplete";
    const error: FakeError = {
      name: "WorkflowError",
      message,
      code: "ADDRESS_INCOMPLETE",
      stack: stack(
        `WorkflowError: ${message}`,
        "book (apps/shipping/src/orders/shipping/workflows/ship-order.ts:31:11)",
      ),
    };
    return run({
      ...fields,
      status: "failed",
      steps: [step("book", "step", "failed", at(150), at(880), { input: pickup, error })],
      finishedAt: at(900),
      error,
    });
  }
  const booked = step("book", "step", "completed", at(150), at(700), {
    input: pickup,
    output: {
      pickup_id: `pk_${order.slice(-6)}`,
      day: new Date(at(DAY)).toISOString().slice(0, 10),
    },
  });
  const match = { order_id: order };
  const deadline = createdAt + 7 * DAY;
  if (outcome === "waiting") {
    return run({
      ...fields,
      status: "waiting",
      steps: [
        booked,
        step(WAIT, "wait", "pending", at(720), null, {
          event: "order.delivered",
          match,
          wakeAt: deadline,
        }),
      ],
      wakeAt: deadline,
    });
  }
  const deliveredAt = createdAt + 20 * HOUR + ((turn * 7 * HOUR) % (20 * HOUR));
  return run({
    ...fields,
    status: "completed",
    steps: [
      booked,
      step(WAIT, "wait", "completed", at(720), deliveredAt, {
        event: "order.delivered",
        match,
        wakeAt: deadline,
        output: { order_id: order, delivered_at: new Date(deliveredAt).toISOString() },
        matchedOccurrenceId: nextId(deliveredAt),
      }),
      step("close", "step", "completed", deliveredAt + 300, deliveredAt + 420, {
        input: { order_id: order, status: "delivered" },
        output: { count: 1 },
      }),
    ],
    finishedAt: deliveredAt + 450,
    output: { order_id: order, delivered_at: new Date(deliveredAt).toISOString() },
  });
}

type InvoiceOutcome = "completed" | "no-email" | "sleeping" | "overdue" | "failed";

/** An invoice: rendered, mailed, and a reminder 3 days later. */
function sendInvoice(createdAt: number, outcome: InvoiceOutcome, turn: number): FakeRun {
  const order = nextId(createdAt - 200);
  const number = `F-2026-${401 + turn}`;
  const total = (2490 + turn * 1337) / 100;
  const at = (ms: number) => createdAt + ms;
  const fields = {
    workflow: "send-invoice",
    version: 1,
    createdAt,
    input: { order_id: order, delivered_at: new Date(createdAt - 200).toISOString() },
    trigger: triggeredBy("order.delivered", createdAt),
  };
  const steps = [
    step("render", "step", "completed", at(100), at(480), {
      input: { order_id: order },
      output: { number, total, currency: "EUR" },
    }),
  ];
  if (outcome === "failed") {
    const error: FakeError = {
      name: "TypeError",
      message: "Cannot read properties of undefined (reading 'email')",
      stack: [
        "TypeError: Cannot read properties of undefined (reading 'email')",
        "    at sendInvoice (apps/api/src/billing/blocks/send-invoice.ts:18:32)",
        "    at executeStep (packages/workflow/src/runner.ts:211:24)",
      ].join("\n"),
    };
    steps.push(step("email", "step", "failed", at(500), at(530), { input: { number }, error }));
    return run({ ...fields, status: "failed", steps, finishedAt: at(540), error });
  }
  const noEmail = outcome === "no-email";
  steps.push(
    step("email", "step", noEmail ? "skipped" : "completed", at(500), at(900), {
      input: { number, to: noEmail ? null : "client@boutique.example" },
      output: noEmail ? null : { message_id: `msg_${number.slice(-3)}` },
      error: noEmail ? { name: "Skipped", message: "The customer has no email address" } : null,
    }),
  );
  if (outcome === "sleeping" || outcome === "overdue") {
    // Overdue: the reminder was due 2 minutes ago, and the engine has not woken it yet.
    const wakeAt = outcome === "sleeping" ? createdAt + 3 * DAY : NOW - 2 * MINUTE;
    steps.push(step(SLEEP, "sleep", "pending", at(920), null, { wakeAt }));
    return run({ ...fields, status: "sleeping", steps, wakeAt });
  }
  return run({
    ...fields,
    status: "completed",
    steps,
    finishedAt: at(950),
    output: { number, sent: !noEmail },
  });
}

/** The report of a day, at 22:00 UTC: started by the clock, so with a key and no event. */
function nightlyReport(daysAgo: number, failed: boolean): FakeRun {
  const createdAt = NOW - daysAgo * DAY + 10 * HOUR;
  const day = new Date(createdAt).toISOString().slice(0, 10);
  const at = (ms: number) => createdAt + ms;
  const fields = {
    workflow: "nightly-report",
    version: 1,
    createdAt,
    input: { day },
    idempotencyKey: `nightly-report:${day}`,
  };
  const steps = [
    step("collect", "step", "completed", at(80), at(1400), {
      input: {
        from: new Date(createdAt - DAY).toISOString(),
        to: new Date(createdAt).toISOString(),
      },
      output: { orders: 31 + daysAgo * 4, revenue: (3120.5 + daysAgo * 211.25).toFixed(2) },
    }),
  ];
  if (failed) {
    const message = "connect ECONNREFUSED 10.0.0.12:25";
    const error: FakeError = {
      name: "Error",
      message,
      code: "ECONNREFUSED",
      stack: stack(
        `Error: ${message}`,
        "send (apps/api/src/reports/workflows/nightly-report.ts:22:9)",
      ),
    };
    steps.push(
      step("send.0", "step", "failed", at(1450), at(9500), {
        attempts: 5,
        input: { to: "direction@boutique.example" },
        error,
      }),
    );
    return run({ ...fields, status: "failed", steps, finishedAt: at(9550), error });
  }
  const recipients = [
    "direction@boutique.example",
    "compta@boutique.example",
    "logistique@boutique.example",
  ];
  recipients.forEach((to, index) => {
    steps.push(
      step(`send.${index}`, "step", "completed", at(1450 + index * 300), at(1700 + index * 300), {
        input: { to },
        output: { message_id: `msg_r${index}` },
      }),
    );
  });
  return run({
    ...fields,
    status: "completed",
    steps,
    finishedAt: at(2700),
    output: { sent: recipients.length },
  });
}

/** A refund: authorized, then paid; or waiting for an approval that an operator cancelled. */
function refundOrder(createdAt: number, cancelled: boolean): FakeRun {
  const order = nextId(createdAt - 200);
  const at = (ms: number) => createdAt + ms;
  const fields = {
    workflow: "refund-order",
    version: 1,
    createdAt,
    input: { order_id: order, amount: "49.90" },
    trigger: triggeredBy("order.cancelled", createdAt),
  };
  const steps = [
    step("authorize", "step", "completed", at(100), at(600), {
      input: { order_id: order, amount: "49.90" },
      output: { authorization: "auth_7f3a" },
    }),
  ];
  if (cancelled) {
    steps.push(
      step("approval", "wait", "pending", at(650), null, {
        event: "refund.approved",
        match: { order_id: order },
        wakeAt: createdAt + 2 * DAY,
      }),
    );
    return run({
      ...fields,
      status: "cancelled",
      steps,
      finishedAt: at(2 * HOUR),
      error: { name: "Cancelled", message: "Cancelled by an operator" },
    });
  }
  steps.push(
    step("pay", "step", "completed", at(700), at(1300), { output: { refund_id: "rf_19c2" } }),
  );
  return run({
    ...fields,
    status: "completed",
    steps,
    finishedAt: at(1350),
    output: { refund_id: "rf_19c2" },
  });
}

const WAREHOUSE = "https://entrepot-regional.example/api/v2/inventory/items";

/** What the warehouse answered while it was down: long, with an address that does not break. */
function warehouseError(page: number): FakeError {
  const message = `GET ${WAREHOUSE}?page=${page}&per_page=500&updated_since=2026-11-09T18%3A00%3A00Z answered 503 Service Unavailable: the warehouse management system is in maintenance until further notice; retry later or ask the logistics team of the Nord-Est region to reopen it`;
  return {
    name: "HttpError",
    message,
    code: "HTTP_503",
    stack: stack(
      `HttpError: ${message}`,
      `fetchPage (apps/warehouse/src/inventory/synchronization/workflows/${SYNC}.ts:87:15)`,
    ),
  };
}

/** The hourly synchronization `hoursAgo` hours ago: down from 30 to 9 hours ago. */
function hourlySync(hoursAgo: number): FakeRun {
  const createdAt = NOW - hoursAgo * HOUR + 5 * SECOND;
  const at = (ms: number) => createdAt + ms;
  const fields = {
    workflow: SYNC,
    version: 3,
    createdAt,
    input: { since: new Date(createdAt - HOUR).toISOString(), mode: "incremental" },
    idempotencyKey: `${SYNC}:${new Date(createdAt).toISOString().slice(0, 13)}`,
  };
  const fetch = { url: `${WAREHOUSE}?page=0&per_page=500` };
  if (hoursAgo >= 9 && hoursAgo <= 30) {
    const error = warehouseError(0);
    return run({
      ...fields,
      status: "failed",
      steps: [
        step("pages.0.fetch", "step", "failed", at(100), at(31_000), {
          attempts: 4,
          input: fetch,
          error,
        }),
      ],
      finishedAt: at(31_050),
      error,
    });
  }
  const items = 40 + ((hoursAgo * 37) % 160);
  return run({
    ...fields,
    status: "completed",
    steps: [
      step("pages.0.fetch", "step", "completed", at(100), at(2300), {
        input: fetch,
        output: { items },
      }),
      step("pages.0.upsert", "step", "completed", at(2340), at(3900), {
        input: { page: 0, items },
        output: { inserted: items % 7, updated: items - (items % 7) },
      }),
      step("report", "step", "completed", at(3950), at(4100), { output: { items } }),
    ],
    finishedAt: at(4150),
    output: { pages: 1, items },
  });
}

/** A full synchronization: 250 steps over half an hour, paused every 20 pages. */
function fullSync(createdAt: number): FakeRun {
  const steps: FakeStep[] = [];
  let at = createdAt + 150;
  const done = (key: string, kind: StepKind, ms: number, more: Partial<FakeStep> = {}) => {
    steps.push(step(key, kind, "completed", at, at + ms, more));
    at += ms + 40;
  };
  done("prepare", "step", 900, { input: { mode: "full" }, output: { pages: 120 } });
  done("snapshot", "step", 2400, { output: { snapshot: "snap_2026-11-10T11-10" } });
  for (let page = 0; page < 120; page++) {
    done(`pages.${page}.fetch`, "step", 3000 + ((page * 37) % 1500), {
      attempts: page % 17 === 5 ? 2 : 1,
      input: { url: `${WAREHOUSE}?page=${page}&per_page=500` },
      output: { items: 500 },
    });
    done(`pages.${page}.upsert`, "step", 1800 + ((page * 53) % 900), {
      input: { page, items: 500 },
      output: { inserted: page % 11, updated: 500 - (page % 11) },
    });
    if (page % 20 === 19 && page < 119) {
      done(`throttle.${(page + 1) / 20}`, "sleep", 2 * MINUTE, { wakeAt: at + 2 * MINUTE });
    }
  }
  done("report", "step", 600, { output: { items: 60_000 } });
  done("report.emit:inventory.synced#1", "step", 5, { output: { occurrence: nextId(at) } });
  done("notify", "step", 400, {
    input: { to: "logistique@boutique.example", template: "inventory-synced" },
    output: { message_id: "msg_full_sync" },
  });
  return run({
    workflow: SYNC,
    version: 3,
    status: "completed",
    createdAt,
    input: { since: null, mode: "full" },
    steps,
    finishedAt: at,
    output: { pages: 120, items: 60_000 },
    idempotencyKey: `${SYNC}:full:${new Date(createdAt).toISOString().slice(0, 10)}`,
  });
}

/** A run of more steps than the admin API gives: the first 2,000, and `truncated`. */
function truncatedSync(createdAt: number): FakeRun {
  const steps: FakeStep[] = [];
  for (let item = 0; item < 2000; item++) {
    const startedAt = createdAt + 100 + item * 130;
    steps.push(
      step(`items.${item}.upsert`, "step", "completed", startedAt, startedAt + 120, {
        input: { sku: `SKU-${(100_000 + item).toString()}` },
        output: { count: 1 },
      }),
    );
  }
  return run({
    workflow: SYNC,
    version: 2,
    status: "completed",
    createdAt,
    input: { since: null, mode: "item-by-item" },
    steps,
    truncated: true,
    finishedAt: createdAt + 100 + 2400 * 130,
    output: { items: 2400 },
    idempotencyKey: `${SYNC}:items:${new Date(createdAt).toISOString().slice(0, 10)}`,
  });
}

/** The key of an emission, as the engine writes it: a `#` and a `:` that a URL must carry. */
export const EMISSION = "label.emit:order.labelled#1";
const WAIT = "delivered";
const SLEEP = "remind";

/** Steps the tests open by their key. */
export const STEP = {
  /** Of RUN.failed, after 3 attempts, with a stack. */
  failed: "label",
  /** Of RUN.emitted. */
  emission: EMISSION,
  /** Of RUN.failed: the compensation of `reserve`. */
  undo: "undo:reserve",
  /** Of RUN.waiting. */
  wait: WAIT,
  /** Of RUN.sleeping. */
  sleep: SLEEP,
  /** Of RUN.skipped. */
  skipped: "email",
  /** Of RUN.syncFailed: an error of 300 characters and more, with an address. */
  syncFailed: "pages.0.fetch",
} as const;

// The runs, built in a fixed order: the ids depend on it.
const runs: FakeRun[] = [];
const keep = <T extends FakeRun>(item: T) => {
  runs.push(item);
  return item;
};

for (let turn = 0; turn < 12; turn++) {
  keep(fulfillOrder(NOW - 15 * MINUTE - turn * (3 * HOUR + 7 * MINUTE), 2, "completed", turn));
}
for (let turn = 0; turn < 6; turn++) {
  keep(fulfillOrder(NOW - 3 * DAY - turn * 9 * HOUR, 1, "completed", turn + 12));
}
const failed = keep(fulfillOrder(NOW - 9 * MINUTE, 2, "failed", 0));
keep(fulfillOrder(NOW - 47 * MINUTE, 2, "failed", 1));
keep(fulfillOrder(NOW - 3 * HOUR - 12 * MINUTE, 2, "failed", 2));
const paused = keep(fulfillOrder(NOW - 2 * DAY - 5 * HOUR, 1, "paused", 3));

for (let turn = 0; turn < 5; turn++) {
  keep(shipOrder(NOW - 2 * DAY - turn * 17 * HOUR, "completed", turn));
}
const waiting = keep(shipOrder(NOW - 5 * HOUR - 20 * MINUTE, "waiting", 0));
keep(shipOrder(NOW - 26 * HOUR, "waiting", 1));
const running = keep(shipOrder(NOW - 4 * MINUTE, "running", 0));
const stale = keep(shipOrder(NOW - 16 * MINUTE, "stale", 0));
const pending = keep(shipOrder(NOW - 40 * SECOND, "pending", 0));
const shipFailed = keep(shipOrder(NOW - 26 * HOUR - 30 * MINUTE, "failed", 0));

for (let turn = 0; turn < 4; turn++) {
  keep(sendInvoice(NOW - 3 * DAY - turn * 7 * HOUR, "completed", turn));
}
const skipped = keep(sendInvoice(NOW - 3 * DAY - 4 * HOUR, "no-email", 4));
const sleeping = keep(sendInvoice(NOW - 30 * HOUR, "sleeping", 5));
const overdue = keep(sendInvoice(NOW - 3 * DAY - 2 * MINUTE, "overdue", 6));
const invoiceFailed = keep(sendInvoice(NOW - 2 * DAY - 2 * HOUR, "failed", 7));

for (let daysAgo = 1; daysAgo <= 7; daysAgo++) {
  keep(nightlyReport(daysAgo, daysAgo === 2));
}

keep(refundOrder(NOW - 5 * DAY - 3 * HOUR, false));
const cancelled = keep(refundOrder(NOW - 3 * DAY - 7 * HOUR, true));

let syncFailed: FakeRun | undefined;
for (let hoursAgo = 1; hoursAgo <= 40; hoursAgo++) {
  const item = keep(hourlySync(hoursAgo));
  if (hoursAgo === 9) {
    syncFailed = item;
  }
}
const long = keep(fullSync(NOW - 50 * MINUTE));
const truncated = keep(truncatedSync(NOW - 3 * DAY + 2 * HOUR));

const byNewest = (a: FakeRun, b: FakeRun) =>
  b.createdAt - a.createdAt || (b.id < a.id ? -1 : b.id > a.id ? 1 : 0);

/** Every run of an environment of the e2e, the most recent first, as the admin API lists them. */
export const RUNS: readonly FakeRun[] = runs.toSorted(byNewest);

/** Runs the tests open by their id: one of each status, and the odd ones. */
export const RUN = {
  /** fulfill-order v2, failed at its label after 3 attempts: a stack, and a compensation. */
  failed: failed.id,
  /** fulfill-order v2, completed, with an emission (`STEP.emission`). */
  emitted: RUNS.find((item) => item.workflow === "fulfill-order" && item.status === "completed")!
    .id,
  paused: paused.id,
  /** ship-order, waiting for an event, with a deadline in 7 days. */
  waiting: waiting.id,
  /** ship-order, running, its lease held by a worker. */
  running: running.id,
  /** ship-order, running, its lease expired 3 minutes ago. */
  stale: stale.id,
  pending: pending.id,
  shipFailed: shipFailed.id,
  /** send-invoice, asleep for 3 days. */
  sleeping: sleeping.id,
  /** send-invoice, asleep, due 2 minutes ago. */
  overdue: overdue.id,
  /** send-invoice, completed, its mail skipped. */
  skipped: skipped.id,
  invoiceFailed: invoiceFailed.id,
  cancelled: cancelled.id,
  /** The full synchronization: 250 steps, sleeps among them. */
  long: long.id,
  /** 2,000 steps given of more. */
  truncated: truncated.id,
  /** An hourly synchronization that failed with a long message holding an address. */
  syncFailed: syncFailed!.id,
} as const;

/**
 * The `n`th run added to a live environment (from 1): a completed order, 30 s before NOW and n
 * seconds after, so the newest. Its ids are its own: adding one leaves the fixed data as they are.
 */
export function liveRun(n: number): FakeRun {
  let sequence = 0;
  return fulfillOrder(NOW - 30 * SECOND + n * SECOND, 2, "completed", n, (at) =>
    uuid7(at, 0xe2e_0000 + n * 16 + ++sequence),
  );
}
