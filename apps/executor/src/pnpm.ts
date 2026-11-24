/** A program and the arguments that come before those of the command. */
export interface Program {
  bin: string;
  args: string[];
}

/** The last segment of a path, on Windows as elsewhere. */
const fileName = (path: string) => path.split(/[\\/]/).at(-1) ?? path;

/**
 * How the executor starts pnpm: what PNPM names, `pnpm` on the PATH by default.
 *
 * Commands run without a shell, and on Windows `pnpm` on the PATH is a `.cmd`, which Node does not
 * start without one. There, by default, it starts the pnpm that runs it (`npm_execpath`, under
 * `pnpm dev`). A JavaScript entry (`pnpm.cjs`, installed by npm or corepack) runs with this Node.
 */
export function pnpmCommand(
  configured: string,
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): Program {
  const running = env.npm_execpath;
  const name =
    configured === "pnpm" &&
    platform === "win32" &&
    running !== undefined &&
    /^pnpm(\.exe|\.[cm]?js)?$/i.test(fileName(running))
      ? running
      : configured;
  return /\.[cm]?js$/i.test(name)
    ? { bin: process.execPath, args: [name] }
    : { bin: name, args: [] };
}
