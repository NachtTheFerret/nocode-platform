import { type AdminApp, type AdminMeta, adminRowSchema, type AdminWorkflows } from "@repo/schemas";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AdminReader, type AdminTarget } from "./admin-reader";
import { type Deployed, EnvironmentReader } from "./environment-reader";
import { EnvironmentError } from "./errors";

const API = "http://localhost:3000";
const params = {
  projectId: "0198f0b2-0000-7000-8000-000000000001",
  environmentId: "0198f0b2-0000-7000-8000-000000000002",
};
const APPLICATION = "0198f0b2-0000-7000-8000-000000000006";

const meta: AdminMeta = {
  api: "admin",
  version: 1,
  revision: 2,
  features: ["meta", "workflows.counts", "meta.app", "app"],
  limits: { runs: 100, steps: 2000 },
  now: null,
  app: { id: "api" },
};
const app: AdminApp = {
  id: "api",
  port: 3000,
  serves: { root: true, modules: [] },
  workflows: [],
  events: [],
};
const workflows: AdminWorkflows = { workflows: [] };
const answers: Record<string, unknown> = { meta, app, workflows };

/**
 * An environment of one API, read through a transport of the test: what it was asked, the
 * descriptions it kept, the one it gives as kept.
 */
function environment({
  transport,
  target = async () => ({ url: API, key: "key" }),
  stored = null,
}: {
  transport?: (target: AdminTarget, url: URL) => Promise<Response>;
  target?: () => Promise<AdminTarget>;
  stored?: { plan: AdminApp; readAt: Date } | null;
} = {}) {
  const asked: string[] = [];
  const admin = new AdminReader({
    transport: async (to, url) => {
      const path = url.pathname.replace(/^\/admin\/v1\//, "");
      asked.push(path);
      if (transport) {
        return transport(to, url);
      }
      const body = answers[path];
      return body === undefined
        ? Response.json({ statusCode: 404 }, { status: 404 })
        : Response.json(body);
    },
  });
  const kept = vi.fn(async () => stored);
  const keepPlan = vi.fn(async () => {});
  const deployed: Deployed = {
    deploymentId: "deployment",
    applicationId: APPLICATION,
    slug: "api",
    name: "API",
    type: "api",
    url: API,
    target,
    kept,
  };
  /** What the environment deploys: a test may deploy it again under another id. */
  const deployments = [deployed];
  const reader = new EnvironmentReader({ admin, deployed: async () => deployments, keepPlan });
  return { admin, asked, deployments, kept, keepPlan, reader };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the descriptions an environment reader keeps", () => {
  it("keeps a description once for each time it reads it, not at each health", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { asked, keepPlan, reader } = environment();

    const first = await reader.health(params);
    // Past the 5 s of a health, within the minute the description of an app is held.
    vi.setSystemTime(Date.now() + 6000);
    const second = await reader.health(params);

    expect(second.checkedAt).not.toBe(first.checkedAt);
    expect(asked.filter((path) => path === "app")).toHaveLength(1);
    expect(keepPlan).toHaveBeenCalledTimes(1);
    expect(keepPlan).toHaveBeenCalledWith("deployment", API, app);
  });

  it("keeps it again once the reader read it again, and once forgotten", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { keepPlan, reader } = environment();

    await reader.plan(params);
    // Past the minute: the description is asked again, and kept with when it was read.
    vi.setSystemTime(Date.now() + 61_000);
    await reader.plan(params);
    reader.forget();
    await reader.plan(params);

    expect(keepPlan).toHaveBeenCalledTimes(3);
  });

  it("forgets the reads it kept once it no longer holds them: a deployment made again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { deployments, keepPlan, reader } = environment();
    const remembered = () => [...reader["keptAt"].keys()];

    await reader.plan(params);
    // Deployed again under another id, as Dev does: the first id is listed no more.
    deployments[0] = { ...deployments[0]!, deploymentId: "again" };
    await reader.plan(params);
    const within = remembered();
    vi.setSystemTime(Date.now() + 61_000);
    await reader.plan(params);

    expect(keepPlan).toHaveBeenCalledTimes(3);
    // Within the minute the reader still holds the first read; past it, only the one of now.
    expect(within).toEqual(["deployment", "again"]);
    expect(remembered()).toEqual(["again"]);
  });

  it("reads what it kept only when the app gives nothing now", async () => {
    const { admin, kept, reader } = environment();

    await reader.read(params, (target) => admin.meta(target));
    const health = await reader.health(params);
    const plan = await reader.plan(params);

    expect(health.applications[0]).toMatchObject({ state: "up" });
    expect(plan.applications[0]).toMatchObject({ source: "live", plan: app });
    expect(kept).not.toHaveBeenCalled();
  });

  it("gives what it kept, with when, when the app does not answer", async () => {
    const readAt = new Date("2026-11-20T10:00:00.000Z");
    const { kept, reader } = environment({
      transport: async () => {
        throw new EnvironmentError("unreachable", `${API} cannot be reached: ECONNREFUSED`);
      },
      stored: {
        plan: { ...app, workflows: [{ ...workflow("ship-order"), inRequest: false }] },
        readAt,
      },
    });

    const health = await reader.health(params);
    const plan = await reader.plan(params);

    expect(health.applications[0]).toMatchObject({ state: "unreachable" });
    expect(plan.applications[0]).toMatchObject({
      source: "kept",
      readAt: readAt.toISOString(),
      problem: "unreachable",
    });
    expect(kept).toHaveBeenCalledTimes(2);
  });
});

describe("the health an environment reader shares", () => {
  it("reads it again once forgotten, and shares nothing a read started before gives", async () => {
    let key = "old";
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { asked, reader } = environment({
      target: async () => ({ url: API, key }),
      // The old key is refused, and late: after the read with the new one.
      transport: async (target, url) => {
        if (target.key === "old") {
          await gate;
          return Response.json({ statusCode: 401 }, { status: 401 });
        }
        const body = answers[url.pathname.replace(/^\/admin\/v1\//, "")];
        return body === undefined
          ? Response.json({ statusCode: 404 }, { status: 404 })
          : Response.json(body);
      },
    });

    const stale = reader.health(params);
    // Its meta asked with the old key: the key changes now.
    await vi.waitFor(() => expect(asked).toContain("meta"));
    reader.forgetHealth(params.environmentId);
    key = "new";
    const fresh = await reader.health(params);
    release();

    expect((await stale).applications[0]).toMatchObject({ state: "refused" });
    expect(fresh.applications[0]).toMatchObject({ state: "up" });
    // Within its 5 s, the health shared is the one read with the new key.
    expect((await reader.health(params)).applications[0]).toMatchObject({ state: "up" });
  });
});

describe("the health an environment reader gives", () => {
  // First pass of the staging test of 2026-12-13: an API of Dev that restarted was said to answer
  // from its meta of the minute before, while its runs did not read (ECONNREFUSED).
  it("says an API that stopped answering does not answer, within the minute its meta is known", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let down = false;
    const { reader } = environment({
      transport: async (_target, url) => {
        if (down) {
          throw new EnvironmentError("unreachable", "connect ECONNREFUSED 127.0.0.1:3000");
        }
        const body = answers[url.pathname.replace(/^\/admin\/v1\//, "")];
        return body === undefined
          ? Response.json({ statusCode: 404 }, { status: 404 })
          : Response.json(body);
      },
    });
    expect((await reader.health(params)).applications[0]).toMatchObject({ state: "up" });

    down = true;
    // Past the 5 s of a health, within the minute its meta is held.
    vi.setSystemTime(Date.now() + 6000);
    const health = await reader.health(params);

    expect(health.applications[0]).toMatchObject({
      state: "unreachable",
      message: "connect ECONNREFUSED 127.0.0.1:3000",
    });
    expect(health.environment.state).toBe("unread");
  });
});

describe("the processes an environment reader counts", () => {
  it("counts the processes of an API that still run, from revision 12", async () => {
    const at = "2026-12-14T10:00:00.000Z";
    const row = (id: string, app: string, running: boolean) => ({
      id,
      app,
      commit: null,
      description: null,
      startedAt: at,
      seenAt: at,
      running,
    });
    const { reader, asked } = environment({
      transport: async (_target, url) => {
        const path = url.pathname.replace(/^\/admin\/v1\//, "");
        if (path === "meta") {
          return Response.json({
            ...meta,
            revision: 12,
            features: [...meta.features, "instances"],
          });
        }
        if (path === "instances") {
          return Response.json({
            now: at,
            instances: [
              row("1", "api", true),
              row("2", "api", true),
              row("3", "api", false),
              row("4", "worker", true),
            ],
          });
        }
        const body = answers[path];
        return body === undefined
          ? Response.json({ statusCode: 404 }, { status: 404 })
          : Response.json(body);
      },
    });

    // Its own app only, and those seen within the last 30 s.
    expect((await reader.health(params)).applications[0]).toMatchObject({
      state: "up",
      instances: 2,
    });
    expect(asked).toContain("instances");
  });

  it("gives no count for an API before revision 12, and asks nothing", async () => {
    const { reader, asked } = environment();
    const [application] = (await reader.health(params)).applications;
    expect(application).toMatchObject({ state: "up" });
    expect(application).not.toHaveProperty("instances");
    expect(asked).not.toContain("instances");
  });
});

describe("the API an environment reader reads the runs through (ADR 0032)", () => {
  const nest = "http://localhost:3001";
  const python = "http://localhost:3002";

  /**
   * An environment of two APIs: one of the tool, and one of another kind that lists its features
   * and serves no runs, at a higher revision.
   */
  function mixed() {
    const asked: string[] = [];
    const admin = new AdminReader({
      transport: async (to, url) => {
        const path = url.pathname.replace(/^\/admin\/v1\//, "");
        asked.push(`${to.url} ${path}`);
        if (to.url === python) {
          if (path === "meta") {
            return Response.json({
              ...meta,
              revision: 20,
              features: ["meta", "meta.app", "metrics", "logs", "explicit"],
              app: { id: "python" },
            });
          }
          return Response.json({ statusCode: 404 }, { status: 404 });
        }
        const body = answers[path];
        return body === undefined
          ? Response.json({ statusCode: 404 }, { status: 404 })
          : Response.json(body);
      },
    });
    const deployments: Deployed[] = [
      { url: python, slug: "python", applicationId: "0198f0b2-0000-7000-8000-000000000007" },
      { url: nest, slug: "api", applicationId: APPLICATION },
    ].map(({ url, slug, applicationId }, index) => ({
      deploymentId: `deployment-${index}`,
      applicationId,
      slug,
      name: slug,
      type: "api",
      url,
      target: async () => ({ url, key: "key" }),
      kept: async () => null,
    }));
    const reader = new EnvironmentReader({
      admin,
      deployed: async () => deployments,
      keepPlan: async () => {},
    });
    return { asked, reader };
  }

  it("reads them through an API that serves them, not one of a higher revision that does not", async () => {
    const { asked, reader } = mixed();
    const health = await reader.health(params);

    expect(health.environment).toMatchObject({ state: "up", reader: APPLICATION });
    expect(asked).not.toContain(`${python} workflows`);
  });

  it("says the features each API lists", async () => {
    const { reader } = mixed();
    const { applications } = await reader.health(params);

    expect(applications.map((application) => application.features)).toEqual([
      ["meta", "meta.app", "metrics", "logs", "explicit"],
      meta.features,
    ]);
  });
});

/** A workflow as a description gives it. */
function workflow(slug: string): AdminApp["workflows"][number] {
  return {
    slug,
    name: slug,
    version: 1,
    inRequest: false,
    versions: [
      { version: 1, trigger: { type: "event", event: "order.created" }, emits: [], waits: [] },
    ],
  };
}

describe("a write an environment reader sends", () => {
  const first = "http://localhost:3001";
  const second = "http://localhost:3002";

  /**
   * An environment of two APIs of the same app: what each was asked, the first one down
   * (`down`), or answering its meta and never a write (`mute`), as one whose time runs out.
   */
  function twoApis(firstIs: "down" | "mute") {
    const asked: string[] = [];
    const admin = new AdminReader({
      transport: async (to, url, sent) => {
        asked.push(`${sent?.method ?? "GET"} ${url.href}`);
        if (to.url === first && (firstIs === "down" || sent)) {
          throw new EnvironmentError("unreachable", `${first} did not answer within 5 s`);
        }
        return sent ? Response.json({ row: { id: 1 } }, { status: 201 }) : Response.json(meta);
      },
    });
    const deployments: Deployed[] = [first, second].map((url, index) => ({
      deploymentId: `deployment-${index}`,
      applicationId: APPLICATION,
      slug: "api",
      name: "API",
      type: "api",
      url,
      target: async () => ({ url, key: "key" }),
      kept: async () => null,
    }));
    const reader = new EnvironmentReader({
      admin,
      deployed: async () => deployments,
      keepPlan: async () => {},
    });
    const write = () =>
      reader.write(params, (target) =>
        admin.send(target, "POST", "tables/orders/rows", { values: {} }, adminRowSchema),
      );
    return { asked, write };
  }

  it("goes to the API a read finds: the next one when the first does not answer", async () => {
    const { asked, write } = twoApis("down");

    await expect(write()).resolves.toEqual({ row: { id: 1 } });

    expect(asked).toEqual([
      `GET ${first}/admin/v1/meta`,
      `GET ${second}/admin/v1/meta`,
      `POST ${second}/admin/v1/tables/orders/rows`,
    ]);
  });

  it("is never sent again, to another API either, once sent without an answer", async () => {
    const { asked, write } = twoApis("mute");

    await expect(write()).rejects.toThrow(`${first} did not answer within 5 s`);

    // It may have been made: sent again, it would be made twice.
    expect(asked).toEqual([
      `GET ${first}/admin/v1/meta`,
      `POST ${first}/admin/v1/tables/orders/rows`,
    ]);
  });
});

describe("one API of an environment", () => {
  function reading() {
    const { admin, asked, deployments } = environment();
    const web: Deployed = {
      ...deployments[0]!,
      deploymentId: "web",
      applicationId: "0198f0b2-0000-7000-8000-000000000007",
      slug: "site",
      type: "web",
    };
    const reader = new EnvironmentReader({ admin, deployed: async () => [...deployments, web] });
    return { asked, reader, web };
  }

  it("calls the API asked for, once, wherever the test mode runs or not", async () => {
    const { reader } = reading();
    const call = vi.fn(async (target: AdminTarget) => target.url);

    await expect(reader.application(params, APPLICATION, call)).resolves.toBe(API);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("refuses an application that is no API, or not deployed there: 404", async () => {
    const { reader, web } = reading();
    const call = vi.fn(async () => "called");

    for (const applicationId of [web.applicationId, "0198f0b2-0000-7000-8000-000000000099"]) {
      await expect(reader.application(params, applicationId, call)).rejects.toMatchObject({
        name: "RelayRefusal",
        status: 404,
      });
    }
    expect(call).not.toHaveBeenCalled();
  });

  it("never calls another application that answers at the address: mismatch", async () => {
    const { reader } = reading();
    answers.meta = { ...meta, app: { id: "billing" } };
    try {
      const call = vi.fn(async () => "called");

      await expect(reader.application(params, APPLICATION, call)).rejects.toMatchObject({
        name: "EnvironmentError",
        problem: "mismatch",
      });
      expect(call).not.toHaveBeenCalled();
    } finally {
      answers.meta = meta;
    }
  });
});

describe("the test mode of an environment", () => {
  /** The environment of one API, and a web app beside it, of which the test mode runs on `testable`. */
  function testing(testable?: (deployed: Deployed) => boolean) {
    const { admin, asked, deployments } = environment();
    const web: Deployed = {
      ...deployments[0]!,
      deploymentId: "web",
      applicationId: "0198f0b2-0000-7000-8000-000000000007",
      slug: "site",
      type: "web",
    };
    const reader = new EnvironmentReader({
      admin,
      deployed: async () => [...deployments, web],
      ...(testable && { testable }),
    });
    return { asked, reader, web };
  }

  it("calls the API asked for, once, with its admin API opened", async () => {
    const { reader } = testing(() => true);
    const call = vi.fn(async (target: AdminTarget) => target.url);

    await expect(reader.test(params, APPLICATION, call)).resolves.toBe(API);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("refuses an environment the test mode does not run on, by default, before asking anything: 403", async () => {
    const { asked, reader } = testing();
    const call = vi.fn(async () => "called");

    await expect(reader.test(params, APPLICATION, call)).rejects.toMatchObject({
      name: "RelayRefusal",
      status: 403,
    });
    expect(call).not.toHaveBeenCalled();
    expect(asked).toEqual([]);
  });

  it("refuses an application that is no API, or not deployed there: 404", async () => {
    const { reader, web } = testing(() => true);
    const call = vi.fn(async () => "called");

    for (const applicationId of [web.applicationId, "0198f0b2-0000-7000-8000-000000000099"]) {
      await expect(reader.test(params, applicationId, call)).rejects.toMatchObject({
        name: "RelayRefusal",
        status: 404,
      });
    }
    expect(call).not.toHaveBeenCalled();
  });

  it("never calls another application that answers at the address: mismatch", async () => {
    const { reader } = testing(() => true);
    answers.meta = { ...meta, app: { id: "billing" } };
    try {
      const call = vi.fn(async () => "called");

      await expect(reader.test(params, APPLICATION, call)).rejects.toMatchObject({
        name: "EnvironmentError",
        problem: "mismatch",
      });
      expect(call).not.toHaveBeenCalled();
    } finally {
      answers.meta = meta;
    }
  });
});
