import { z } from "zod";

import { runStatusSchema } from "./admin";

// The projects of the platform and their environments, as its API and its pages share them.

export const newProjectSchema = z.object({
  name: z.string().trim().min(1, "Donnez un nom au projet").max(100, "100 caractères au plus"),
});

/** The address of one API of the project, as the user pastes it: http(s), with no /admin/v1. */
const apiUrl = z
  .url({ protocol: /^https?$/, error: "Une adresse en http:// ou https://" })
  .transform((url) => url.replace(/\/+$/, "").replace(/\/admin\/v1$/, ""));

export const newEnvironmentSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Donnez un nom à l'environnement")
    .max(50, "50 caractères au plus"),
  url: apiUrl,
  key: z.string().trim().min(32, "La clé ADMIN_API_KEY du .env de l'API, 32 caractères au moins"),
});

export const environmentSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  url: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
});

export const projectSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  environments: z.array(environmentSchema),
});

export const projectsSchema = z.object({ projects: z.array(projectSchema) });

/**
 * Why an environment does not answer, as the platform tells it apart: no answer in time, a key
 * it refuses, an admin API closed (no ADMIN_API_KEY), an answer the platform cannot read, or
 * another failure of the API.
 */
export const ENVIRONMENT_PROBLEMS = [
  "unreachable",
  "refused",
  "closed",
  "incompatible",
  "failed",
  "outdated",
] as const;
export const environmentProblemSchema = z.enum(ENVIRONMENT_PROBLEMS);
export type EnvironmentProblem = z.infer<typeof environmentProblemSchema>;

export const environmentStateSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("up"),
    /**
     * The runs of the environment by status: those that are not finished (`counts: active`), or
     * all of them for a project of revision 0, which cannot count fewer.
     */
    runs: z.partialRecord(runStatusSchema, z.int()),
    counts: z.enum(["all", "active"]),
    /** What happened in the last hours, from revision 1. */
    recent: z.object({ hours: z.int(), runs: z.int(), failed: z.int() }).nullable(),
    workflows: z.int(),
    /** The revision of the admin API v1 the project serves. */
    revision: z.int(),
  }),
  z.object({ state: environmentProblemSchema, message: z.string() }),
]);

/** What the platform answers when it could not read an environment: 502, with the reason. */
export const environmentErrorSchema = z.object({
  statusCode: z.literal(502),
  problem: environmentProblemSchema,
  message: z.string(),
});

export type Project = z.infer<typeof projectSchema>;
export type Environment = z.infer<typeof environmentSchema>;
export type EnvironmentState = z.infer<typeof environmentStateSchema>;
