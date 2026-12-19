import {
  type AdminFeature,
  adminAppSchema,
  adminEngineSchema,
  adminInstancesSchema,
  adminLogsSchema,
  adminMetaSchema,
  adminMetricsSchema,
  adminRunsSchema,
  adminTablesSchema,
  adminWorkflowsSchema,
  servesFeature,
} from "@repo/schemas";
import type { z } from "zod";

/**
 * The routes of the admin API the platform reads without a parameter, each with the feature that
 * brings it and the schema it reads the answer with. They are the contract an application of any
 * kind serves (ADR 0032): what its meta lists, it answers as these schemas say.
 */
export const ADMIN_READ_ROUTES: readonly {
  feature: AdminFeature;
  path: string;
  schema: z.ZodType;
}[] = [
  { feature: "app", path: "app", schema: adminAppSchema },
  { feature: "workflows", path: "workflows", schema: adminWorkflowsSchema },
  { feature: "runs", path: "runs", schema: adminRunsSchema },
  { feature: "engine", path: "engine", schema: adminEngineSchema },
  { feature: "instances", path: "instances", schema: adminInstancesSchema },
  { feature: "tables", path: "tables", schema: adminTablesSchema },
  { feature: "metrics", path: "metrics", schema: adminMetricsSchema },
  { feature: "logs", path: "logs", schema: adminLogsSchema },
];

/** What an application answered to a GET under `/admin/v1/`. */
export type ContractAnswer = { status: number; body: unknown };

/** A route that does not answer as the contract says. */
export type ContractProblem = { path: string; problem: string };

/** The first lines of what a schema refused: enough to find the field. */
const MAX_ISSUES = 5;

function refused(path: string, error: z.ZodError): ContractProblem {
  const issues = error.issues
    .slice(0, MAX_ISSUES)
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
  return { path, problem: `The answer does not read: ${issues.join("; ")}` };
}

/**
 * Plays the contract of the admin API against an application, through `get` (a GET of
 * `/admin/v1/<path>` with its key): its meta, then each route of a feature it serves. Gives what
 * does not answer as the contract says, none when all does. A feature it does not serve is not
 * asked.
 */
export async function checkAdminContract(
  get: (path: string) => Promise<ContractAnswer>,
): Promise<ContractProblem[]> {
  const answered = await get("meta");
  if (answered.status !== 200) {
    return [{ path: "meta", problem: `It answered ${answered.status}, not 200` }];
  }
  const meta = adminMetaSchema.safeParse(answered.body);
  if (!meta.success) {
    return [refused("meta", meta.error)];
  }
  if (!meta.data.features.includes("explicit")) {
    return [
      {
        path: "meta",
        problem: "Its features do not list explicit: the contract is played from revision 20",
      },
    ];
  }
  const problems: ContractProblem[] = [];
  for (const route of ADMIN_READ_ROUTES) {
    if (!servesFeature(meta.data, route.feature)) {
      continue;
    }
    const { status, body } = await get(route.path);
    if (status !== 200) {
      problems.push({ path: route.path, problem: `It answered ${status}, not 200` });
      continue;
    }
    const read = route.schema.safeParse(body);
    if (!read.success) {
      problems.push(refused(route.path, read.error));
    }
  }
  return problems;
}
