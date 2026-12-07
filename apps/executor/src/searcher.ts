import { fork } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import type { SearchInput, SearchOutput } from "#src/search";
import type { SearchAnswer } from "#src/search-worker";

/**
 * Where the process that matches is. Bundled, the executor is dist/main.js and the process the
 * entry next to it, dist/search-worker.js (rspack.config.ts). From the sources, as in the tests,
 * `import.meta.dirname` is this folder and the process its .ts file, which Node runs with its
 * types stripped: by default from Node 23.6, as in the image, behind a flag before. The same test
 * as for the formatter of the API.
 */
const BUNDLED_WORKER = join(import.meta.dirname, "search-worker.js");
const WORKER = existsSync(BUNDLED_WORKER)
  ? BUNDLED_WORKER
  : join(import.meta.dirname, "search-worker.ts");

/**
 * A search matched in a process apart (`search-worker.ts`), which has `timeoutMs` from its start
 * to answer: undefined when it did not, the process killed. A process per search: two projects
 * search at once, and one that runs out stops only its own.
 */
export function runSearch(input: SearchInput, timeoutMs: number, worker = WORKER) {
  return new Promise<SearchOutput | undefined>((resolve, reject) => {
    const child = fork(worker, [], {
      // Never the executor's own flags (--inspect would take its port), and only what Node needs
      // to run the .ts of the sources.
      execArgv: worker.endsWith(".ts")
        ? ["--experimental-strip-types", "--disable-warning=ExperimentalWarning"]
        : [],
      // Nothing of the executor's environment, which holds its secret: a search needs none of it.
      env: {},
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    let done = false;
    const finish = (then: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      then();
    };
    const timer = setTimeout(() => finish(() => resolve(undefined)), timeoutMs);
    child.once("message", (answer: SearchAnswer) =>
      finish(() => ("found" in answer ? resolve(answer.found) : reject(new Error(answer.failed)))),
    );
    child.once("error", (error) => finish(() => reject(error)));
    child.once("exit", (code, signal) =>
      finish(() => reject(new Error(`The search ended without an answer (${signal ?? code})`))),
    );
    child.send(input);
  });
}
