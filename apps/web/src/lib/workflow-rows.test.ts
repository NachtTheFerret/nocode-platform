import { describe, expect, it } from "vitest";

import type { EnvironmentPlan } from "#src/api/generated/api.schemas";

type AdminApp = NonNullable<EnvironmentPlan["applications"][number]["plan"]>;
import {
  chainOrder,
  currentReadTriggerOf,
  currentVersionOf,
  httpTriggerOf,
  triggerText,
  workflowGroups,
} from "#src/lib/workflow-rows";

const api = {
  id: "0198f0b2-0000-7000-8000-0000000000f1",
  slug: "api",
  name: "API principale",
  type: "api" as const,
  group: null,
  missingSince: null,
  upcoming: false,
};
const shipping = {
  id: "0198f0b2-0000-7000-8000-0000000000f2",
  slug: "shipping",
  name: "Expéditions",
  type: "api" as const,
  group: null,
  missingSince: null,
  upcoming: false,
};

/** A workflow of a description, its current version started by `trigger`, emitting `emits`. */
const described = (
  slug: string,
  trigger: AdminApp["workflows"][number]["versions"][number]["trigger"],
  emits: string[] = [],
  inRequest = false,
): AdminApp["workflows"][number] => ({
  slug,
  name: `Le workflow ${slug}`,
  version: 1,
  inRequest,
  versions: [{ version: 1, trigger, emits, waits: [] }],
});

const planOf = (...apps: [typeof api, AdminApp["workflows"]][]): EnvironmentPlan => ({
  applications: apps.map(([application, workflows]) => ({
    applicationId: application.id,
    source: "live",
    readAt: "2026-11-12T09:00:00.000Z",
    plan: {
      id: application.slug,
      port: 3000,
      serves: { root: true, modules: [] },
      workflows,
      events: [],
    },
  })),
});

describe("the trigger of a workflow, in words", () => {
  it("says a call, an event, a schedule, and what it does not know", () => {
    expect(triggerText({ type: "http", method: "POST", path: "/orders" })).toBe(
      "Appel HTTP POST /orders",
    );
    expect(triggerText({ type: "event", event: "order.created" })).toBe("Événement order.created");
    expect(triggerText("http")).toBe("Appel HTTP");
    expect(triggerText("cron")).toBe("Planifié");
    expect(triggerText("table")).toBe("Changement de table");
    expect(triggerText("discord")).toBe("Message Discord");
    expect(triggerText("webhook")).toBe("Autre déclencheur");
  });
});

describe("the order of the chain", () => {
  it("puts each workflow called over HTTP first, followed by those it wakes, depth first, each once", () => {
    const rows = [
      { slug: "ship-order", http: false, wakes: [] },
      { slug: "create-order", http: true, wakes: ["fulfill-order"] },
      { slug: "fulfill-order", http: false, wakes: ["ship-order", "label-order"] },
      { slug: "label-order", http: false, wakes: [] },
      { slug: "nightly-report", http: false, wakes: [] },
      { slug: "pay-order", http: true, wakes: ["ship-order"] },
    ];

    const ordered = chainOrder(
      rows,
      (row) => row.http,
      (row) => row.wakes,
    ).map((row) => row.slug);

    expect(ordered).toEqual([
      "create-order",
      "fulfill-order",
      "label-order",
      "ship-order",
      "pay-order",
      "nightly-report",
    ]);
  });
});

describe("the current version of a workflow", () => {
  it("is the one its description names, else its last one", () => {
    const workflow = {
      ...described("pay-order", { type: "http", method: "POST", path: "/orders/{id}/pay" }),
      version: 2,
      versions: [
        { version: 1, trigger: { type: "event", event: "order.created" }, emits: [], waits: [] },
        {
          version: 2,
          trigger: { type: "http", method: "POST", path: "/orders/{id}/pay" },
          emits: [],
          waits: [],
        },
      ],
    };

    expect(currentVersionOf(workflow)?.version).toBe(2);
    expect(currentVersionOf({ ...workflow, version: 3 })?.version).toBe(2);
    expect(currentVersionOf({ ...workflow, versions: [] })).toBeUndefined();
  });

  it("gives the route of a version called over HTTP, and nothing for another", () => {
    expect(httpTriggerOf({ trigger: { type: "http", method: "POST", path: "/orders" } })).toEqual({
      method: "POST",
      path: "/orders",
    });
    expect(httpTriggerOf({ trigger: { type: "http" } })).toBeUndefined();
    expect(httpTriggerOf({ trigger: { type: "event", event: "order.created" } })).toBeUndefined();
    expect(httpTriggerOf(undefined)).toBeUndefined();
  });

  it("gives what starts the current version the database keeps", () => {
    const read = {
      slug: "old-sync",
      name: "Ancienne synchro",
      enabled: true,
      currentVersion: 3,
      versions: [
        { version: 1, status: "retired", trigger: "event", createdAt: null },
        { version: 3, status: "active", trigger: "cron", createdAt: null },
      ],
      runs: {},
    };

    expect(currentReadTriggerOf(read)).toBe("cron");
    expect(currentReadTriggerOf({ ...read, currentVersion: 2 })).toBeUndefined();
    expect(currentReadTriggerOf(undefined)).toBeUndefined();
  });
});

describe("the groups of the workflows", () => {
  it("puts each workflow under the first application declared that describes it, then the rest", () => {
    const groups = workflowGroups({
      applications: [api, shipping],
      plan: planOf(
        [
          api,
          [
            described("fulfill-order", { type: "event", event: "order.created" }, ["order.paid"]),
            described(
              "create-order",
              { type: "http", method: "POST", path: "/orders" },
              ["order.created"],
              true,
            ),
          ],
        ],
        [
          shipping,
          [
            described("ship-order", { type: "event", event: "order.paid" }),
            described("fulfill-order", { type: "event", event: "x" }),
          ],
        ],
      ),
      workflows: {
        workflows: [
          {
            slug: "fulfill-order",
            name: "Préparer",
            enabled: true,
            currentVersion: 1,
            versions: [],
            runs: {},
            recent: { hours: 24, since: null, runs: 10, failed: 2 },
            lastRunAt: "2026-11-12T08:00:00.000Z",
            lastFailedAt: "2026-11-12T07:00:00.000Z",
          },
          {
            slug: "old-sync",
            name: "Ancienne synchro",
            enabled: false,
            currentVersion: 3,
            versions: [
              { version: 1, status: "retired", trigger: "cron", createdAt: null },
              { version: 3, status: "active", trigger: "cron", createdAt: null },
            ],
            runs: {},
          },
        ],
      },
      health: undefined,
    });

    expect(
      groups.map((group) => [group.application?.slug ?? null, group.rows.map((row) => row.slug)]),
    ).toEqual([
      ["api", ["create-order", "fulfill-order"]],
      ["shipping", ["ship-order"]],
      [null, ["old-sync"]],
    ]);
    const [create, fulfill] = groups[0]!.rows;
    expect(create).toMatchObject({ trigger: "Appel HTTP POST /orders", inRequest: true });
    expect(fulfill).toMatchObject({
      trigger: "Événement order.created",
      recent: { hours: 24, runs: 10, failed: 2 },
      lastFailedAt: "2026-11-12T07:00:00.000Z",
    });
    expect(groups[2]!.rows[0]).toMatchObject({
      trigger: "Planifié",
      version: 3,
      older: 1,
      versions: [3, 1],
      enabled: false,
    });
  });
});
