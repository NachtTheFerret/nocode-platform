import { z } from "zod";

// The git repository of a project, which the executor holds (ADR 0020), as the API and the pages
// share it.

const datetime = z.iso.datetime({ offset: true });

/**
 * A branch name the executor takes: letters, digits, `.`, `_`, `-`, and `/` between parts, none
 * starting with `.` or `-`, no `..`, no `.lock` at the end. The same rule as apps/executor's.
 */
export const branchNameSchema = z
  .string()
  .trim()
  .min(1, "Nom de branche requis")
  .max(200, "200 caractères au plus")
  .regex(/^[A-Za-z0-9._/-]+$/, "Lettres sans accent, chiffres, « . », « _ », « - » et « / »")
  .refine(
    (name) =>
      !name.includes("..") &&
      !name.endsWith(".lock") &&
      name
        .split("/")
        .every((part) => part.length > 0 && !part.startsWith(".") && !part.startsWith("-")),
    "Pas de « .. », de partie vide ou qui commence par « . » ou « - », ni de « .lock » à la fin",
  );

/** The address of a remote: https, without credentials, which the token carries instead. */
export const remoteUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine((url) => {
    try {
      const parsed = new URL(url);
      return parsed.protocol === "https:" && !parsed.username && !parsed.password;
    } catch {
      return false;
    }
  }, "Une adresse https, sans identifiant ni mot de passe : le jeton se donne à part");

/** A token that reads and pushes the remote; it never comes back from the API. */
export const repositoryTokenSchema = z.string().trim().min(1, "Jeton requis").max(4096);

export const remoteSchema = z.object({
  url: remoteUrlSchema,
  /** None for a public repository read without a token (it cannot be pushed to). */
  token: repositoryTokenSchema.optional(),
});

/**
 * How a project gets its repository: `empty`, a new monorepo committed by the platform, pushed to
 * `remote` if one is given (it must be empty); `remote`, the repository at `remote` as it is.
 */
export const createRepositorySchema = z
  .object({
    start: z.enum(["empty", "remote"]),
    /** The branch of the first commit; a repository that exists keeps its own. */
    defaultBranch: branchNameSchema.default("main"),
    remote: remoteSchema.optional(),
  })
  .refine((body) => body.start === "empty" || body.remote !== undefined, {
    message: "Adresse du dépôt requise",
    path: ["remote"],
  });

export const replaceTokenSchema = z.object({ token: repositoryTokenSchema });

export const newBranchSchema = z.object({ name: branchNameSchema, from: branchNameSchema });

export const repositoryBranchSchema = z.object({ name: z.string(), head: z.string() });

/** A branch made by the platform: pushed when the project has a remote. */
export const createdBranchSchema = repositoryBranchSchema.extend({ pushed: z.boolean() });

export const repositorySchema = z.object({
  /** Null: the project has no repository yet, and every other field is null. */
  createdAt: datetime.nullable(),
  /** Null while the code lives in the executor only. */
  remote: z
    .object({
      url: z.string(),
      /** The last 4 characters of the token; null without one. */
      tokenHint: z.string().nullable(),
      tokenSetAt: datetime.nullable(),
    })
    .nullable(),
  fetchedAt: datetime.nullable(),
  /** What the executor holds; null when it does not answer. */
  workspace: z
    .object({ defaultBranch: z.string(), branches: z.array(repositoryBranchSchema) })
    .nullable(),
});

/** A folder or a file on a branch: the root is the empty path. */
export const repositoryPathQuerySchema = z.object({
  branch: branchNameSchema,
  path: z.string().max(1024).default(""),
});

export const repositoryTreeSchema = z.object({
  branch: z.string(),
  path: z.string(),
  /** Folders first, then by name. */
  entries: z.array(
    z.object({
      name: z.string(),
      path: z.string(),
      type: z.enum(["folder", "file", "symlink", "submodule"]),
      /** A file's size in bytes; null for the others. */
      size: z.int().nullable(),
    }),
  ),
});

export const repositoryFileSchema = z.object({
  branch: z.string(),
  path: z.string(),
  sha: z.string(),
  size: z.int(),
  /** The commit it was read at. */
  commit: z.string(),
  /** `binary`: not UTF-8 text, or with a NUL byte; its content is null. */
  encoding: z.enum(["utf-8", "binary"]),
  content: z.string().nullable(),
});

/** What failed with the repository, for the page to say it. */
export const REPOSITORY_PROBLEMS = [
  /** The executor does not answer, or refuses the platform (its secret). */
  "executor_unavailable",
  /** The remote refused the token. */
  "remote_auth",
  "remote_unreachable",
  "remote_failed",
  /** The remote moved since the last fetch. */
  "remote_moved",
  "remote_not_empty",
  "has_remote",
  "no_remote",
  "workspace_exists",
  "branch_exists",
  /** The branch moved since the change was made. */
  "branch_moved",
  "not_found",
  "invalid",
  "too_large",
] as const;

export const repositoryProblemSchema = z.enum(REPOSITORY_PROBLEMS);

export const repositoryErrorSchema = z.object({
  statusCode: z.int(),
  problem: repositoryProblemSchema,
  message: z.string(),
});

export type Repository = z.infer<typeof repositorySchema>;
export type RepositoryTree = z.infer<typeof repositoryTreeSchema>;
export type RepositoryFile = z.infer<typeof repositoryFileSchema>;
export type RepositoryProblem = z.infer<typeof repositoryProblemSchema>;
