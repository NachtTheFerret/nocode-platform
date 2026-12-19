import { kindOfManifest } from "@repo/app-kinds";
import {
  type ApplicationType,
  SLUG_MAX,
  SLUG_PATTERN,
  type UnrecognisedReason,
} from "@repo/schemas";

/**
 * What a folder of `apps/` is to the platform: an application of a type, and the kind of
 * `@repo/app-kinds` it is of, or why it is not one.
 */
export type FolderRead =
  | { folder: string; type: ApplicationType; kind: string }
  | { folder: string; reason: UnrecognisedReason };

/**
 * A folder `apps/<folder>` by its `package.json` (null: it has none): of a kind of
 * `@repo/app-kinds`, whose family it takes (an API, which depends on NestJS and the engine, a
 * site, which depends on Vite), or of none, with why. Its name is its identifier in the console
 * and in its admin API.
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
  const kind = kindOfManifest(parsed as Record<string, unknown>);
  return kind ? { folder, type: kind.family, kind: kind.id } : { folder, reason: "neither" };
}
