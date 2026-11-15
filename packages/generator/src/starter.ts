import type { GeneratedFile } from "./generate";
import { type BaseOptions, generateMonorepo } from "./monorepo";
import { formatFiles } from "./project";

/**
 * The monorepo a project starts from in the platform: the base, and one application of the type
 * `api` in `apps/<app>`, with no workflow yet, formatted as the project formats its code.
 */
export function starterFiles(
  title: string,
  app: string,
  options?: BaseOptions,
): Promise<GeneratedFile[]> {
  const { files } = generateMonorepo(
    {
      project: { format_version: 1, version: 1, name: title },
      apps: [{ id: app, version: 1, type: "api" }],
      tables: [],
      events: [],
      workflows: [],
      blocks: [],
    },
    undefined,
    options,
  );
  return formatFiles(files);
}
