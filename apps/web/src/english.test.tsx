import { said } from "@repo/element-index/say";

import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";

import {
  getListEnvironmentRowsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListHiddenStatsMockHandler,
  getListProjectsMockHandler,
  getReadApplicationLogsMockHandler,
  getReadApplicationMetricsMockHandler,
  getReadApplicationRoutesMockHandler,
  getReadEnvironmentDurationStatsMockHandler,
  getReadEnvironmentEngineMockHandler,
  getReadEnvironmentErrorStatsMockHandler,
  getReadEnvironmentHealthMockHandler,
  getReadEnvironmentPlanMockHandler,
  getListEnvironmentRunsMockHandler,
  getReadEnvironmentRunMockHandler,
  getReadEnvironmentRunStatsMockHandler,
  getReadEnvironmentStepMockHandler,
  getReadEnvironmentStepStatsMockHandler,
  getReadEnvironmentTablesMockHandler,
} from "#src/api/generated/api.msw";
import type {
  AdminRun,
  Environment,
  EnvironmentHealth,
  EnvironmentPlan,
} from "#src/api/generated/api.schemas";
import { APPLICATION_TABS } from "#src/components/application-view";
import { MERGE_REQUEST_TABS } from "#src/components/merge-requests";
import { WORKFLOW_TABS } from "#src/components/workflow-view";
import { showLanguage } from "#src/i18n/i18n";
import { setPreferences } from "#src/lib/preferences";
import {
  apiRoutes,
  engine,
  healthFrom,
  linkedRepository,
  MAIN_API,
  OTHER_RUN,
  orderRows,
  project,
  RUN,
  run,
  runs,
  step,
  tables,
  up,
  workflows,
} from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

// Each page moved to the files of texts, opened in English: nothing of it is left in French, its
// tooltips and the names a screen reader says included. A page joins the list once it is moved.

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getReadEnvironmentHealthMockHandler(healthFrom(up)),
);

/** An environment that counts its runs, measures its API and keeps its log (revision 9). */
const FROM = "2026-11-10T12:00:00.000Z";
const TO = "2026-11-10T13:00:00.000Z";
const span = { from: FROM, to: TO, bucket: "1h" as const, buckets: [FROM] };
const percentiles = { p50: 1000, p95: 2000, p99: 3000 };
const curves = { p50: [1000], p95: [2000], p99: [3000] };
const line = { time: FROM, level: "warn" as const, message: "slow", text: "{}", runId: null };
const counted = healthFrom({
  ...up,
  revision: 9,
  runs: { running: 2, waiting: 1, blocked: 2, paused: 1, failed: 3 },
});
/** A route emits order.paid, which starts a workflow that waits for an event from outside. */
const chain: EnvironmentPlan = {
  applications: [
    {
      applicationId: MAIN_API,
      source: "live",
      readAt: FROM,
      plan: {
        id: "api",
        port: 3000,
        serves: { root: true, modules: ["orders"] },
        workflows: [
          {
            slug: "pay-order",
            name: "pay-order",
            version: 1,
            inRequest: true,
            versions: [
              {
                version: 1,
                trigger: { type: "http", method: "POST", path: "/orders/{id}/pay" },
                emits: ["order.paid", "order.lost"],
                waits: [],
              },
            ],
          },
          {
            slug: "fulfill-order",
            name: "fulfill-order",
            version: 2,
            inRequest: false,
            versions: [
              {
                version: 2,
                trigger: { type: "event", event: "order.paid" },
                emits: [],
                waits: ["order.delivered"],
              },
            ],
          },
        ],
        events: [{ name: "order.refunded", label: null }],
      },
    },
  ],
};
const counting = () =>
  worker.use(
    getReadEnvironmentPlanMockHandler(chain),
    getReadEnvironmentHealthMockHandler({
      ...counted,
      environment: {
        ...(counted.environment as Extract<EnvironmentHealth["environment"], { state: "up" }>),
        overdue: { runs: 2, oldest: FROM, workflows: [] },
        lastFailedAt: FROM,
      },
    }),
    getListEnvironmentWorkflowsMockHandler(workflows),
    getListHiddenStatsMockHandler({ workflows: ["ship-order"] }),
    getReadEnvironmentRunStatsMockHandler({
      ...span,
      workflows: [
        { slug: "fulfill-order", completed: [5], failed: [3], cancelled: [1], unfinished: [2] },
      ],
    }),
    getReadEnvironmentDurationStatsMockHandler({
      ...span,
      runs: [5],
      total: curves,
      active: curves,
      overall: { runs: 5, total: percentiles, active: percentiles },
    }),
    getReadEnvironmentStepStatsMockHandler({
      from: FROM,
      to: TO,
      steps: [
        {
          workflow: "fulfill-order",
          step: "reserve",
          count: 5,
          runs: 5,
          max: 3000,
          ...percentiles,
        },
      ],
    }),
    getReadEnvironmentErrorStatsMockHandler({
      ...span,
      failed: 3,
      groups: 2,
      errors: [
        {
          workflow: "fulfill-order",
          step: "reserve",
          name: "Error",
          message: "Out of stock",
          runs: 2,
          first: FROM,
          last: FROM,
          series: [2],
        },
      ],
    }),
    getReadApplicationMetricsMockHandler({
      instance: { id: "0198f0b2-aaaa-7000-8000-00000000beef" },
      now: TO,
      startedAt: FROM,
      window: "1h",
      bucket: "1m",
      buckets: [FROM],
      from: FROM,
      durationBounds: [5, 10],
      process: {
        rss: [180],
        heapUsed: [60],
        cpu: [0.1],
        eventLoopP50: [1],
        eventLoopP99: [2],
        current: { rss: 180, heapUsed: 60, cpu: 0.1, eventLoopP50: 1, eventLoopP99: 2 },
      },
      routes: [
        {
          method: "POST",
          route: "/orders",
          requests: [4],
          clientErrors: [1],
          serverErrors: [1],
          p95: [30],
          durations: { p50: 20, p95: 30, p99: 40 },
        },
      ],
      unmatched: [2],
    }),
    getReadApplicationLogsMockHandler({
      instance: { id: "0198f0b2-aaaa-7000-8000-00000000beef" },
      lines: [
        { ...line, seq: 2, traceId: "4bf92f3577b34da6a3ce929d0e0e4736", truncated: true },
        {
          ...line,
          seq: 3,
          traceId: null,
          runId: "0198f0b2-0000-7000-8000-0000000000aa",
          truncated: false,
        },
      ],
      first: 2,
      last: 3,
      limits: { lines: 2000, bytes: 1_048_576, line: 8192 },
    }),
  );

/** A run as it is, its older version said, and its last step of each kind still open. */
const running = (changes: Partial<AdminRun>) => () => {
  counting();
  worker.use(
    getListEnvironmentRunsMockHandler(runs),
    getReadEnvironmentRunMockHandler({ ...run, relaunches: [], ...changes }),
    getReadEnvironmentStepMockHandler(step),
  );
};
const OPEN = { finishedAt: null, error: null, wakeAt: "2026-11-10T11:00:00.000Z" };
const lastStep = (changes: Partial<AdminRun["steps"][number]>) => [
  run.steps[0]!,
  { ...run.steps[0]!, key: "last", finishedAt: null, ...changes },
];
const RUNS: Record<string, Partial<AdminRun>> = {
  failed: { relaunchOf: OTHER_RUN, relaunches: [{ id: OTHER_RUN, status: "completed" }] as never },
  completed: { status: "completed", error: null, output: { ok: true } },
  cancelled: { status: "cancelled", error: null },
  queued: { ...OPEN, status: "pending", steps: [], input: null },
  running: {
    ...OPEN,
    status: "running",
    leaseOwner: "worker-1:1",
    leaseUntil: "2026-11-10T12:00:30.000Z",
    steps: lastStep({ status: "running", attempts: 2 }),
  },
  retrying: {
    ...OPEN,
    status: "sleeping",
    wakeAt: "2026-11-10T12:05:00.000Z",
    steps: lastStep({ status: "pending", attempts: 1 }),
  },
  asleep: {
    ...OPEN,
    status: "sleeping",
    wakeAt: "2026-11-10T12:05:00.000Z",
    steps: lastStep({
      kind: "sleep",
      role: "sleep",
      status: "pending",
      attempts: 0,
      wakeAt: "2026-11-10T12:05:00.000Z",
    }),
  },
  waiting: {
    ...OPEN,
    status: "waiting",
    wakeAt: "2026-11-10T12:05:00.000Z",
    steps: lastStep({
      kind: "wait",
      role: "wait",
      status: "pending",
      attempts: 0,
      wakeAt: "2026-11-10T12:05:00.000Z",
    }),
  },
  paused: {
    ...OPEN,
    status: "paused",
    leaseOwner: "worker-1:1",
    leaseUntil: "2026-11-10T12:00:30.000Z",
  },
  blocked: { ...OPEN, status: "blocked" },
};

/** The runs, the routes and the history of the versions, which the parts of a page read. */
const reading = () => {
  running({})();
  worker.use(
    getReadApplicationRoutesMockHandler(apiRoutes),
    http.get("*/projects/:projectId/repository/version-history", () =>
      HttpResponse.json({
        branch: "main",
        complete: true,
        versions: [{ version: 1, commit: "a".repeat(40), at: FROM, reasons: null }],
      }),
    ),
  );
};

/** What the project of the tests says itself, in the language of its author. */
const DATA = [
  project.name,
  ...project.environments.map((environment) => environment.name),
  ...project.applications.map((application) => application.name),
  ...workflows.workflows.map((workflow) => workflow.name),
  // Its Markdown, in pieces once drawn.
  ...apiRoutes.routes.flatMap((route) => [
    route.summary ?? "",
    ...(route.description ?? "").split("**"),
  ]),
].filter((said) => said !== "");

const FRENCH =
  /[àâçèéêëîïôùûœ]|\s[:;?!](?:\s|$)|\b(?:[cdjlmnst]|qu)['’][a-zà-ÿ]|\b(?:aucune?|brouillons?|ce|cette|colonnes?|dans|de|des|du|erreurs?|et|fichiers?|la|le|les|leurs?|lignes?|listes?|nouveau|nouvelle|ou|par|pas|pour|projets?|ses|son|sur|un|une|valeurs?|vers|vos|vous)\b/i;

/** Every text of the page and of the names, tooltips and hints of its elements, in French. */
function frenchOnPage(root: Element = document.body) {
  const texts: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const parent = walker.currentNode.parentElement;
    if (parent && !parent.closest("script, style, code, pre")) {
      texts.push(walker.currentNode.textContent ?? "");
    }
  }
  for (const element of root.querySelectorAll("*")) {
    for (const name of ["aria-label", "title", "placeholder", "alt", "aria-description"]) {
      texts.push(element.getAttribute(name) ?? "");
    }
  }
  return texts.filter((text) =>
    FRENCH.test(DATA.reduce((left, data) => left.replaceAll(data, "X"), text)),
  );
}

const [local, production] = project.environments as [Environment, Environment];

/** An API that reads and writes the rows of its tables (revision 15). */
const rows = () =>
  worker.use(
    getReadEnvironmentHealthMockHandler(healthFrom({ ...up, revision: 15 })),
    getReadEnvironmentTablesMockHandler(tables),
    getListEnvironmentRowsMockHandler(orderRows),
    getReadEnvironmentEngineMockHandler(engine),
  );

const ADA = { name: "Ada Lovelace", email: "ada@example.com" };
const HEAD = "aa11bb22cc33dd44ee55ff66aa77bb88cc99dd00";
const MIGRATION = "packages/db/migrations/20261215080000_orders/migration.sql";
const request = {
  number: 1,
  title: "Orders",
  source: "dev",
  target: "staging",
  state: "open",
  author: ADA,
  createdAt: FROM,
  mergedAt: null as string | null,
  closedAt: null as string | null,
  merge: null as unknown,
};
/** A merge request, what its branches hold, and the checks of its source. */
const requested =
  (more: Partial<typeof request> = {}, compared: object = {}, jobs: object[] = []) =>
  () => {
    const one = { ...request, ...more };
    const at = "*/projects/:projectId/merge-requests";
    worker.use(
      http.get(at, () => HttpResponse.json({ requests: [one] })),
      http.get(`${at}/:number`, () => HttpResponse.json(one)),
      http.get(`${at}/:number/comparison`, () =>
        HttpResponse.json({
          source: { name: "dev", head: HEAD },
          target: { name: "staging", head: null },
          base: null,
          state: "absent",
          conflicts: [],
          commits: {
            total: 2,
            items: [{ sha: HEAD, parents: [], author: ADA, date: FROM, subject: "feat: orders" }],
          },
          files: {
            total: 2,
            items: [{ path: "README.md", status: "renamed", from: "READ.md" }],
          },
          migrations: [
            {
              path: MIGRATION,
              warnings: [{ kind: "drop_column", path: MIGRATION, table: "orders", column: "note" }],
              unread: true,
            },
          ],
          ...compared,
        }),
      ),
      http.get(`${at}/:number/migration-check`, () =>
        HttpResponse.json({ state: "failed", on: "target", path: MIGRATION, message: "no table" }),
      ),
      http.get("*/projects/:projectId/repository/jobs", () => HttpResponse.json({ jobs })),
    );
  };
const REQUESTS: Record<string, () => void> = {
  open: requested(),
  "in conflict": requested({}, { state: "conflicts", conflicts: ["README.md"] }),
  merged: requested({
    state: "merged",
    mergedAt: TO,
    merge: { by: ADA, commit: HEAD, method: "fast_forward" },
  }),
  closed: requested({ state: "closed", closedAt: TO }),
};

/** A branch with a file of each kind that has a view of its own, and its drafts. */
const TABLE = "packages/db/src/tables/orders.table.ts";
const EVENT = "apps/api/src/orders/events/order-paid.event.ts";
const WORKFLOW = "apps/api/src/orders/workflows/ship-order.workflow.ts";
const FILES: Record<string, string> = {
  "apps/api/src/orders.ts": "export const rate = 1;\n",
  "docs/README.md": "# Orders\n",
  "docs/orders.csv": "id,total\n1,20\n",
  [TABLE]: `import { sql } from "drizzle-orm";
import { boolean, check, numeric, pgEnum, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { clientsTable } from "./clients.table";

export const ordersStatusEnum = pgEnum("orders_status", ["open", "paid"]);

export const ordersTable = snakeCase.table(
  "orders",
  {
    id: uuid().primaryKey().default(sql\`uuidv7()\`),
    note: text(),
    urgent: boolean().notNull().default(false),
    status: ordersStatusEnum().notNull().default("open"),
    total: numeric({ mode: "number" }).notNull(),
    tags: text().array(),
    client_id: uuid().references(() => clientsTable.id),
    created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("note_max_length", sql\`char_length(\${table.note}) <= 10\`),
    check("total_bounds", sql\`\${table.total} between 0 and 24\`),
  ],
);
`,
  [EVENT]: `import { defineEvent } from "@repo/workflow";
import { z } from "zod";

export const orderPaidEvent = defineEvent(
  "order.paid",
  z
    .object({
      code: z.string().min(3).max(80).regex(/^[A-Z]+$/).describe("Its code"),
      amount: z.number().min(0).multipleOf(5).default(5),
      at: z.iso.datetime().optional(),
      status: z.enum(["open", "paid"]),
      tags: z.array(z.string()).min(1),
      address: z.object({ city: z.string().refine((value) => value !== "") }),
    })
    .refine((value) => value.code !== "", "No code"),
  { description: "Order paid" },
);
`,
  [WORKFLOW]: `import { type Db, ordersTable } from "@repo/db";
import { emit, group, rollback, sleep, Step, waitFor, Workflow, WorkflowError } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import { eq } from "drizzle-orm";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";

@Workflow({ slug: "ship-order", name: "Ship", trigger: { type: "manual" }, emits: ["shipping.failed"] })
export class ShipOrderWorkflow {
  constructor(private readonly db: Db) {}

  async run(input: { order_id: string; items: string[] }) {
    const order = await this.order(input.order_id);
    await group("shipping", async () => {
      try {
        await this.label();
        await sleep("1h", { key: "cool_down" });
      } catch {
        await rollback();
        await emit("shipping.failed", { order_id: input.order_id });
      }
    });
    for (const item of input.items) {
      await this.reserve(item);
    }
    const paid = await waitFor(orderPaidEvent, { timeout: "1d" });
    if (input.order_id === "") {
      throw new WorkflowError(400, "No order");
    }
    await this.mark(order.id);
    return { order_id: input.order_id, paid };
  }

  @Step()
  async order(orderId: string) {
    const [order] = await this.db.select().from(ordersTable).where(eq(ordersTable.id, orderId)).limit(1);
    if (!order) throw new WorkflowError(404, "Order not found");
    return order;
  }

  @Step({ attempts: 3, backoff: "2s" })
  async label() {
    return httpRequest({ method: "POST", url: "https://carrier.example/labels", body: { a: 1 } });
  }

  @Step({ onFailure: { action: "skip", value: null } })
  async reserve(item: string) {
    return { item };
  }

  @Step({ transactional: true })
  async mark(orderId: string) {
    await this.db.update(ordersTable).set({ note: "sent" }).where(eq(ordersTable.id, orderId));
  }
}
`,
};
const entries: Record<string, { name: string; path: string; type: string; size: number | null }[]> =
  {
    "": ["apps", "docs"].map((name) => ({ name, path: name, type: "folder", size: null })),
    docs: ["README.md", "orders.csv"].map((name) => ({
      name,
      path: `docs/${name}`,
      type: "file",
      size: 12,
    })),
  };
const FAILED_CHECKS = {
  id: "0198f0b2-0000-7000-8000-0000000000d2",
  kind: "checks",
  branch: "main",
  commit: HEAD,
  status: "failed",
  createdAt: FROM,
  startedAt: FROM,
  endedAt: TO,
  steps: [
    { name: "install", status: "failed", startedAt: FROM, endedAt: TO, exitCode: 1, output: "" },
  ],
};
const branched = () => {
  const at = "*/projects/:projectId/repository";
  worker.use(
    http.get(at, () =>
      HttpResponse.json({
        ...linkedRepository,
        workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
      }),
    ),
    http.get(`${at}/drafts`, () =>
      HttpResponse.json({
        branch: "main",
        head: HEAD,
        drafts: (["modified", "added", "deleted"] as const).map((kind) => ({
          path: `apps/api/src/${kind}.ts`,
          kind,
          base: HEAD,
          baseSha: kind === "added" ? null : HEAD,
          updatedAt: FROM,
          stale: kind === "modified",
          conflicted: false,
        })),
      }),
    ),
    http.get(`${at}/drafts/gone`, () =>
      HttpResponse.json({ branches: [{ branch: "gone", files: 2, updatedAt: FROM }] }),
    ),
    http.get(`${at}/drafts/file`, () =>
      HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 }),
    ),
    http.get(`${at}/index`, () =>
      HttpResponse.json({
        branch: "main",
        head: HEAD,
        truncated: true,
        elements: [],
        problems: [
          {
            severity: "warning",
            code: "workflow-in-no-module",
            ...said("problem.inNoModule", { class: "OrderWorkflow" }),
            path: "apps/api/src/orders/order.workflow.ts",
          },
        ],
      }),
    ),
    http.get(`${at}/jobs`, () => HttpResponse.json({ jobs: [FAILED_CHECKS] })),
    http.get(`${at}/tree`, ({ request: asked }) => {
      const path = new URL(asked.url).searchParams.get("path") ?? "";
      return HttpResponse.json({ branch: "main", path, entries: entries[path] ?? [] });
    }),
    http.get(`${at}/file`, ({ request: asked }) => {
      const path = new URL(asked.url).searchParams.get("path")!;
      const content = FILES[path] ?? "export {};\n";
      return HttpResponse.json({
        branch: "main",
        path,
        sha: HEAD,
        commit: HEAD,
        size: content.length,
        encoding: "utf-8",
        content,
      });
    }),
  );
};

type Clicks = (readonly [role: "button" | "tab" | "menuitem", name: string | RegExp])[];

/** What opens in the view of a file: each part of a workflow, what is set on a column or a field. */
const IN_FILES: Record<string, Record<string, Clicks>> = {
  [WORKFLOW]: {
    "its flowchart": [
      ["button", /^order /],
      ["button", /^label /],
      ["button", /^cool_down /],
      ["button", /^reserve /],
      ["button", /^mark /],
      ["button", /^wait:/],
      ["button", /^Emit /],
      ["button", /^For each /],
    ],
    "what is added to it": [
      ["button", "Stack"],
      ["button", /^label /],
      ["button", "Add a part after label"],
    ],
    "its stack": [["button", "Stack"]],
    "its settings": [["tab", "Settings"]],
    "its documentation": [["tab", "Documentation"]],
  },
  [TABLE]: {
    "a constraint": [["button", "Constraints of note"]],
    "a default": [["button", "Default value of status"]],
    "a new column": [["button", "Add a column"]],
  },
  [EVENT]: {
    "its tabs": [
      ["tab", /^Starts/],
      ["tab", /^Awaited by/],
    ],
    "the constraints of a text": [["button", "Constraints of code"]],
    "the constraints of a list": [["button", "Constraints of tags"]],
    "a documentation": [["button", "Documentation of code"]],
  },
};

const PAGES: {
  path: string;
  heading: string | RegExp;
  region?: string;
  given?: () => void;
  called?: string;
  /** What is clicked then, one after the other: each part it opens is read too. */
  clicks?: Clicks;
  /** The button that opens, once in English, a part the page does not show at first. */
  opens?: string | RegExp;
}[] = [
  { path: "/", heading: "Projects" },
  { path: "/projects/new", heading: "New project" },
  { path: `/projects/${project.slug}`, heading: project.name },
  { path: `/projects/${project.slug}/settings`, heading: "Project settings" },
  {
    path: `/projects/${project.slug}/settings?tab=repository`,
    heading: "Project settings",
  },
  // Local, read by the browser, and one deployed by hand: their forms differ.
  {
    path: `/projects/${project.slug}/environments/${local.slug}/settings`,
    heading: `Edit environment ${local.name}`,
  },
  {
    path: `/projects/${project.slug}/environments/${production.slug}/settings`,
    heading: `Edit environment ${production.name}`,
  },
  {
    path: `/projects/${project.slug}/environments/${local.slug}/monitoring`,
    heading: "Monitoring",
  },
  {
    path: `/projects/${project.slug}/environments/${local.slug}/monitoring`,
    heading: "Monitoring",
    given: counting,
  },
  ...(["workflows", "events", "flux"] as const).map((page) => ({
    path: `/projects/${project.slug}/environments/${local.slug}/${page}`,
    heading: { workflows: "Workflows", events: "Events", flux: "Flow" }[page],
    given: counting,
  })),
  {
    path: `/projects/${project.slug}/environments/${local.slug}/flux?sel=${encodeURIComponent(`wf:${project.applications[0]!.slug}/fulfill-order`)}`,
    heading: "Flow",
    given: counting,
  },
  // The list with a run beside it, then the page of a run in each state.
  {
    path: `/projects/${project.slug}/environments/${local.slug}/runs?run=${RUN}`,
    heading: "Runs",
    given: running({}),
  },
  ...Object.entries(RUNS).map(([called, changes]) => ({
    path: `/projects/${project.slug}/environments/${local.slug}/runs/${RUN}`,
    heading: /^fulfill-order/,
    given: running(changes),
    called,
  })),
  { path: `/projects/${project.slug}/environments/${local.slug}`, heading: "Dashboard" },
  {
    path: `/projects/${project.slug}/environments/${local.slug}`,
    heading: "Dashboard",
    given: counting,
  },
  // One in a request and one that lasts, in each of their parts; then each part of an API.
  ...["pay-order", "fulfill-order"].flatMap((slug) =>
    WORKFLOW_TABS.map((tab) => ({
      path: `/projects/${project.slug}/environments/${local.slug}/workflows/${slug}?tab=${tab}`,
      heading: slug,
      given: reading,
    })),
  ),
  ...APPLICATION_TABS.map((tab) => ({
    path: `/projects/${project.slug}/environments/${local.slug}/apps/${project.applications[0]!.slug}?tab=${tab}`,
    heading: project.applications[0]!.name,
    given: reading,
  })),
  // Its data, with the panel of a row, a new one, the filters and what is pasted; then its schema
  // and its engine.
  ...[undefined, /^Open the row/, "Add a row", "Add in bulk", "Filter"].map((opens) => ({
    path: `/projects/${project.slug}/environments/${local.slug}/database`,
    heading: "Database",
    given: rows,
    called: opens === undefined ? "its data" : `then ${String(opens)}`,
    ...(opens === undefined ? {} : { opens }),
  })),
  ...["mcd", "engine"].map((tab) => ({
    path: `/projects/${project.slug}/environments/${local.slug}/database?tab=${tab}`,
    heading: "Database",
    given: rows,
  })),
  // The list and a new request, one in each state, then each tab of an open one and its dialogs.
  ...[undefined, "New request"].map((opens) => ({
    path: `/projects/${project.slug}/merge-requests`,
    heading: "Merge requests",
    given: requested(),
    called: opens ?? "the list",
    ...(opens === undefined ? {} : { opens }),
  })),
  ...Object.entries(REQUESTS).map(([called, given]) => ({
    path: `/projects/${project.slug}/merge-requests/1`,
    heading: /^Orders/,
    given,
    called,
  })),
  ...MERGE_REQUEST_TABS.map((tab) => ({
    path: `/projects/${project.slug}/merge-requests/1?tab=${tab}`,
    heading: /^Orders/,
    given: requested(),
    called: `its ${tab}`,
  })),
  ...["Merge", "Close the request"].map((opens) => ({
    path: `/projects/${project.slug}/merge-requests/1`,
    heading: /^Orders/,
    given: requested(),
    called: `then ${opens}`,
    opens,
  })),
  // The home of the editor and its windows, then a file of each kind.
  ...[undefined, "Open the changes", "Move to…", "Discard"].map((opens) => ({
    path: `/projects/${project.slug}/editor`,
    heading: "Editor",
    given: branched,
    called: opens ?? "its home",
    ...(opens === undefined ? {} : { opens }),
  })),
  ...Object.keys(FILES).map((path) => ({
    path: `/projects/${project.slug}/editor?path=${path}`,
    heading: path.slice(path.lastIndexOf("/") + 1),
    given: branched,
  })),
  // Each part of a workflow in its drawer, its settings, its documentation; what is in a table, an
  // event; then the windows that create one of each.
  ...[WORKFLOW, TABLE, EVENT].flatMap((path) =>
    Object.entries(IN_FILES[path]!).map(([called, clicks]) => ({
      path: `/projects/${project.slug}/editor?path=${path}`,
      heading: path.slice(path.lastIndexOf("/") + 1),
      given: branched,
      called,
      clicks,
    })),
  ),
  ...["workflow", "function", "event", "table"].map((kind) => ({
    path: `/projects/${project.slug}/editor`,
    heading: "Editor",
    given: branched,
    called: `a new ${kind}`,
    clicks: [["button", `New ${kind}`]] satisfies Clicks,
  })),
  { path: "/help/versions", heading: "How versions work" },
  { path: "/settings", heading: "Settings" },
];

describe("in English", () => {
  it("is what a new viewer reads", async () => {
    const { getByRole } = await renderApp("/settings", { language: "default" });
    await expect.element(getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
    expect(document.documentElement.lang).toBe("en");
    await expect.element(getByRole("combobox", { name: "Language" })).toHaveValue("en");
  });

  for (const { path, heading, region, given, called, opens, clicks = [] } of PAGES) {
    it(`${path}${region ? `, ${region}` : ""}${given ? `, ${called ?? "counting its runs"}` : ""}, says nothing in French`, async () => {
      worker.use(
        http.get("*/projects/:projectId/repository", () => HttpResponse.json(linkedRepository)),
      );
      given?.();
      const { getByRole, queryClient } = await renderApp(path);
      await expect.element(getByRole("heading", { level: 1 })).toBeVisible();
      // All it reads is there: what comes late has its texts too.
      await expect.poll(() => queryClient.isFetching()).toBe(0);
      // The same page in French is seen as such: the check would otherwise prove nothing.
      expect(frenchOnPage()).not.toEqual([]);

      setPreferences({ language: "en" });
      await showLanguage("en");
      await expect.element(getByRole("heading", { level: 1, name: heading })).toBeVisible();

      if (opens !== undefined) {
        await getByRole("button", { name: opens, exact: true }).first().click();
        await expect
          .element(
            getByRole("button", {
              name: /^(?:Back|Close|Cancel|Add the filter|Keep the drafts)$/,
            }).first(),
          )
          .toBeVisible();
      }

      const part = region && getByRole("region", { name: region, exact: true });
      // A heading may read the same in both languages: wait for the part itself.
      if (part) await expect.element(part).toBeVisible();
      const root = part ? (part.element() as Element) : undefined;
      await expect.poll(() => frenchOnPage(root).filter((text) => text !== "Français")).toEqual([]);

      for (const [role, name] of clicks) {
        await getByRole(role, { name, exact: true }).first().click();
        await expect
          .poll(() => frenchOnPage(root), { message: `after ${String(name)}` })
          .toEqual([]);
      }
    });
  }
});
