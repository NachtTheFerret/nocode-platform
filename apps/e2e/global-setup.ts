import type { FullConfig } from "@playwright/test";

import { ADMIN_KEY, RUNS } from "#fixtures/data";
import { apiDatabaseUrl } from "#fixtures/database";
import {
  type E2eFixture,
  FIXTURE_VARIABLE,
  FLUX,
  LIVE,
  LONG,
  liveEnvironment,
  type PlannedEnvironment,
  SHOP,
  type ShopEnvironment,
} from "#fixtures/environments";
import { ADMIN_ORIGIN, API_ORIGIN } from "#fixtures/servers";

// Runs once, after the servers are up and before the tests: registers the projects and the
// environments of the e2e through the platform API (which seals their keys), checks that the
// platform reads the fake as it should, and hands the ids to the workers. Its teardown removes
// what it created.

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API_ORIGIN}${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${method} ${path} answered ${response.status}: ${text.slice(0, 500)}`);
  }
  return (text ? JSON.parse(text) : undefined) as T;
}

interface Created {
  id: string;
}

/** A project of one API, as most tests use: its id, and that of its API. */
async function projectOfOneApi(name: string) {
  const created = await call<Created & { applications: Created[] }>("POST", "/projects", {
    name,
    applications: [{ slug: "api", name: "API principale", type: "api" }],
  });
  return { id: created.id, api: created.applications[0]!.id };
}

/** An environment that deploys the API of its project where `environment` says. */
async function addEnvironment(
  project: { id: string; api: string },
  environment: PlannedEnvironment,
) {
  const { name, url, key } = environment;
  const created = await call<Created>("POST", `/projects/${project.id}/environments`, {
    name,
    deployments: [{ application: project.api, deployed: true, url, key }],
  });
  return created.id;
}

/** At most `size` calls at once: enough to be quick, few enough for the pool of the API. */
async function inBatches<T>(
  items: readonly T[],
  size: number,
  each: (item: T) => Promise<unknown>,
) {
  for (let start = 0; start < items.length; start += size) {
    await Promise.all(items.slice(start, start + size).map(each));
  }
}

/**
 * Reads every environment through the platform, and every run of the fake: the platform checks
 * each answer against the contract it relays, so a fake that drifts from it fails here, with the
 * answer that drifted, rather than as a page that looks odd.
 */
async function check(fixture: E2eFixture, planned: [string, PlannedEnvironment][]) {
  for (const [id, environment] of planned) {
    const base = `/projects/${projectOf(fixture, id)}/environments/${id}`;
    const health = await call<{
      environment: { state: string; message?: string; revision?: number };
      applications: { state: string; message?: string }[];
    }>("GET", `${base}/health`);
    // Up, or the problem of its API, as the pages say it.
    const problem = health.applications.find((application) => application.state !== "up");
    const state =
      health.environment.state === "up"
        ? health.environment
        : { state: problem?.state ?? health.environment.state, message: problem?.message };
    if (state.state !== environment.state) {
      throw new Error(
        `The platform reads « ${environment.name} » as ${state.state} (${state.message ?? "no message"}), the e2e expects ${environment.state}`,
      );
    }
    if (environment.revision !== undefined && state.revision !== environment.revision) {
      throw new Error(
        `The platform reads revision ${state.revision} for « ${environment.name} », the e2e expects ${environment.revision}`,
      );
    }
  }
  for (const environment of ["local", "old"] as const) {
    const base = `/projects/${fixture.shop.id}/environments/${fixture.shop.environments[environment]}`;
    await call("GET", `${base}/workflows`);
    if (environment === "local") {
      await call("GET", `${base}/meta`);
      await call("GET", `${base}/engine`);
    }
    const ids: string[] = [];
    let after: string | null = null;
    do {
      const page: { runs: { id: string }[]; next: string | null } = await call(
        "GET",
        `${base}/runs?limit=100${after ? `&after=${after}` : ""}`,
      );
      ids.push(...page.runs.map((run) => run.id));
      after = page.next;
    } while (after);
    if (ids.length !== RUNS.length) {
      throw new Error(
        `The platform lists ${ids.length} runs of « ${environment} », the fake ${RUNS.length}`,
      );
    }
    await inBatches(RUNS, 8, async (run) => {
      await call("GET", `${base}/runs/${run.id}`);
      // The steps of the short runs, every role among them; the long ones only add more of the same.
      if (run.steps.length <= 12) {
        for (const step of run.steps) {
          await call("GET", `${base}/runs/${run.id}/steps/${encodeURIComponent(step.key)}`);
        }
      }
    });
  }
}

function projectOf(fixture: E2eFixture, environmentId: string) {
  if (Object.values(fixture.shop.environments).includes(environmentId)) {
    return fixture.shop.id;
  }
  if (fixture.long.environment === environmentId) {
    return fixture.long.id;
  }
  const live = Object.values(fixture.live).find((item) => item.environmentId === environmentId);
  if (!live) {
    throw new Error(`No project for the environment ${environmentId}`);
  }
  return live.projectId;
}

export default async function globalSetup(config: FullConfig) {
  // The API writes in this database: refuse to empty any other.
  apiDatabaseUrl();
  // The tests own this database, as the API tests do: what an earlier run, or those tests, left
  // there would show on the pages, with keys sealed by another secret.
  const { projects } = await call<{ projects: Created[] }>("GET", "/projects");
  for (const project of projects) {
    await call("DELETE", `/projects/${project.id}`);
  }

  const planned: [string, PlannedEnvironment][] = [];
  const shop = await projectOfOneApi(SHOP.name);
  const shopEnvironments = {} as Record<ShopEnvironment, string>;
  for (const [name, environment] of Object.entries(SHOP.environments) as [
    ShopEnvironment,
    PlannedEnvironment,
  ][]) {
    shopEnvironments[name] = await addEnvironment(shop, environment);
    planned.push([shopEnvironments[name], environment]);
  }
  const long = await projectOfOneApi(LONG.name);
  const longEnvironment = await addEnvironment(long, LONG.environment);
  planned.push([longEnvironment, LONG.environment]);
  const live = await projectOfOneApi(LIVE.name);
  const liveEnvironments: E2eFixture["live"] = {};
  for (const { name } of config.projects) {
    const environment = liveEnvironment(name);
    const environmentId = await addEnvironment(live, environment);
    liveEnvironments[name] = {
      projectId: live.id,
      environmentId,
      control: `${ADMIN_ORIGIN}/live/${encodeURIComponent(name)}/control`,
    };
    planned.push([environmentId, environment]);
  }

  // The Flux: two APIs of revision 2 that describe themselves, and a site.
  const flux = await call<Created & { environments: Created[] }>("POST", "/projects", {
    name: FLUX.name,
    applications: FLUX.applications,
    environment: {
      name: "Local",
      deployments: [
        { application: "api", deployed: true, url: `${ADMIN_ORIGIN}/r2/api`, key: ADMIN_KEY },
        {
          application: "shipping",
          deployed: true,
          url: `${ADMIN_ORIGIN}/r2/shipping`,
          key: ADMIN_KEY,
        },
        { application: "site", deployed: true, url: `${ADMIN_ORIGIN}/health` },
      ],
    },
  });

  const fixture: E2eFixture = {
    shop: { id: shop.id, environments: shopEnvironments },
    long: { id: long.id, environment: longEnvironment },
    live: liveEnvironments,
    flux: { id: flux.id, environment: flux.environments[0]!.id },
  };
  await check(fixture, planned);
  // The workers start after this, with the environment of this process.
  process.env[FIXTURE_VARIABLE] = JSON.stringify(fixture);

  return async () => {
    for (const id of [shop.id, long.id, live.id, flux.id]) {
      await call("DELETE", `/projects/${id}`).catch((error: unknown) => {
        // The API may be the reason the tests failed: its error says more than this one.
        console.warn(`The project ${id} of the e2e stays: ${String(error)}`);
      });
    }
  };
}
