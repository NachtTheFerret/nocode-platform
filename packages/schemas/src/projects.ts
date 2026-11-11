import { z } from "zod";

import { runStatusSchema } from "./admin";

// The projects of the platform and their environments, as its API and its pages share them.

/** The longest identifier: it goes in the addresses of the console. */
export const SLUG_MAX = 50;

/**
 * An identifier in the addresses of the console, as a slug of a definition: lowercase letters,
 * digits and dashes, a letter first, no dash last. Copied from packages/definition/src/fields.ts:
 * this package depends on zod only.
 */
export const SLUG_PATTERN = /^[a-z](?:[a-z0-9-]*[a-z0-9])?$/;

/** Taken by pages of the console: `/projects/new`, `…/environments/new`. */
export const RESERVED_SLUGS: readonly string[] = ["new"];

const trimDashes = (text: string) => text.replace(/^-+|-+$/g, "");

/**
 * The identifier a name gives: its letters without accents, in lowercase, and its digits, the rest
 * a dash, at most `SLUG_MAX` long; `fallback` for a name with none of them, and before one that
 * starts with a digit. The migration applications-from-environments does the same in SQL
 * (`pg_temp.slug_of`): apps/api/src/projects/migration.test.ts checks that the two agree.
 */
export function slugOf(name: string, fallback: string) {
  const cleaned = trimDashes(
    name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[Œœ]/g, "oe")
      .replace(/[Ææ]/g, "ae")
      .replace(/ß/g, "ss")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-"),
  );
  const slug = trimDashes(cleaned.slice(0, SLUG_MAX));
  if (slug === "") {
    return fallback;
  }
  return /^[0-9]/.test(slug) ? trimDashes(`${fallback}-${slug}`.slice(0, SLUG_MAX)) : slug;
}

/**
 * The first of `base`, `base-2`, `base-3`… that is neither taken nor reserved, at most `SLUG_MAX`
 * long, as the migration numbers the identifiers two names share.
 */
export function freeSlug(base: string, taken: ReadonlySet<string>) {
  let slug = base;
  for (let n = 2; RESERVED_SLUGS.includes(slug) || taken.has(slug); n += 1) {
    slug = `${base.slice(0, SLUG_MAX - 1 - String(n).length).replace(/-+$/, "")}-${n}`;
  }
  return slug;
}

export const newProjectSchema = z.object({
  name: z.string().trim().min(1, "Donnez un nom au projet").max(100, "100 caractères au plus"),
});

/**
 * The address of one API of the project, as the user pastes it: http(s), with no /admin/v1. The
 * platform appends `/admin/v1/<what it reads>` and sends the key there: credentials, a query or a
 * fragment would turn that suffix into something else, so they are refused, and the address is
 * kept as its origin and its path, normalized. Local addresses stay allowed: local use needs them.
 */
const apiUrl = z
  // `abort`: zod runs the later checks after a failed one, and the refines parse the address, which
  // would throw on what is not one. A value that is no http(s) address gets this message alone.
  .url({ protocol: /^https?$/, error: "Une adresse en http:// ou https://", abort: true })
  .max(2048, "2 048 caractères au plus")
  .refine((url) => {
    const { username, password } = new URL(url);
    return username === "" && password === "";
  }, "Sans identifiant ni mot de passe : l'outil s'annonce avec la clé")
  // Checked on the text: an empty `?` or `#` leaves no trace in a parsed URL.
  .refine((url) => !/[?#]/.test(url), "Sans ? ni # : l'adresse de l'API seulement")
  .transform((url) => {
    const { origin, pathname } = new URL(url);
    return `${origin}${pathname}`.replace(/\/+$/, "").replace(/\/admin\/v1$/, "");
  });

/**
 * ADMIN_API_KEY as `pnpm bootstrap` writes it in the project: visible ASCII, no space. A line
 * break would make every request fail, with the key in the error that says so.
 */
const adminKey = z
  .string()
  .trim()
  .min(32, "La clé ADMIN_API_KEY du .env de l'API, 32 caractères au moins")
  .max(512, "512 caractères au plus")
  .regex(
    /^[\x21-\x7E]*$/,
    "Sans espace, accent ni retour à la ligne : la clé telle que dans le .env",
  );

export const newEnvironmentSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Donnez un nom à l'environnement")
    .max(50, "50 caractères au plus"),
  url: apiUrl,
  key: adminKey,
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
 * another failure of the API; or an address the platform does not connect to (`blocked`).
 */
export const ENVIRONMENT_PROBLEMS = [
  "unreachable",
  "refused",
  "closed",
  "incompatible",
  "failed",
  "outdated",
  "blocked",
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
