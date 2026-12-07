import type { FullConfig } from "@playwright/test";

import { RUNS } from "#fixtures/data";
import {
  type E2eFixture,
  FIXTURE_VARIABLE,
  FLUX,
  fluxProject,
  LIVE,
  LONG,
  liveEnvironment,
  type PlannedEnvironment,
  SHOP,
  type ShopEnvironment,
} from "#fixtures/environments";
import { call } from "#fixtures/platform";
import { ADMIN_ORIGIN } from "#fixtures/servers";

// Runs once, after the servers are up and before the tests: registers the projects and the
// environments of the e2e through the platform API (which seals their keys), checks that the
// platform reads the fake as it should, and hands the ids to the workers. Its teardown removes
// what it created.

interface Created {
  id: string;
}

/** An environment the setup registered: its project, its id, and what the platform must read. */
interface Planned {
  project: string;
  id: string;
  environment: PlannedEnvironment;
}

/** The project of the Flux, as the platform created it. */
type FluxProject = Created & {
  applications: { id: string; slug: string; type: string }[];
  environments: Created[];
};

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
): Promise<Planned> {
  const { name, url, key } = environment;
  const created = await call<Created>("POST", `/projects/${project.id}/environments`, {
    name,
    deployments: [{ application: project.api, deployed: true, url, key }],
  });
  return { project: project.id, id: created.id, environment };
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

/** Throws, with both, when what the platform read is not what the e2e expects. */
function expectRead(what: string, read: unknown, expected: unknown) {
  if (JSON.stringify(read) !== JSON.stringify(expected)) {
    throw new Error(
      `The platform reads ${what} as ${JSON.stringify(read)}, the e2e expects ${JSON.stringify(expected)}`,
    );
  }
}

/**
 * Reads every environment through the platform, and every run of the fake: the platform checks
 * each answer against the contract it relays, so a fake that drifts from it fails here, with the
 * answer that drifted, rather than as a page that looks odd.
 */
async function check(fixture: E2eFixture, planned: readonly Planned[]) {
  for (const { project, id, environment } of planned) {
    const base = `/projects/${project}/environments/${id}`;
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

/**
 * Reads the Flux through the platform as its pages do: two APIs of revision 3 that say who they
 * are, what they run and what they serve, and a site. Its notices are left as they are: the
 * workflows of the fake leave out `label-order`, which `shipping` describes, and the Flux says so
 * on purpose (`notInDatabase`).
 */
async function checkFlux(flux: FluxProject) {
  const base = `/projects/${flux.id}/environments/${flux.environments[0]!.id}`;
  const health = await call<{
    environment: { state: string; message?: string; revision?: number };
    applications: {
      applicationId: string;
      state: string;
      message?: string;
      self: string | null;
      revision: number | null;
    }[];
  }>("GET", `${base}/health`);
  const { state, message, revision } = health.environment;
  expectRead("the Flux", { state, message, revision }, { state: "up", revision: 3 });
  for (const application of flux.applications) {
    const read = health.applications.find((item) => item.applicationId === application.id);
    const api = application.type === "api";
    expectRead(
      `${application.slug} in the Flux`,
      {
        state: read?.state,
        message: read?.message,
        ...(api && { self: read?.self, revision: read?.revision }),
      },
      { state: "up", ...(api && { self: application.slug, revision: 3 }) },
    );
  }

  const plan = await call<{
    applications: { applicationId: string; source: string; problem?: string }[];
  }>("GET", `${base}/plan`);
  for (const application of flux.applications.filter((item) => item.type === "api")) {
    const described = plan.applications.find((item) => item.applicationId === application.id);
    expectRead(
      `the description of ${application.slug} in the Flux`,
      { source: described?.source, problem: described?.problem },
      { source: "live" },
    );
    // Every API serves its health check at least: none means that its OpenAPI drifted from what
    // the platform reads of it, which leaves out what it cannot read rather than failing.
    const { routes } = await call<{ routes: unknown[] }>(
      "GET",
      `${base}/applications/${application.id}/routes`,
    );
    if (routes.length === 0) {
      throw new Error(`The platform reads no route of ${application.slug} in the Flux`);
    }
  }

  await call("GET", `${base}/meta`);
  await call("GET", `${base}/workflows`);
  await call("GET", `${base}/engine`);
  // Two statuses, with a comma: a query of revision 3, which the platform relays to a project of
  // revision 3 only. Each facet counts by its dimension under the other conditions: by status,
  // every run; by workflow, those the query keeps.
  const statuses: readonly string[] = ["failed", "paused"];
  const kept = RUNS.filter((run) => statuses.includes(run.status)).length;
  const query = `status=${statuses.join(",")}`;
  const page = await call<{ runs: unknown[]; next: string | null }>(
    "GET",
    `${base}/runs?${query}&limit=100`,
  );
  expectRead(
    `the runs of the Flux (${query})`,
    { runs: page.runs.length, next: page.next },
    { runs: kept, next: null },
  );
  const facets = await call<Record<"status" | "workflow", Record<string, number>>>(
    "GET",
    `${base}/runs/facets?${query}`,
  );
  const total = (counts: Record<string, number>) =>
    Object.values(counts).reduce((sum, count) => sum + count, 0);
  expectRead(
    `the facets of the runs of the Flux (${query})`,
    { status: total(facets.status), workflow: total(facets.workflow) },
    { status: RUNS.length, workflow: kept },
  );
}

export default async function globalSetup(config: FullConfig) {
  // The API writes in the database playwright.config.ts gave it, whose apiDatabaseUrl() refused
  // any other than that of the tests before the servers started: the one emptied here.
  // The tests own this database, as the API tests do: what an earlier run, or those tests, left
  // there would show on the pages, with keys sealed by another secret.
  const { projects } = await call<{ projects: Created[] }>("GET", "/projects");
  for (const project of projects) {
    await call("DELETE", `/projects/${project.id}`);
  }

  const planned: Planned[] = [];
  const shop = await projectOfOneApi(SHOP.name);
  const shopEnvironments = {} as Record<ShopEnvironment, string>;
  for (const [name, environment] of Object.entries(SHOP.environments) as [
    ShopEnvironment,
    PlannedEnvironment,
  ][]) {
    const added = await addEnvironment(shop, environment);
    shopEnvironments[name] = added.id;
    planned.push(added);
  }
  const long = await projectOfOneApi(LONG.name);
  await call("PATCH", `/projects/${long.id}`, { name: LONG.name, ...LONG.card });
  const longEnvironment = await addEnvironment(long, LONG.environment);
  planned.push(longEnvironment);
  const live = await projectOfOneApi(LIVE.name);
  const liveEnvironments: E2eFixture["live"] = {};
  for (const { name } of config.projects) {
    const added = await addEnvironment(live, liveEnvironment(name));
    liveEnvironments[name] = {
      projectId: live.id,
      environmentId: added.id,
      control: `${ADMIN_ORIGIN}/live/${encodeURIComponent(name)}/control`,
    };
    planned.push(added);
  }

  // The Flux: two APIs of revision 3 that describe themselves, and a site.
  const flux = await call<FluxProject>("POST", "/projects", fluxProject(FLUX.name));

  const fixture: E2eFixture = {
    shop: { id: shop.id, environments: shopEnvironments },
    long: { id: long.id, environment: longEnvironment.id },
    live: liveEnvironments,
    flux: { id: flux.id, environment: flux.environments[0]!.id },
  };
  await check(fixture, planned);
  await checkFlux(flux);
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
