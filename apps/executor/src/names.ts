import { posix } from "node:path";

/** A refusal of what the API asked: a 400 with its reason. */
export class InvalidRequest extends Error {}

export const PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The id of a project: a uuid, which also names its folder. */
export function projectId(id: string) {
  if (!PROJECT_ID.test(id)) {
    throw new InvalidRequest("The project id must be a lowercase uuid");
  }
  return id;
}

/**
 * A branch name git accepts and no command can take for an option: letters, digits, `.`, `_`,
 * `-` and `/` separating parts, none starting with `.` or `-` nor ending with `.lock`, no `..`,
 * no `.` at the end. The same rule as `branchNameSchema` of @repo/schemas.
 */
export function branchName(name: string) {
  const parts = name.split("/");
  const valid =
    name.length > 0 &&
    name.length <= 200 &&
    /^[A-Za-z0-9._/-]+$/.test(name) &&
    !name.includes("..") &&
    !name.endsWith(".") &&
    !name.endsWith("/") &&
    parts.every(
      (part) =>
        part.length > 0 &&
        !part.startsWith(".") &&
        !part.startsWith("-") &&
        !part.endsWith(".lock"),
    );
  if (!valid) {
    throw new InvalidRequest(`Invalid branch name: ${name}`);
  }
  return name;
}

/**
 * A path inside the repository, relative and normalized with `/`: no `..`, no absolute path, no
 * `.git` part, no control character, nothing git would read as an option. The root is the
 * empty string.
 */
export function repoPath(path: string, { allowRoot = false } = {}) {
  if (path === "" && allowRoot) return "";
  const normalized = posix.normalize(path);
  const parts = normalized.split("/");
  const valid =
    path.length > 0 &&
    path.length <= 1024 &&
    !path.includes("\\") &&
    // oxlint-disable-next-line no-control-regex -- control characters are what it refuses
    !/[\u0000-\u001f\u007f]/.test(path) &&
    normalized === path &&
    !path.startsWith("/") &&
    !path.endsWith("/") &&
    !path.startsWith("-") &&
    parts.every((part) => part !== ".." && part !== "." && part !== "" && part !== ".git");
  if (!valid) {
    throw new InvalidRequest(`Invalid path: ${path}`);
  }
  return path;
}

/** A full object id, as git writes it. */
export function objectId(id: string) {
  if (!/^[0-9a-f]{40}$/.test(id)) {
    throw new InvalidRequest(`Invalid commit id: ${id}`);
  }
  return id;
}
