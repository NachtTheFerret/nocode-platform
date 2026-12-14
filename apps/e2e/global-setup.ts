import type { FullConfig } from "@playwright/test";

import { ADMIN_KEY, RUNS } from "#fixtures/data";
import {
  type E2eFixture,
  FIXTURE_VARIABLE,
  FLUX,
  fluxDeployments,
  LIVE,
  LONG,
  liveEnvironment,
  type PlannedEnvironment,
  SHOP,
  type ShopEnvironment,
  type ShopProject,
  type Slot,
} from "#fixtures/environments";
import { call } from "#fixtures/platform";
import { ADMIN_ORIGIN } from "#fixtures/servers";

// Runs once, after the servers are up and before the tests: registers the projects of the e2e
// through the platform API, gives their environments the addresses and keys of the fake (which the
// platform seals), checks that the platform reads the fake as it should, and hands the ids to the
// workers. Its teardown removes what it created.

interface Created {
  id: string;
}

/** An environment the setup registered: its project, its id, and what the platform must read. */
interface Planned {
  project: string;
  id: string;
  environment: PlannedEnvironment;
}

/** A project as the platform created it: its applications, and its four environments. */
type CreatedProject = Created & {
  applications: { id: string; slug: string; type: string }[];
  environments: (Created & { slug: string })[];
};

/** A project of one API, as most tests use: its id, that of its API, and its environments. */
async function projectOfOneApi(name: string) {
  const created = await call<CreatedProject>("POST", "/projects", {
    name,
    applications: [{ slug: "api", name: "API principale", type: "api" }],
  });
  return {
    id: created.id,
    api: created.applications[0]!.id,
    environments: environmentsOf(created),
  };
}

/** The ids of the environments of a project, by their identifier. */
function environmentsOf(project: CreatedProject) {
  const ids = Object.fromEntries(
    project.environments.map((environment) => [environment.slug, environment.id]),
  );
  return { staging: ids.staging!, production: ids.production! } satisfies Record<Slot, string>;
}

/** Its environment `slot`, named as `environment` says, deploys the API of `project` there. */
async function deploy(
  project: { id: string; api: string; environments: Record<Slot, string> },
  slot: Slot,
  environment: PlannedEnvironment,
): Promise<Planned> {
  const { name, url, key } = environment;
  const id = project.environments[slot];
  await call("PUT", `/projects/${project.id}/environments/${id}`, {
    name,
    key,
    deployments: [{ application: project.api, deployed: true, url }],
  });
  return { project: project.id, id, environment };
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
  for (const environment of ["staging", "old"] as const) {
    const { projectId, environmentId } = fixture.shop.environments[environment];
    const base = `/projects/${projectId}/environments/${environmentId}`;
    await call("GET", `${base}/workflows`);
    if (environment === "staging") {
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
async function checkFlux(flux: CreatedProject) {
  const base = `/projects/${flux.id}/environments/${environmentsOf(flux).staging}`;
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
  const created: string[] = [];
  const shops = {} as Record<ShopProject, Awaited<ReturnType<typeof projectOfOneApi>>>;
  for (const [key, name] of Object.entries(SHOP.projects) as [ShopProject, string][]) {
    shops[key] = await projectOfOneApi(name);
    created.push(shops[key].id);
  }
  const shopEnvironments = {} as E2eFixture["shop"]["environments"];
  for (const [name, environment] of Object.entries(SHOP.environments) as [
    ShopEnvironment,
    (typeof SHOP.environments)[ShopEnvironment],
  ][]) {
    const project = shops[environment.project];
    const deployed = await deploy(project, environment.slot, environment);
    shopEnvironments[name] = { projectId: project.id, environmentId: deployed.id };
    planned.push(deployed);
  }
  const long = await projectOfOneApi(LONG.name);
  created.push(long.id);
  await call("PATCH", `/projects/${long.id}`, { name: LONG.name, ...LONG.card });
  const longEnvironment = await deploy(long, "staging", LONG.environment);
  planned.push(longEnvironment);
  const liveEnvironments: E2eFixture["live"] = {};
  for (const { name } of config.projects) {
    const live = await projectOfOneApi(LIVE.name(name));
    created.push(live.id);
    const deployed = await deploy(live, "staging", liveEnvironment(name));
    liveEnvironments[name] = {
      projectId: live.id,
      environmentId: deployed.id,
      control: `${ADMIN_ORIGIN}/live/${encodeURIComponent(name)}/control`,
      production: live.environments.production,
    };
    planned.push(deployed);
  }

  // The Flux: two APIs of revision 3 that describe themselves, and a site, in its Staging.
  const flux = await call<CreatedProject>("POST", "/projects", {
    name: FLUX.name,
    applications: FLUX.applications,
  });
  created.push(flux.id);
  const fluxIds = Object.fromEntries(flux.applications.map(({ slug, id }) => [slug, id]));
  await call("PUT", `/projects/${flux.id}/environments/${environmentsOf(flux).staging}`, {
    name: "Staging",
    // Open: the tests write its rows, which a protected environment refuses.
    protected: false,
    // The key its APIs share (ADR 0022).
    key: ADMIN_KEY,
    deployments: fluxDeployments(fluxIds),
  });

  const fixture: E2eFixture = {
    shop: { id: shops.shop.id, environments: shopEnvironments },
    long: { id: long.id, environment: longEnvironment.id },
    live: liveEnvironments,
    flux: { id: flux.id, environment: environmentsOf(flux).staging },
  };
  await check(fixture, planned);
  await checkFlux(flux);
  // The workers start after this, with the environment of this process.
  process.env[FIXTURE_VARIABLE] = JSON.stringify(fixture);

  return async () => {
    for (const id of created) {
      await call("DELETE", `/projects/${id}`).catch((error: unknown) => {
        // The API may be the reason the tests failed: its error says more than this one.
        console.warn(`The project ${id} of the e2e stays: ${String(error)}`);
      });
    }
  };
}
