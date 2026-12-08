import type { GeneratedFile } from "./generate";
import { type BaseOptions, generateMonorepo, testsAfter } from "./monorepo";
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

/**
 * The files of one more application of the type `api`, in `apps/<app>` of the monorepo of the
 * project `title`, which has the applications `others` already: its tests run after theirs, as
 * the apps share the database of the tests. `port` is where it listens on a developer's machine.
 * Formatted as the base formats its code.
 */
export async function applicationFiles(
  title: string,
  app: { id: string; port: number },
  others: readonly string[],
  options?: BaseOptions,
): Promise<GeneratedFile[]> {
  const { files } = generateMonorepo(
    {
      project: { format_version: 1, version: 1, name: title },
      apps: [{ id: app.id, version: 1, type: "api", port: app.port }],
      tables: [],
      events: [],
      workflows: [],
      blocks: [],
    },
    undefined,
    options,
  );
  const folder = `apps/${app.id}/`;
  const turbo = `${folder}turbo.jsonc`;
  const mine = files
    .filter((file) => file.path.startsWith(folder))
    .map((file) =>
      file.path === turbo
        ? {
            ...file,
            content: testsAfter(
              file.path,
              file.content,
              others.map((other) => [
                `${other}#test`,
                "The apps share the database of the tests: one after the other.",
              ]),
            ),
          }
        : file,
    );
  // The options of the base's formatter, which the app's folder does not hold.
  const formatter = files.filter((file) => file.path === ".oxfmtrc.json");
  return (await formatFiles([...mine, ...formatter])).filter((file) =>
    file.path.startsWith(folder),
  );
}
