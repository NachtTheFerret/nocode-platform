import {
  type ApplicationType,
  SLUG_MAX,
  SLUG_PATTERN,
  type UnrecognisedReason,
} from "@repo/schemas";

/** What a folder of `apps/` is to the platform: an application of a type, or why it is not one. */
export type FolderRead =
  | { folder: string; type: ApplicationType }
  | { folder: string; reason: UnrecognisedReason };

/** The packages that make an API of the tool: NestJS, and the engine whose admin API it reads. */
const API_PACKAGES = ["@nestjs/core", "@repo/workflow"];
/** The package that makes a site. */
const WEB_PACKAGE = "vite";

const dependenciesOf = (manifest: Record<string, unknown>) =>
  new Set(
    ["dependencies", "devDependencies"].flatMap((key) => {
      const listed = manifest[key];
      return typeof listed === "object" && listed !== null ? Object.keys(listed) : [];
    }),
  );

/**
 * A folder `apps/<folder>` by its `package.json` (null: it has none): an API, which depends on
 * NestJS and the engine, a site, which depends on Vite, or neither, with why. Its name is its
 * identifier in the console and in its admin API.
 */
export function readFolder(folder: string, manifest: string | null): FolderRead {
  if (folder.length > SLUG_MAX || !SLUG_PATTERN.test(folder)) {
    return { folder, reason: "name" };
  }
  if (manifest === null) return { folder, reason: "no_package" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(manifest);
  } catch {
    return { folder, reason: "not_json" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { folder, reason: "not_json" };
  }
  const dependencies = dependenciesOf(parsed as Record<string, unknown>);
  if (API_PACKAGES.every((name) => dependencies.has(name))) return { folder, type: "api" };
  if (dependencies.has(WEB_PACKAGE)) return { folder, type: "web" };
  return { folder, reason: "neither" };
}
