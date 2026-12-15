import { describe, expect, it } from "vitest";

import type { AdminWorkflows, EnvironmentHealth } from "#src/api/generated/api.schemas";
import { type EnvironmentReading, retiringOf } from "#src/lib/retiring";
import { health } from "#src/test-fixtures";

const up = (revision: number): EnvironmentHealth => ({
  ...health,
  environment: { ...health.environment, revision } as EnvironmentHealth["environment"],
});
const none: EnvironmentHealth = { ...health, environment: { state: "none" } };
const unread: EnvironmentHealth = {
  ...health,
  environment: { state: "unread", message: "No API of the environment answers" },
};

/** The workflows of an environment, ship-order with `unfinished` runs on its version 1. */
const shipOrder = (unfinished: number | undefined): AdminWorkflows => ({
  workflows: [
    {
      slug: "ship-order",
      name: "Expédier une commande",
      enabled: true,
      currentVersion: 2,
      versions: [
        { version: 2, status: "active", trigger: "event", createdAt: null, unfinished: 0 },
        {
          version: 1,
          status: "draining",
          trigger: "event",
          createdAt: null,
          ...(unfinished === undefined ? {} : { unfinished }),
        },
      ],
      runs: {},
    },
  ],
});

const reading = (
  name: string,
  data: EnvironmentHealth | "failed" | undefined,
  workflows?: AdminWorkflows | "failed",
): EnvironmentReading => ({
  name,
  health: data === "failed" ? { isError: true } : { data, isError: false },
  workflows: workflows === "failed" ? { isError: true } : { data: workflows, isError: false },
});

describe("retiringOf", () => {
  it("proposes a version no unfinished run uses, in every environment read", () => {
    expect(
      retiringOf("ship-order", 1, [
        reading("Local", up(14), shipOrder(0)),
        reading("Production", up(14), shipOrder(undefined)),
      ]),
    ).toEqual({ kind: "retirable" });
    // A workflow an environment never ran: nothing uses its version there.
    expect(retiringOf("ship-order", 1, [reading("Local", up(14), { workflows: [] })])).toEqual({
      kind: "retirable",
    });
  });

  it("leaves out an environment with no API, which the tool does not read", () => {
    expect(
      retiringOf("ship-order", 1, [
        reading("Local", none),
        reading("Production", up(14), shipOrder(0)),
      ]),
    ).toEqual({ kind: "retirable" });
  });

  it("drains while runs use it anywhere, whatever the others say", () => {
    expect(
      retiringOf("ship-order", 1, [
        reading("Local", "failed"),
        reading("Production", up(14), shipOrder(3)),
      ]),
    ).toEqual({ kind: "draining" });
  });

  it("waits for an environment that does not answer, or too old to count by version", () => {
    expect(
      retiringOf("ship-order", 1, [
        reading("Local", "failed"),
        reading("Dev", unread),
        reading("Staging", up(14), "failed"),
        reading("Production", up(13), shipOrder(0)),
      ]),
    ).toEqual({
      kind: "waiting",
      environments: [
        { name: "Local", why: "ne répond pas" },
        { name: "Dev", why: "ne répond pas" },
        { name: "Staging", why: "ne répond pas" },
        {
          name: "Production",
          why: "ne compte pas encore ses runs par version : mettez à jour le code de l'outil, dans les réglages du projet",
        },
      ],
    });
  });

  it("says nothing while an environment is read", () => {
    expect(
      retiringOf("ship-order", 1, [
        reading("Local", undefined),
        reading("Production", up(14), shipOrder(0)),
      ]),
    ).toEqual({ kind: "reading" });
    expect(retiringOf("ship-order", 1, [reading("Local", up(14), undefined)])).toEqual({
      kind: "reading",
    });
  });
});
