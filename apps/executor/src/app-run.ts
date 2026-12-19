import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { APP_KINDS, type AppKind, dependenciesOf, detectKind } from "@repo/app-kinds";

/** How Dev runs an application: what its kind says (ADR 0032). */
export type AppRun = NonNullable<AppKind["run"]>;

/**
 * How Dev ran every API before the kinds of ADR 0032, those of NestJS: taken for a folder whose
 * kind it cannot tell (a `package.json` gone or unreadable), so that it is started as before.
 */
const AS_BEFORE: AppRun = APP_KINDS.find((kind) => kind.id === "nestjs")!.run!;

/** How Dev runs the application of `folder`, an `apps/<id>` of the project, by its kind. */
export async function runOf(folder: string): Promise<AppRun> {
  try {
    const manifest: unknown = JSON.parse(await readFile(join(folder, "package.json"), "utf8"));
    if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) {
      return AS_BEFORE;
    }
    return (
      detectKind("package.json", dependenciesOf(manifest as Record<string, unknown>))?.run ??
      AS_BEFORE
    );
  } catch {
    return AS_BEFORE;
  }
}

/**
 * A command of a kind as the executor starts it: `node` is its own Node, the version of the tool,
 * which the projects ask for too; on Linux under `nice`, below the tool's own processes.
 */
export function spawnOf(command: readonly string[], linux: boolean) {
  const [program, ...args] = command;
  if (program === undefined) throw new Error("A command of a kind names its program");
  const bin = program === "node" ? process.execPath : program;
  return linux ? { command: "nice", args: ["-n", "10", bin, ...args] } : { command: bin, args };
}
