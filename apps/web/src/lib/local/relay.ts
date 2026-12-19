import {
  ADMIN_TIMEOUT_MS,
  AdminReader,
  type AdminTarget,
  type Answer,
  asQuery,
  type Deployed,
  EnvironmentError,
  EnvironmentReader,
  isTimeout,
  needsRevision3,
  RelayRefusal,
  requestOf,
  routesOf,
  type Sent,
  TEST_TIMEOUT_MS,
} from "@repo/environment-reader";
// The relay of the browser (ADR 0020): the routes of an environment the browser reads, Local,
// answered here as the API of the tool answers them for the others, by the same reader
// (@repo/environment-reader), and the project on this machine called by this browser with the key
// it keeps. Neither the data of Local nor its key reach the server of the tool.
import {
  type AdminApp,
  adminDeletedSchema,
  adminDurationStatsSchema,
  adminEngineSchema,
  adminErrorStatsSchema,
  adminLogsQuerySchema,
  adminLogsSchema,
  adminMetricsQuerySchema,
  adminMetricsSchema,
  adminInsertedRowsSchema,
  adminRowSchema,
  adminRowsSchema,
  adminRunActedSchema,
  adminRunFacetsSchema,
  adminRunRelaunchedSchema,
  adminRunSchema,
  adminRunStatsSchema,
  adminRunsSchema,
  adminStepSchema,
  adminStepStatsSchema,
  adminTablesSchema,
  adminTestAnswerSchema,
  adminTestCreatedSchema,
  adminTestEmissionsSchema,
  adminWorkflowEnabledSchema,
  deleteRowsSchema,
  type EnvironmentHealth,
  FAILED_DEPENDENCY,
  filtersUseIn,
  insertRowSchema,
  insertRowsSchema,
  rankedStatsQuerySchema,
  rowsQuerySchema,
  RUN_SORTS,
  runConditionsSchema,
  statsQuerySchema,
  stepStatsQuerySchema,
  tableNameSchema,
  testBreakpointsSchema,
  testEmissionsQuerySchema,
  testEmitEventSchema,
  testRequestSchema,
  testResumeRunSchema,
  testStartRunSchema,
  updateRowSchema,
  workflowEnabledBodySchema,
  servesAdmin,
} from "@repo/schemas";
import { hashKey, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { z } from "zod";

import { localKey, onLocalKeys } from "#src/lib/local/key";

/** The most runs a page asks for, as the API of the tool allows. */
const MAX_RUNS_PER_PAGE = 100;

const runsQuery = runConditionsSchema.extend({
  sort: z.enum(RUN_SORTS).optional(),
  order: z.enum(["asc", "desc"]).optional(),
  after: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_RUNS_PER_PAGE).optional(),
});

/** An application of a project, as the list of the projects gives it. */
interface ListedApplication {
  id: string;
  slug: string;
  name: string;
  type: "api" | "web";
}

/** An environment as the list of the projects gives it: what the relay needs of it. */
interface ListedEnvironment {
  id: string;
  readByBrowser?: boolean;
  protected?: boolean;
  deployments: { applicationId: string; url: string }[];
}

interface ListedProject {
  id: string;
  applications: ListedApplication[];
  environments: ListedEnvironment[];
}

/** An environment this browser reads: its project, and what it deploys. */
interface LocalEnvironment {
  projectId: string;
  environmentId: string;
  /** Its rows are read only here, as in the API of the tool. */
  protected: boolean;
  deployed: Omit<Deployed, "target" | "kept">[];
}

/** The environments this browser reads, by id, from the list of the projects the pages read. */
const registry = new Map<string, LocalEnvironment>();

function waitingForList() {
  let resolve = () => {};
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/**
 * Settled by the first list of the projects, and by the first after `forgetLocal`; null while the
 * relay has one. Without it the relay cannot tell Local from the other environments: a route of
 * an environment waits for it, rather than going to the API of the tool on a guess.
 */
let unlisted: ReturnType<typeof waitingForList> | null = waitingForList();

/** Once the relay has a list of the projects; or the abort of the request that waits for it. */
function listed(signal: AbortSignal | null | undefined) {
  const waiting = unlisted;
  if (waiting === null) {
    return Promise.resolve();
  }
  if (!signal) {
    return waiting.promise;
  }
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason as Error);
      return;
    }
    const abort = () => reject(signal.reason as Error);
    signal.addEventListener("abort", abort, { once: true });
    void waiting.promise.then(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    });
  });
}

const PLAN_PREFIX = "nocode.local-plan";
const HEALTH_PREFIX = "nocode.local-health";

/**
 * The last health of Local in which its runs were read, kept in this browser: what the dashboard
 * shows, greyed, while the project on this machine is not started.
 */
export function lastLocalHealth(environmentId: string): EnvironmentHealth | null {
  try {
    return JSON.parse(
      window.localStorage.getItem(`${HEALTH_PREFIX}.${environmentId}`) ?? "null",
    ) as EnvironmentHealth | null;
  } catch {
    return null;
  }
}

function keepHealth(environmentId: string, health: EnvironmentHealth) {
  if (health.environment.state !== "up") {
    return;
  }
  try {
    window.localStorage.setItem(`${HEALTH_PREFIX}.${environmentId}`, JSON.stringify(health));
  } catch {
    // This browser keeps nothing: nothing to show greyed.
  }
}

/** A description an app of Local gave, at the address it answered at, and when. */
interface KeptPlan {
  url: string;
  app: AdminApp;
  at: string;
}

/** The descriptions this browser keeps, by deployment: read from its storage once, then here. */
const plans = new Map<string, KeptPlan | null>();

function storedPlan(deploymentId: string) {
  if (!plans.has(deploymentId)) {
    let kept: KeptPlan | null = null;
    try {
      kept = JSON.parse(
        window.localStorage.getItem(`${PLAN_PREFIX}.${deploymentId}`) ?? "null",
      ) as KeptPlan | null;
    } catch {
      // This browser keeps nothing, or something that is no description: none kept.
    }
    plans.set(deploymentId, kept);
  }
  return plans.get(deploymentId) ?? null;
}

/** The last description an app of Local gave, kept in this browser while it is at that address. */
function keptPlan(deploymentId: string, url: string) {
  const kept = storedPlan(deploymentId);
  return Promise.resolve(kept?.url === url ? { plan: kept.app, readAt: new Date(kept.at) } : null);
}

function keepPlan(deploymentId: string, url: string, app: AdminApp) {
  // Called once per read of the description: the reader keeps it only when it was read anew.
  const kept = { url, app, at: new Date().toISOString() };
  plans.set(deploymentId, kept);
  try {
    window.localStorage.setItem(`${PLAN_PREFIX}.${deploymentId}`, JSON.stringify(kept));
  } catch {
    // This browser keeps nothing: the plan is read again.
  }
  return Promise.resolve();
}

/**
 * How this browser calls Local. The admin API and its document answer a page of any site in
 * development (CORS); the page of a web app does not: it is asked without CORS, and an answer
 * that cannot be read says only that the app answers. `lost`: called when Local did not answer.
 */
async function transport(
  lost: () => void,
  target: AdminTarget,
  url: URL,
  sent?: Sent,
): Promise<Answer> {
  const page = target.key === "" && !url.pathname.endsWith("/docs-json");
  const { method, headers, body, signal, redirect } = requestOf(target, undefined, sent);
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: page ? {} : (headers as Record<string, string>),
      body,
      signal,
      // A request without CORS must follow redirects, or it fails; the page carries no key, which
      // a redirect could take elsewhere.
      redirect: page ? "follow" : redirect,
      mode: page ? "no-cors" : "cors",
      credentials: "omit",
      cache: "no-store",
    });
  } catch (error) {
    // What Local said lately no longer holds: started again, it may be another project, and its
    // applications are told to answer no more than they do. Not after the page of a web app,
    // which says nothing of its APIs.
    if (!page) {
      lost();
    }
    throw new EnvironmentError(
      "unreachable",
      isTimeout(error)
        ? `${target.url} did not answer within ${(sent?.timeoutMs ?? ADMIN_TIMEOUT_MS) / 1000} s`
        : `${target.url} cannot be reached from this browser: the project is not started, or the browser refused to reach this machine`,
    );
  }
  if (response.type === "opaque") {
    // A page that answered, whose status this browser does not tell.
    return { status: 200, ok: true, headers: response.headers, body: null };
  }
  if (response.type === "opaqueredirect") {
    return { status: 302, ok: false, headers: new Headers(), body: null };
  }
  return response;
}

/** What reads Local, and what it holds of it. */
function localReaders() {
  const admin: AdminReader = new AdminReader({
    transport: (...asked) => transport(() => admin.forget(), ...asked),
    lost: (error) => error instanceof TypeError,
  });

  const reader = new EnvironmentReader({
    admin,
    // The environments of this relay are those this browser reads, Local: its test mode is driven
    // from here, as the API of the tool drives Dev's.
    testable: () => true,
    deployed: ({ environmentId }) => {
      const local = registry.get(environmentId);
      if (!local) {
        return Promise.reject(new RelayRefusal(404, "No such environment in this project"));
      }
      return Promise.resolve(
        local.deployed.map((item) => ({
          ...item,
          kept: () => keptPlan(item.deploymentId, item.url),
          target: () => {
            const key = localKey(local.projectId, local.environmentId);
            if (key === null) {
              return Promise.reject(
                new EnvironmentError(
                  "refused",
                  "This browser has not the key of Local: link your local project",
                ),
              );
            }
            return Promise.resolve({ url: item.url, key });
          },
        })),
      );
    },
    keepPlan,
  });
  return { admin, reader };
}

let { admin, reader } = localReaders();

// A key given or forgotten, in this tab or another: the health read with the one before no longer
// holds, and is read again.
onLocalKeys(() => {
  for (const environmentId of registry.keys()) {
    forgetLocalHealth(environmentId);
  }
});

/** Keeps the environments the browser reads, from a list of the projects. */
function rememberProjects(data: unknown) {
  const projects = (data as { projects?: ListedProject[] } | undefined)?.projects;
  if (!Array.isArray(projects)) {
    return;
  }
  registry.clear();
  for (const project of projects) {
    for (const environment of project.environments) {
      if (environment.readByBrowser !== true) {
        continue;
      }
      registry.set(environment.id, {
        projectId: project.id,
        environmentId: environment.id,
        protected: environment.protected === true,
        deployed: environment.deployments.flatMap((deployment) => {
          const application = project.applications.find(
            (item) => item.id === deployment.applicationId,
          );
          return application
            ? [
                {
                  deploymentId: `${environment.id}:${application.id}`,
                  applicationId: application.id,
                  slug: application.slug,
                  name: application.name,
                  type: application.type,
                  url: deployment.url.replace(/\/+$/, ""),
                },
              ]
            : [];
        }),
      });
    }
  }
  unlisted?.resolve();
  unlisted = null;
}

/**
 * Follows the list of the projects in the cache of `queryClient`, where the pages read it: as it
 * is fetched, and as a page writes it there after a change (an environment added or saved). The
 * relay knows an environment of the list before any page can ask for it, a Local just added
 * included, without waiting for the API to give the list again.
 */
export function followProjects(queryClient: QueryClient, queryKey: QueryKey) {
  const hash = hashKey(queryKey);
  return queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type === "updated" &&
      event.action.type === "success" &&
      event.query.queryHash === hash
    ) {
      rememberProjects(event.query.state.data);
    }
  });
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** An error of the reader as the API of the tool answers it. */
function answerOf(error: unknown) {
  if (error instanceof EnvironmentError) {
    return json(FAILED_DEPENDENCY, {
      statusCode: FAILED_DEPENDENCY,
      problem: error.problem,
      message: error.message,
    });
  }
  if (error instanceof RelayRefusal) {
    return json(error.status, {
      statusCode: error.status,
      message: error.message,
      error:
        { 403: "Forbidden", 404: "Not Found", 409: "Conflict" }[error.status as number] ??
        "Bad Request",
    });
  }
  if (error instanceof z.ZodError) {
    return json(400, { statusCode: 400, message: "Validation failed", error: "Bad Request" });
  }
  throw error;
}

const ROUTE =
  /\/projects\/([0-9a-f-]{36})\/environments\/([0-9a-f-]{36})\/(meta|workflows|engine|runs|runs\/facets|runs\/([0-9a-f-]{36})|runs\/([0-9a-f-]{36})\/steps\/([^/]+)|health|plan|applications\/([0-9a-f-]{36})\/routes|stats\/(?:runs|durations|steps|errors)|tables|tables\/([^/]+)\/rows(\/batch)?)$/;

/** The statistics of revision 8: the query each takes, and what it answers. */
const STATS = {
  "stats/runs": { query: statsQuerySchema, schema: adminRunStatsSchema },
  "stats/durations": { query: statsQuerySchema, schema: adminDurationStatsSchema },
  "stats/steps": { query: stepStatsQuerySchema, schema: adminStepStatsSchema },
  "stats/errors": { query: rankedStatsQuerySchema, schema: adminErrorStatsSchema },
} as const;

/** Revision 9: what one API of the environment says of itself, read to it alone. */
const APPLICATION_ROUTE =
  /\/projects\/([0-9a-f-]{36})\/environments\/([0-9a-f-]{36})\/applications\/([0-9a-f-]{36})\/(metrics|logs)$/;

/** The query each takes, and what it answers. */
const OF_ITSELF = {
  metrics: { query: adminMetricsQuerySchema, schema: adminMetricsSchema },
  logs: { query: adminLogsQuerySchema, schema: adminLogsSchema },
} as const;

/** The routes of the test mode of an API (`TestModeController` of the API of the tool). */
const TEST_ROUTE =
  /\/projects\/([0-9a-f-]{36})\/environments\/([0-9a-f-]{36})\/applications\/([0-9a-f-]{36})\/test\/(breakpoints|runs|runs\/([0-9a-f-]{36})\/(resume|advance)|events|reset|request)$/;

/**
 * A route of the test mode of an API of Local, as the API of the tool answers it for Dev: the
 * body or the query checked first, then sent once to the app (EnvironmentReader.test), a write
 * with the time a route of the app has.
 */
async function testAnswer(
  params: { projectId: string; environmentId: string },
  applicationId: string,
  method: string,
  route: string,
  query: Record<string, string>,
  body: RequestInit["body"],
) {
  const call = <T>(fn: (target: AdminTarget) => Promise<T>) =>
    reader.test(params, applicationId, fn);
  const write = { timeoutMs: TEST_TIMEOUT_MS };
  const run = /^runs\/([^/]+)\/(resume|advance)$/.exec(route);
  switch (`${method} ${run ? `runs/:runId/${run[2]}` : route}`) {
    case "GET breakpoints":
      return json(
        200,
        await call((target) =>
          admin.test(target, "breakpoints", { schema: testBreakpointsSchema }),
        ),
      );
    case "PUT breakpoints": {
      const given = testBreakpointsSchema.parse(jsonOf(body));
      return json(
        200,
        await call((target) =>
          admin.test(target, "breakpoints", {
            method: "PUT",
            body: given,
            schema: testBreakpointsSchema,
            ...write,
          }),
        ),
      );
    }
    case "POST runs": {
      const given = testStartRunSchema.parse(jsonOf(body));
      return json(
        201,
        await call((target) =>
          admin.test(target, "runs", {
            method: "POST",
            body: given,
            schema: adminTestCreatedSchema,
            ...write,
          }),
        ),
      );
    }
    case "POST runs/:runId/resume": {
      const given = testResumeRunSchema.parse(jsonOf(body) ?? {});
      await call((target) => admin.test(target, route, { method: "POST", body: given, ...write }));
      return new Response(null, { status: 204 });
    }
    case "POST runs/:runId/advance":
      await call((target) => admin.test(target, route, { method: "POST", ...write }));
      return new Response(null, { status: 204 });
    case "GET events": {
      const parsed = testEmissionsQuerySchema.parse(query);
      return json(
        200,
        await call((target) =>
          admin.test(target, "events", {
            query: Object.fromEntries(
              Object.entries(parsed).flatMap(([name, value]) =>
                value === undefined ? [] : [[name, String(value)]],
              ),
            ),
            schema: adminTestEmissionsSchema,
          }),
        ),
      );
    }
    case "POST events": {
      const given = testEmitEventSchema.parse(jsonOf(body));
      return json(
        201,
        await call((target) =>
          admin.test(target, "events", {
            method: "POST",
            body: given,
            schema: adminTestCreatedSchema,
            ...write,
          }),
        ),
      );
    }
    case "POST reset":
      await call((target) => admin.test(target, "reset", { method: "POST", ...write }));
      return new Response(null, { status: 204 });
    case "POST request": {
      const given = testRequestSchema.parse(jsonOf(body));
      return json(
        200,
        await call((target) =>
          admin.test(target, "request", {
            method: "POST",
            body: given,
            schema: adminTestAnswerSchema,
            ...write,
          }),
        ),
      );
    }
    default:
      throw new RelayRefusal(404, `Cannot ${method} test/${route}`);
  }
}

/** The actions of the operator on a run or a workflow of an API (`RunActionsController`). */
const ACTION_ROUTE =
  /\/projects\/([0-9a-f-]{36})\/environments\/([0-9a-f-]{36})\/applications\/([0-9a-f-]{36})\/(?:runs\/([0-9a-f-]{36})\/(cancel|pause|resume|retry|relaunch)|workflows\/([^/]+)\/enabled)$/;

/**
 * An action on a run or a workflow of an API of Local, as the API of the tool relays it for the
 * others (revision 10): its body checked first, then sent once to that API alone.
 */
async function acted(
  params: { projectId: string; environmentId: string },
  applicationId: string,
  method: string,
  [runId, action, workflow]: (string | undefined)[],
  body: RequestInit["body"],
) {
  if (workflow !== undefined && method === "PUT") {
    const slug = decodeURIComponent(workflow);
    const given = workflowEnabledBodySchema.parse(jsonOf(body));
    return json(
      200,
      await reader.application(params, applicationId, (target) =>
        admin.act(target, `workflows/${encodeURIComponent(slug)}/enabled`, {
          method: "PUT",
          body: given,
          schema: adminWorkflowEnabledSchema,
        }),
      ),
    );
  }
  if (runId !== undefined && action !== undefined && method === "POST") {
    const relaunch = action === "relaunch";
    return json(
      relaunch ? 201 : 200,
      await reader.application(params, applicationId, (target) =>
        admin.act(target, `runs/${runId}/${action}`, {
          schema: relaunch ? adminRunRelaunchedSchema : adminRunActedSchema,
        }),
      ),
    );
  }
  throw new RelayRefusal(404, `Cannot ${method} this action`);
}

/** The writes of the rows of a table, and what each sends, as the API of the tool checks it. */
const WRITES = {
  POST: insertRowSchema,
  PATCH: updateRowSchema,
  DELETE: deleteRowsSchema,
} as const;

type WriteMethod = keyof typeof WRITES;

const isWrite = (method: string): method is WriteMethod => Object.hasOwn(WRITES, method);

/** The JSON a request of the generated client sends; none for a body that is not. */
function jsonOf(body: RequestInit["body"]): unknown {
  try {
    return typeof body === "string" ? (JSON.parse(body) as unknown) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A write of the rows of `table` in Local, as the API of the tool makes it for the others: its
 * body checked first, refused in a protected environment, then sent once (EnvironmentReader.write).
 * `batch`: rows added by the hundred, all or none (revision 15).
 */
async function written(
  params: { projectId: string; environmentId: string },
  table: string,
  method: WriteMethod,
  body: RequestInit["body"],
  batch: boolean,
) {
  const name = tableNameSchema.parse(decodeURIComponent(table));
  const given = (batch ? insertRowsSchema : WRITES[method]).parse(jsonOf(body));
  if (registry.get(params.environmentId)?.protected) {
    throw new RelayRefusal(
      403,
      "This environment is protected: its data is read only here, and changes in Local and in the environments that are not protected",
    );
  }
  const schema = batch
    ? adminInsertedRowsSchema
    : method === "DELETE"
      ? adminDeletedSchema
      : adminRowSchema;
  const answer = await reader.write(params, async (target) => {
    await admin.require(target, "tables");
    if (batch) await admin.require(target, "rows.batch");
    return admin.send(target, method, `tables/${name}/rows${batch ? "/batch" : ""}`, given, schema);
  });
  return json(method === "POST" ? 201 : 200, answer);
}

/**
 * The answer to a request of the generated client, when it asks a route of an environment this
 * browser reads; undefined for any other, which the API of the tool answers. A route of an
 * environment asked before the relay has a list of the projects waits for it. Of the writes, only
 * those of the rows of a table, those of the test mode and the actions on the runs are answered
 * here.
 */
export async function localAnswer(
  url: string,
  options: RequestInit,
): Promise<Response | undefined> {
  const method = (options.method ?? "GET").toUpperCase();
  const address = new URL(url, window.location.origin);
  const test = TEST_ROUTE.exec(address.pathname);
  if (test) {
    await listed(options.signal);
    if (!registry.has(test[2]!)) {
      return undefined;
    }
    try {
      return await testAnswer(
        { projectId: test[1]!, environmentId: test[2]! },
        test[3]!,
        method,
        test[4]!,
        Object.fromEntries(address.searchParams),
        options.body,
      );
    } catch (error) {
      return answerOf(error);
    }
  }
  const action = method === "GET" ? null : ACTION_ROUTE.exec(address.pathname);
  if (action) {
    await listed(options.signal);
    if (!registry.has(action[2]!)) {
      return undefined;
    }
    try {
      return await acted(
        { projectId: action[1]!, environmentId: action[2]! },
        action[3]!,
        method,
        action.slice(4),
        options.body,
      );
    } catch (error) {
      return answerOf(error);
    }
  }
  const own = method === "GET" ? APPLICATION_ROUTE.exec(address.pathname) : null;
  if (own) {
    await listed(options.signal);
    if (!registry.has(own[2]!)) {
      return undefined;
    }
    // As the API of the tool: the query checked here, then sent as it is to that API alone.
    const name = own[4] as keyof typeof OF_ITSELF;
    const { query: of, schema } = OF_ITSELF[name];
    try {
      const parsed = of.parse(Object.fromEntries(address.searchParams));
      return json(
        200,
        await reader.application(
          { projectId: own[1]!, environmentId: own[2]! },
          own[3]!,
          async (target) => {
            await admin.require(target, name);
            return admin.get(target, name, schema, { query: asQuery(parsed) });
          },
        ),
      );
    } catch (error) {
      return answerOf(error);
    }
  }
  if (method !== "GET" && !isWrite(method)) {
    return undefined;
  }
  const match = ROUTE.exec(address.pathname);
  if (!match) {
    return undefined;
  }
  await listed(options.signal);
  if (!registry.has(match[2]!)) {
    return undefined;
  }
  const [
    ,
    projectId,
    environmentId,
    route,
    runId,
    stepRunId,
    stepKey,
    applicationId,
    table,
    batch,
  ] = match as unknown as (string | undefined)[];
  const params = { projectId: projectId!, environmentId: environmentId! };
  const query = Object.fromEntries(address.searchParams);
  if (isWrite(method)) {
    // Rows by the hundred are only added.
    if (table === undefined || (batch !== undefined && method !== "POST")) {
      return undefined;
    }
    try {
      return await written(params, table, method, options.body, batch !== undefined);
    } catch (error) {
      return answerOf(error);
    }
  }
  try {
    switch (route) {
      case "meta":
        return json(200, await reader.read(params, (target) => admin.meta(target)));
      case "workflows": {
        const { workflows } = await reader.read(params, (target) => admin.workflows(target));
        return json(200, { workflows });
      }
      case "engine":
        return json(
          200,
          await reader.read(params, async (target) => {
            await admin.require(target, "engine");
            return admin.get(target, "engine", adminEngineSchema);
          }),
        );
      case "runs": {
        const parsed = runsQuery.parse(query);
        return json(
          200,
          await reader.read(params, async (target) => {
            if (needsRevision3(parsed)) {
              await admin.require(target, "runs.filters");
            }
            return admin.get(target, "runs", adminRunsSchema, {
              query: asQuery(parsed),
              on400: "relay",
            });
          }),
        );
      }
      case "runs/facets": {
        const parsed = runConditionsSchema.parse(query);
        return json(
          200,
          await reader.read(params, async (target) => {
            await admin.require(target, "runs.facets");
            return admin.get(target, "runs/facets", adminRunFacetsSchema, {
              query: asQuery(parsed),
              on400: "relay",
            });
          }),
        );
      }
      case "health": {
        const health = await reader.health(params);
        keepHealth(params.environmentId, health);
        return json(200, health);
      }
      case "plan":
        return json(200, await reader.plan(params));
      case "stats/runs":
      case "stats/durations":
      case "stats/steps":
      case "stats/errors": {
        // As the API of the tool: the window checked here, then relayed as it is (revision 8).
        const { query: of, schema } = STATS[route];
        const parsed = of.parse(query);
        return json(
          200,
          await reader.read(params, async (target) => {
            await admin.require(target, "stats");
            return admin.get(target, route, schema, { query: asQuery(parsed), on400: "relay" });
          }),
        );
      }
      case "tables":
        return json(
          200,
          await reader.read(params, async (target) => {
            await admin.require(target, "tables");
            return admin.get(target, "tables", adminTablesSchema);
          }),
        );
      default:
        break;
    }
    if (table !== undefined && batch === undefined) {
      // As the API of the tool: a name of the code, the query checked before the project is asked.
      const name = tableNameSchema.parse(decodeURIComponent(table));
      const parsed = rowsQuerySchema.parse(query);
      return json(
        200,
        await reader.read(params, async (target) => {
          await admin.require(target, "tables");
          if (filtersUseIn(parsed.filter)) await admin.require(target, "rows.in");
          return admin.get(target, `tables/${name}/rows`, adminRowsSchema, {
            query: asQuery(parsed),
            on404: "resource",
            on400: "relay",
          });
        }),
      );
    }
    if (runId !== undefined) {
      return json(
        200,
        await reader.read(params, (target) =>
          admin.get(target, `runs/${runId}`, adminRunSchema, { on404: "resource" }),
        ),
      );
    }
    if (stepRunId !== undefined && stepKey !== undefined) {
      // As the API of the tool: the key as the route reads it, encoded again for the project.
      const path = `runs/${stepRunId}/steps/${encodeURIComponent(decodeURIComponent(stepKey))}`;
      return json(
        200,
        await reader.read(params, (target) =>
          admin.get(target, path, adminStepSchema, { on404: "resource" }),
        ),
      );
    }
    const deployed = registry
      .get(params.environmentId)
      ?.deployed.find((item) => item.applicationId === applicationId);
    if (!(deployed && servesAdmin(deployed))) {
      throw new RelayRefusal(404, "No API of this id is deployed in this environment");
    }
    const document = await admin.openApi(deployed.url);
    return json(200, { readAt: new Date().toISOString(), routes: routesOf(document) });
  } catch (error) {
    return answerOf(error);
  }
}

/** Forgets the health of Local, and the one being read: asked again, after its key changed. */
export function forgetLocalHealth(environmentId: string) {
  reader.forgetHealth(environmentId);
}

/**
 * Forgets what was read of Local, and which environments are Local until the next list of the
 * projects: for the tests.
 */
export function forgetLocal() {
  registry.clear();
  unlisted ??= waitingForList();
  plans.clear();
  // Others in their place, rather than emptied: a read on its way goes on in those it began with,
  // and the next ones never share what it asks then.
  ({ admin, reader } = localReaders());
}
