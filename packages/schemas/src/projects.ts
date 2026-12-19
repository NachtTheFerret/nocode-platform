import { APPLICATION_FAMILIES } from "@repo/app-kinds";
import { z } from "zod";

import { adminAppSchema, runStatusSchema } from "./admin";
import { branchNameSchema } from "./repository";
import { say } from "./say";

// The projects of the platform and their environments, as its API and its pages share them.

/** The longest identifier: it goes in the addresses of the console. */
export const SLUG_MAX = 50;

/**
 * An identifier in the addresses of the console, as a slug of a definition: lowercase letters,
 * digits and dashes, a letter first, no dash last. Copied from packages/definition/src/fields.ts:
 * this package depends on zod and its words only.
 */
export const SLUG_PATTERN = /^[a-z](?:[a-z0-9-]*[a-z0-9])?$/;

/** Taken by a page of the console: `/projects/new`. */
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
  name: z
    .string()
    .trim()
    .min(1, { error: () => say("name.project") })
    .max(100, { error: () => say("common.maxCharacters", { max: "100" }) }),
});

/**
 * The colours a project or an environment may take: a palette whose text and tints read in both
 * themes. An environment's colour is the accent of its pages.
 */
export const PLACE_COLORS = [
  "slate",
  "red",
  "orange",
  "amber",
  "green",
  "teal",
  "sky",
  "blue",
  "violet",
  "pink",
] as const;
export const placeColorSchema = z.enum(PLACE_COLORS);
export type PlaceColor = z.infer<typeof placeColorSchema>;

/** The icons a project or an environment may take, by their name in the set of the console. */
export const PLACE_ICONS = [
  "box",
  "store",
  "shopping-cart",
  "briefcase",
  "building",
  "rocket",
  "globe",
  "cloud",
  "server",
  "database",
  "laptop",
  "smartphone",
  "flask-conical",
  "git-branch",
  "shield",
  "zap",
  "heart",
  "book-open",
  "truck",
  "users",
  "code",
  "layers",
] as const;
export const placeIconSchema = z.enum(PLACE_ICONS);
export type PlaceIcon = z.infer<typeof placeIconSchema>;

/** An icon and a colour as a form sends them: left out, they stay as they are; null, they go. */
const appearance = {
  icon: placeIconSchema.nullable().optional(),
  color: placeColorSchema.nullable().optional(),
};

/** Whether `url` is an http(s) address `new URL` reads, as the check of the format says. */
function isHttpUrl(url: string) {
  return URL.canParse(url) && /^https?:$/.test(new URL(url).protocol);
}

/**
 * The address of one API of the project, as the user pastes it: http(s), with no /admin/v1. The
 * platform appends `/admin/v1/<what it reads>` and sends the key there: credentials, a query or a
 * fragment would turn that suffix into something else, so they are refused, and the address is
 * kept as its origin and its path, normalized. Local addresses stay allowed: local use needs them.
 */
const apiUrl = z
  // zod runs the later checks after a failed one: they pass what is no http(s) address, which
  // gets this message alone. Not `abort`: a body of two shapes (addEnvironmentSchema) would then
  // fail both shapes alike, and say "Invalid input" instead of this message.
  .url({ protocol: /^https?$/, error: () => say("url.http") })
  .max(2048, { error: () => say("common.maxCharacters", { max: "2 048" }) })
  .refine(
    (url) => {
      if (!isHttpUrl(url)) {
        return true;
      }
      const { username, password } = new URL(url);
      return username === "" && password === "";
    },
    { error: () => say("url.noCredentials") },
  )
  // Checked on the text: an empty `?` or `#` leaves no trace in a parsed URL.
  .refine((url) => !isHttpUrl(url) || !/[?#]/.test(url), { error: () => say("url.noQuery") })
  .transform((url) => {
    const { origin, pathname } = new URL(url);
    return `${origin}${pathname}`.replace(/\/+$/, "").replace(/\/admin\/v1$/, "");
  });

/**
 * ADMIN_API_KEY as `pnpm bootstrap` writes it in the project: visible ASCII, no space. A line
 * break would make every request fail, with the key in the error that says so.
 */
export const adminKeySchema = z
  .string()
  .trim()
  .min(32, { error: () => say("adminKey.short") })
  .max(512, { error: () => say("common.maxCharacters", { max: "512" }) })
  .regex(/^[\x21-\x7E]*$/, { error: () => say("adminKey.characters") });

/**
 * What an application of a project is: an API, which serves an admin API, or a web app. Its family,
 * from `@repo/app-kinds`, which says what each can do (ADR 0032).
 */
export const APPLICATION_TYPES = APPLICATION_FAMILIES;
export const applicationTypeSchema = z.enum(APPLICATION_TYPES);
export type ApplicationType = z.infer<typeof applicationTypeSchema>;

/** The most applications a project has: what the Flux is drawn and tested for. */
export const MAX_APPLICATIONS = 12;

/** An identifier the user gives, or the one the platform computes from the name when none. */
const slug = (reserved: boolean) =>
  z
    .string()
    .trim()
    .max(SLUG_MAX, { error: () => say("common.maxCharacters", { max: SLUG_MAX }) })
    .regex(SLUG_PATTERN, { error: () => say("slug.format") })
    .refine((value) => !reserved || !RESERVED_SLUGS.includes(value), {
      error: () => say("slug.reserved"),
    });

const name = (empty: "name.group" | "name.environment" | "name.application" | "name.view") =>
  z
    .string()
    .trim()
    .min(1, { error: () => say(empty) })
    .max(50, { error: () => say("common.maxCharacters", { max: "50" }) });

/** The group an application is filed in, in its project: « Paiement », « Logistique ». */
const applicationGroup = name("name.group");

const environmentName = name("name.environment");

export const newApplicationSchema = z.object({
  /** Its id in the definition: what its admin API says it is. */
  slug: slug(false),
  name: name("name.application"),
  type: applicationTypeSchema,
  /** None: on its own. */
  group: applicationGroup.nullable().optional(),
});

/** Its name, and its group: left out, it stays; null, it leaves its group. */
export const renameApplicationSchema = z.object({
  name: name("name.application"),
  group: applicationGroup.nullable().optional(),
});
/** What a project is for, on its card, where two lines show of it. */
export const PROJECT_DESCRIPTION_MAX = 200;
/** The most tags a project takes, each a word or two: chips on its card, not a text. */
export const MAX_PROJECT_TAGS = 8;
const TAG_MAX = 24;

/**
 * What the general settings say of a project besides its name, for its card on the home page:
 * left out, each stays as it is; an empty description, no tag or a null group take it away.
 */
const about = {
  description: z
    .string()
    .trim()
    .max(PROJECT_DESCRIPTION_MAX, {
      error: () => say("common.maxCharacters", { max: PROJECT_DESCRIPTION_MAX }),
    })
    .optional(),
  tags: z
    .array(
      z
        .string()
        .trim()
        .min(1, { error: () => say("tags.empty") })
        .max(TAG_MAX, { error: () => say("tags.tooLong", { max: TAG_MAX }) }),
    )
    .max(MAX_PROJECT_TAGS, { error: () => say("tags.tooMany", { max: MAX_PROJECT_TAGS }) })
    // The filter of the home page reads them without case: « Client » and « client » are one.
    .refine(
      (tags) => new Set(tags.map((tag) => tag.toLocaleLowerCase("fr"))).size === tags.length,
      { error: () => say("tags.twice") },
    )
    .optional(),
  group: name("name.group").nullable().optional(),
};

export const renameProjectSchema = newProjectSchema.extend({ ...appearance, ...about });

/**
 * What an environment deploys of an application: its address, or nothing. The key goes with the
 * environment, one for all its APIs (ADR 0022).
 */
const deploymentInput = <Ref extends z.ZodType>(ref: Ref) =>
  z.discriminatedUnion("deployed", [
    z.object({
      application: ref,
      deployed: z.literal(true),
      url: apiUrl,
    }),
    z.object({ application: ref, deployed: z.literal(false) }),
  ]);

/** Each application named once in what an environment deploys. */
const onePerApplication = <Item extends { application: string }>(list: Item[]) =>
  new Set(list.map((item) => item.application)).size === list.length;

/** Each application of the project once, by its id: the form says what it knew. */
const deploymentsInput = z
  .array(deploymentInput(z.uuid()))
  .max(MAX_APPLICATIONS)
  .refine(onePerApplication, { error: () => say("applications.once") });

/**
 * The four environments of every project (ADR 0020), made with it in this order; none is added
 * or deleted. Local is read by the browser on the developer's machine, Dev deployed by the tool,
 * Staging and Production by the developer, their branch read only in the tool. Production takes
 * the accent its name gives (`accentOf` in the console).
 */
export const FIXED_ENVIRONMENTS = [
  {
    slug: "local",
    name: "Local",
    color: "green",
    branch: "dev",
    protected: false,
    deployedByTool: false,
    readByBrowser: true,
  },
  {
    slug: "dev",
    name: "Dev",
    color: "teal",
    branch: "dev",
    protected: false,
    deployedByTool: true,
    readByBrowser: false,
  },
  {
    slug: "staging",
    name: "Staging",
    color: "slate",
    branch: "staging",
    protected: true,
    deployedByTool: false,
    readByBrowser: false,
  },
  {
    slug: "production",
    name: "Production",
    color: null,
    branch: "main",
    protected: true,
    deployedByTool: false,
    readByBrowser: false,
  },
] as const satisfies readonly {
  slug: string;
  name: string;
  color: PlaceColor | null;
  branch: string;
  protected: boolean;
  deployedByTool: boolean;
  readByBrowser: boolean;
}[];

export type FixedEnvironment = (typeof FIXED_ENVIRONMENTS)[number]["slug"];

/**
 * An environment as its form saves it: its name, its look, its branch, and what it deploys of
 * each application. What it is stays as the project was made: Dev names no address, the executor
 * gives them; Local names no key, the browser keeps it.
 */
export const saveEnvironmentSchema = z.object({
  name: environmentName,
  ...appearance,
  /** The branch it runs; null: none. Left out, it stays as it is. */
  branch: branchNameSchema.nullable().optional(),
  /** Its branch read only in the tool. Left out, it stays as it is. */
  protected: z.boolean().optional(),
  /**
   * The ADMIN_API_KEY its APIs share (ADR 0022). Left out, the kept one goes on to the addresses
   * it went to, never to a new one. Local takes none: it stays in the browser.
   */
  key: adminKeySchema.optional(),
  deployments: deploymentsInput,
});

/** A new project, with its applications; its four environments come with it. */
export const createProjectSchema = newProjectSchema.extend({
  slug: slug(true).optional(),
  ...appearance,
  applications: z
    .array(newApplicationSchema)
    .max(MAX_APPLICATIONS, { error: () => say("applications.tooMany", { max: MAX_APPLICATIONS }) })
    .refine((list) => new Set(list.map((item) => item.slug)).size === list.length, {
      error: () => say("applications.sameSlug"),
    })
    .refine((list) => new Set(list.map((item) => item.name)).size === list.length, {
      error: () => say("applications.sameName"),
    })
    .optional(),
});

/**
 * An application of a project: a folder `apps/<slug>` of its repository, on the default branch or
 * on the one Dev runs, with its name in the console and its group, which the code does not say.
 */
export const applicationSchema = z.object({
  id: z.uuid(),
  /** Its folder in `apps/`. */
  slug: z.string(),
  name: z.string(),
  type: applicationTypeSchema,
  /** The group it is filed in, in its project; none: on its own. */
  group: z.string().nullable(),
  /**
   * Since when neither branch has a folder for it that reads as an application, as the platform
   * last read them; null while one has it, or before its repository is read.
   */
  missingSince: z.iso.datetime({ offset: true }).nullable(),
  /**
   * Made in the console, its folder never yet read on these branches (« À venir »): its
   * `missingSince` is when it was made.
   */
  upcoming: z.boolean(),
});

const PORT = { error: () => say("common.port") };

/**
 * The kinds of `@repo/app-kinds` the console can make an API of: the tool's own, NestJS, and a
 * guest, FastAPI (ADR 0032), each from its model in the generator.
 */
export const NEW_APPLICATION_KINDS = ["nestjs", "fastapi"] as const;
export type NewApplicationKind = (typeof NEW_APPLICATION_KINDS)[number];

/**
 * A new application of a project (« Nouvelle application », F-application-nouvelle): its folder
 * `apps/<slug>` made from the model of an API of `kind`, as drafts of `branch`.
 */
export const createApplicationSchema = z.object({
  name: name("name.application"),
  /** Its folder in `apps/`. */
  slug: slug(true),
  type: z.literal("api"),
  /** The model it is made from; NestJS when not said, as before there was a choice. */
  kind: z.enum(NEW_APPLICATION_KINDS).default("nestjs"),
  /** Where it listens on a developer's machine: the PORT of its `.env.example`. */
  port: z.int(PORT).min(1024, PORT).max(65_535, PORT),
  branch: branchNameSchema,
});

export const createdApplicationSchema = z.object({
  application: applicationSchema,
  /** The files of its folder, drafts of the branch. */
  files: z.array(z.string()),
});

/** Why a folder of `apps/` is not read as an application. */
export const unrecognisedReasonSchema = z.enum([
  /** Its name cannot be an identifier. */
  "name",
  "no_package",
  /** Its package.json is not a JSON object. */
  "not_json",
  /** Neither an API of the tool nor a site, by its dependencies. */
  "neither",
  "submodule",
  "symlink",
  /** The project has as many applications as the tool holds. */
  "full",
]);

/** A folder of `apps/` the platform does not read as an application, and why. */
export const unrecognisedFolderSchema = z.object({
  /** Its name in `apps/`. */
  folder: z.string(),
  reason: unrecognisedReasonSchema,
});

/**
 * Why the folders were not read: the project has no repository yet, or the executor did not
 * answer. The applications are then as last read.
 */
export const APPLICATIONS_READ_PROBLEMS = ["no_repository", "executor_unavailable"] as const;

/**
 * The applications of a project, as the folders `apps/*` of its default branch and of Dev's have
 * them, read again: the rows follow them, a new folder taking a row, a folder gone leaving its own.
 */
export const applicationsReadSchema = z.object({
  /** The branch read: the default branch of the repository; null when none was read. */
  branch: z.string().nullable(),
  /** The branch Dev runs, read too: an application made there runs before it is merged. */
  devBranch: z.string().nullable(),
  problem: z.enum(APPLICATIONS_READ_PROBLEMS).nullable(),
  /** This read changed the applications: the project read before is out of date. */
  changed: z.boolean(),
  /** In the order they were found. */
  applications: z.array(applicationSchema),
  /**
   * The kind of each application whose folder this read found, by its id: the id of a kind of
   * `@repo/app-kinds` (`nestjs`, `fastapi`, `vite`). Read from its code, never stored (ADR 0032).
   */
  kinds: z.record(z.string(), z.string()),
  /** By name. */
  unrecognised: z.array(unrecognisedFolderSchema),
});

/** Where an environment deploys an application: never its key, only when it was given. */
export const deploymentSchema = z.object({
  applicationId: z.uuid(),
  url: z.string(),
  keySetAt: z.iso.datetime({ offset: true }).nullable(),
});

export const environmentSchema = z.object({
  id: z.uuid(),
  slug: z.string(),
  name: z.string(),
  icon: placeIconSchema.nullable(),
  color: placeColorSchema.nullable(),
  /** The branch of the repository it runs; null until set. */
  branch: z.string().nullable(),
  /** Its branch opens read only in the editor, and takes no commit from the tool. */
  protected: z.boolean(),
  /** Dev: the executor deploys it at each commit on its branch; its addresses are automatic. */
  deployedByTool: z.boolean(),
  /** Local: read by the browser, which keeps its key; the platform never calls it. */
  readByBrowser: z.boolean(),
  createdAt: z.iso.datetime({ offset: true }),
  /** In the order the applications were declared. */
  deployments: z.array(deploymentSchema),
});

export const projectSchema = z.object({
  id: z.uuid(),
  slug: z.string(),
  name: z.string(),
  icon: placeIconSchema.nullable(),
  color: placeColorSchema.nullable(),
  /** What it is for, on its card; empty when none was written. */
  description: z.string(),
  /** In the order they were given. */
  tags: z.array(z.string()),
  /** The group of the home page it is filed in; none: on its own. */
  group: z.string().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  /** In the order they were found, or declared at its creation. */
  applications: z.array(applicationSchema),
  environments: z.array(environmentSchema),
});

/**
 * A test of an address before it is saved: the admin API of an API with its key, or a web app's
 * page. Without a key, the one the platform keeps for this application in this environment, at
 * the same address only: a kept key never goes to another address.
 */
export const connectionTestSchema = z.object({
  type: applicationTypeSchema,
  url: apiUrl,
  key: adminKeySchema.optional(),
  stored: z
    .object({ projectId: z.uuid(), environmentId: z.uuid(), applicationId: z.uuid() })
    .optional(),
});

export const projectsSchema = z.object({ projects: z.array(projectSchema) });

/**
 * Why an environment does not answer, as the platform tells it apart: no answer in time, a key
 * it refuses, an admin API closed (no ADMIN_API_KEY), an answer the platform cannot read, or
 * another failure of the API; or an address the platform does not connect to (`blocked`); or an
 * address where another application of the project answers (`mismatch`, from revision 2).
 */
export const ENVIRONMENT_PROBLEMS = [
  "unreachable",
  "refused",
  "closed",
  "incompatible",
  "failed",
  "outdated",
  "blocked",
  "mismatch",
] as const;
export const environmentProblemSchema = z.enum(ENVIRONMENT_PROBLEMS);
export type EnvironmentProblem = z.infer<typeof environmentProblemSchema>;

/** What runs of the environment its reader counted: by status, lately, the last failure. */
const figuresSchema = z.object({
  /** Not finished: pending, running, asleep, waiting. */
  active: z.int(),
  recent: z.object({ hours: z.int(), runs: z.int(), failed: z.int() }).nullable(),
  lastFailedAt: z.iso.datetime({ offset: true }).nullable(),
  /** Due for longer than the catch-up allows; null before revision 2. */
  overdue: z.int().nullable(),
});

/** How an application of an environment answers, and what its workflows did. */
export const applicationHealthSchema = z.object({
  applicationId: z.uuid(),
  state: z.union([z.literal("up"), environmentProblemSchema]),
  message: z.string().optional(),
  /** An API: which application answered (revision 2), and its revision. */
  self: z.string().nullable(),
  revision: z.int().nullable(),
  /** An API that answers: the features its meta lists (ADR 0032); absent otherwise. */
  features: z.array(z.string()).optional(),
  /** An API of revision 11 that knows the commit it runs (ADR 0022); absent otherwise. */
  commit: z.string().optional(),
  /** An API of revision 12: how many processes of its app run, seen within 30 s; absent before. */
  instances: z.int().optional(),
  /** A web app: the status of its page. */
  http: z.object({ status: z.int() }).nullable(),
  /** The figures of the workflows its description claims; null when they cannot be told. */
  figures: figuresSchema.nullable(),
});

/**
 * An environment, as the sum of its applications: one list of runs, read through one API (the
 * reader: the highest revision that answers), split between the applications by the workflows
 * each one describes. What no description claims is told apart (`unattributed`).
 */
export const environmentHealthSchema = z.object({
  checkedAt: z.iso.datetime({ offset: true }),
  applications: z.array(applicationHealthSchema),
  environment: z.discriminatedUnion("state", [
    z.object({
      state: z.literal("up"),
      reader: z.uuid(),
      revision: z.int(),
      runs: z.partialRecord(runStatusSchema, z.int()),
      counts: z.enum(["all", "active"]),
      recent: z.object({ hours: z.int(), runs: z.int(), failed: z.int() }).nullable(),
      workflows: z.int(),
      lastFailedAt: z.iso.datetime({ offset: true }).nullable(),
      overdue: z
        .object({
          runs: z.int(),
          oldest: z.iso.datetime({ offset: true }).nullable(),
          workflows: z
            .array(
              z.object({
                slug: z.string(),
                runs: z.int(),
                oldest: z.iso.datetime({ offset: true }).nullable(),
              }),
            )
            .nullable(),
        })
        .nullable(),
      outbox: z
        .object({ pending: z.int(), oldest: z.iso.datetime({ offset: true }).nullable() })
        .nullable(),
      unattributed: z.object({
        workflows: z.array(z.string()),
        recent: z.object({ runs: z.int(), failed: z.int() }),
      }),
    }),
    /** Every API of the environment failed: the runs cannot be read. */
    z.object({ state: z.literal("unread"), message: z.string() }),
    /** No API is deployed there: no runs to read. */
    z.object({ state: z.literal("none") }),
  ]),
  notices: z.array(
    z.discriminatedUnion("kind", [
      /** Two applications describe one workflow: the first declared counts it. */
      z.object({
        kind: z.literal("claimedTwice"),
        slug: z.string(),
        applications: z.array(z.uuid()),
      }),
      /** An application describes a durable workflow the database does not know: another base? */
      z.object({ kind: z.literal("notInDatabase"), applicationId: z.uuid() }),
    ]),
  ),
});

/** The most views a project keeps. */
export const MAX_SAVED_VIEWS = 50;

/** How the runs of a view are sorted, as the runs page says it (ADR 0018). */
export const RUN_ORDERS = ["recent", "oldest", "longest", "shortest"] as const;

/** The conditions of the runs page a view keeps, as its address does (ADR 0018). */
export const savedViewQuerySchema = z.strictObject({
  workflow: z.string().max(2000).optional(),
  status: z.string().max(200).optional(),
  version: z.int().min(1).optional(),
  since: z.string().max(40).optional(),
  before: z.string().max(40).optional(),
  duration: z.string().max(40).optional(),
  step: z.string().max(500).optional(),
  error: z.string().max(200).optional(),
  q: z.string().max(200).optional(),
  sort: z.enum(RUN_ORDERS).optional(),
});

/** A list of runs a viewer named, by project: valid in each of its environments. */
export const savedViewSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  query: savedViewQuerySchema,
  createdAt: z.iso.datetime({ offset: true }),
});
export const savedViewsSchema = z.object({ views: z.array(savedViewSchema) });

export const newSavedViewSchema = z.object({
  name: name("name.view"),
  query: savedViewQuerySchema,
});

/** Its name, its conditions, or both: what is left out stays. */
export const saveViewSchema = z
  .object({
    name: name("name.view").optional(),
    query: savedViewQuerySchema.optional(),
  })
  .refine((body) => body.name !== undefined || body.query !== undefined, {
    error: () => say("view.nothing"),
  });

export type SavedView = z.infer<typeof savedViewSchema>;

/** At most this many workflows hidden from the statistics of a project. */
export const MAX_HIDDEN_STATS = 200;

/** The slug of a workflow, as the definitions write it: kebab-case. */
export const workflowSlugSchema = z
  .string()
  .max(100)
  .regex(/^[a-z](?:[a-z0-9-]*[a-z0-9])?$/, { error: () => say("common.workflowSlug") });

/**
 * The workflows whose runs the statistics of the console leave out (ADR 0022, « Masquer des
 * statistiques »), by project, by slug, in the order of their slugs.
 */
export const hiddenStatsSchema = z.object({ workflows: z.array(z.string()) });
export type HiddenStats = z.infer<typeof hiddenStatsSchema>;

/** A JSON Schema, as the OpenAPI of an API gives it: read by the console, never checked. */
const jsonSchema = z.record(z.string(), z.unknown());

/** A route an API serves, as its OpenAPI says it: what it takes, what it gives, what it is for. */
export const applicationRouteSchema = z.object({
  method: z.string(),
  /** With its parameters in braces: `/orders/{id}/pay`. */
  path: z.string(),
  operationId: z.string().nullable(),
  /** The module of the definition its workflow is filed in; none at the root. */
  module: z.string().nullable(),
  /**
   * A route of the admin API every generated API serves (ADR 0022), not one of the project:
   * listed, marked « système ».
   */
  system: z.boolean(),
  /** Its label, in a line. */
  summary: z.string().nullable(),
  /** Its documentation, in Markdown. */
  description: z.string().nullable(),
  parameters: z.array(
    z.object({
      name: z.string(),
      in: z.enum(["path", "query", "header", "cookie"]),
      required: z.boolean(),
      description: z.string().nullable(),
      schema: jsonSchema.nullable(),
    }),
  ),
  body: z.object({ required: z.boolean(), schema: jsonSchema.nullable() }).nullable(),
  responses: z.array(
    z.object({
      status: z.string(),
      description: z.string().nullable(),
      schema: jsonSchema.nullable(),
    }),
  ),
});

/** The routes of an API, read from the OpenAPI it serves at /docs-json, and when. */
export const applicationRoutesSchema = z.object({
  readAt: z.iso.datetime({ offset: true }),
  routes: z.array(applicationRouteSchema),
});

export type ApplicationRoute = z.infer<typeof applicationRouteSchema>;

/** The description of each API of an environment: read now, kept from earlier, or none. */
export const environmentPlanSchema = z.object({
  applications: z.array(
    z.object({
      applicationId: z.uuid(),
      source: z.enum(["live", "kept", "none"]),
      readAt: z.iso.datetime({ offset: true }).nullable(),
      plan: adminAppSchema.nullable(),
      problem: environmentProblemSchema.optional(),
    }),
  ),
});

/** What a connection test found: never a 424, a state, with what answered. */
export const connectionResultSchema = z.object({
  state: z.union([z.literal("up"), environmentProblemSchema]),
  message: z.string().optional(),
  /** An API: which application answered (revision 2), and the revision of its admin API. */
  self: z.string().nullable().optional(),
  revision: z.int().optional(),
  /** A web app: the status of its page. */
  http: z.object({ status: z.int() }).optional(),
  /** How long it took to answer, in milliseconds. */
  ms: z.int(),
});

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

/**
 * The status of an answer about something the platform asked and that failed: an environment, the
 * remote of a repository, its host. Never 502 nor 504, which say it best: Cloudflare puts a page
 * of its own in place of these two, and the reason the console reads in the body was lost (test of
 * 2026-12-15, L17).
 */
export const FAILED_DEPENDENCY = 424;

/** What the platform answers when it could not read an environment: 424, with the reason. */
export const environmentErrorSchema = z.object({
  statusCode: z.literal(FAILED_DEPENDENCY),
  problem: environmentProblemSchema,
  message: z.string(),
});

export type Project = z.infer<typeof projectSchema>;
export type Application = z.infer<typeof applicationSchema>;
export type ApplicationsRead = z.infer<typeof applicationsReadSchema>;
export type CreatedApplication = z.infer<typeof createdApplicationSchema>;
export type Environment = z.infer<typeof environmentSchema>;
export type ConnectionResult = z.infer<typeof connectionResultSchema>;
export type ApplicationHealth = z.infer<typeof applicationHealthSchema>;
export type EnvironmentHealth = z.infer<typeof environmentHealthSchema>;
export type EnvironmentPlan = z.infer<typeof environmentPlanSchema>;
export type EnvironmentState = z.infer<typeof environmentStateSchema>;

export type UnrecognisedFolder = z.infer<typeof unrecognisedFolderSchema>;
export type UnrecognisedReason = z.infer<typeof unrecognisedReasonSchema>;
