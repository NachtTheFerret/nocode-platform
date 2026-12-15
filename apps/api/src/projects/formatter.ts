import { type ChildProcess, fork } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { Inject, Injectable, Logger, type OnApplicationShutdown, Optional } from "@nestjs/common";
import type { FormatConfig } from "oxfmt";

import { ExecutorError } from "#src/projects/executor-client";
import type { FormatRequest, WorkerMessage } from "#src/projects/format-worker";

/**
 * Where the worker is. Bundled, the API is dist/main.js and the worker the entry next to it,
 * dist/format-worker.js (rspack.config.ts), which `import.meta.dirname` finds in production and in
 * dev, both of which run dist. From the sources, as in the tests, `import.meta.dirname` is this
 * folder and the worker its .ts file, which Node runs with its types stripped: by default from
 * Node 23.6, as in the images, behind a flag before (22.14 here). The same test as for the
 * generator's base in repository.service.ts.
 */
const BUNDLED_WORKER = join(import.meta.dirname, "format-worker.js");
const WORKER = existsSync(BUNDLED_WORKER)
  ? BUNDLED_WORKER
  : join(import.meta.dirname, "format-worker.ts");

/** How long the worker has to format one file, start included: a file of 2 MB takes about 1 s. */
const FORMAT_TIMEOUT_MS = 10_000;

export const FORMATTER_OPTIONS = Symbol("FORMATTER_OPTIONS");

export interface FormatterOptions {
  /** The script of the worker; the API's own by default. */
  worker?: string;
  timeout?: number;
}

/**
 * oxfmt in a process apart (`format-worker.ts`): on code nested deep enough it overflows its
 * native stack, which ends the process without throwing, and that must not be the API. One
 * worker, started at the first file and again after it stops; one file at a time, so that the
 * file it was formatting when it stopped is the one to blame.
 */
@Injectable()
export class Formatter implements OnApplicationShutdown {
  private readonly logger = new Logger(Formatter.name);
  private readonly worker: string;
  private readonly timeout: number;
  private child: ChildProcess | undefined;
  /** The last file asked, which the next one waits for. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(@Optional() @Inject(FORMATTER_OPTIONS) options: FormatterOptions = {}) {
    this.worker = options.worker ?? WORKER;
    this.timeout = options.timeout ?? FORMAT_TIMEOUT_MS;
  }

  /**
   * The file as oxfmt leaves it, with its errors. A 400 when the worker stops while formatting
   * it, a 503 when it does not start or does not answer in time.
   */
  format(path: string, content: string, options: FormatConfig) {
    const run = this.queue.then(() => this.send({ path, content, options }));
    this.queue = run.catch(() => undefined);
    return run;
  }

  onApplicationShutdown() {
    this.child?.kill();
    this.child = undefined;
  }

  private start() {
    const child = fork(this.worker, [], {
      // Never the API's own flags (--inspect would take its port), and only what Node needs to
      // run the .ts of the sources.
      execArgv: this.worker.endsWith(".ts")
        ? ["--experimental-strip-types", "--disable-warning=ExperimentalWarning"]
        : [],
      // Nothing of the API's environment, which holds its secrets: oxfmt needs none of it.
      env: {},
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    // It never keeps the API running: shutdown or the end of the API's own process ends it.
    child.unref();
    child.channel?.unref();
    child.on("exit", () => {
      if (this.child === child) this.child = undefined;
    });
    child.on("error", (error) => this.logger.error(`The formatter failed: ${error.message}`));
    this.child = child;
    return child;
  }

  private send(request: FormatRequest) {
    return new Promise<{ code: string; errors: string[] }>((resolve, reject) => {
      const fresh = !this.child;
      const child = this.child ?? this.start();
      let ready = !fresh;
      const done = () => {
        clearTimeout(timer);
        child.off("message", onMessage);
        child.off("exit", onExit);
        child.off("error", onError);
      };
      const unavailable = (reason: string) => {
        done();
        reject(new ExecutorError(503, "formatter_unavailable", `The formatter ${reason}`));
      };
      const ask = () => {
        try {
          child.send(request);
        } catch {
          // A worker that stopped since its last file, not yet known to: the next file starts
          // another.
          if (this.child === child) this.child = undefined;
          unavailable("does not answer");
        }
      };
      const onMessage = (message: WorkerMessage) => {
        if ("ready" in message) {
          ready = true;
          ask();
          return;
        }
        done();
        if ("failed" in message) reject(new Error(`The formatter failed: ${message.failed}`));
        else resolve(message);
      };
      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        if (!ready) return unavailable("does not start");
        done();
        this.logger.warn(`The formatter stopped (${signal ?? code}) on ${request.path}`);
        reject(new ExecutorError(400, "too_nested", "Code nested too deep to be formatted"));
      };
      const onError = () => {
        child.kill();
        unavailable("does not answer");
      };
      // A file it does not finish, or a worker that does not start: stopped, and the next file
      // starts another.
      const timer = setTimeout(() => {
        child.kill();
        if (this.child === child) this.child = undefined;
        unavailable("does not answer");
      }, this.timeout);
      child.on("message", onMessage);
      child.on("exit", onExit);
      child.on("error", onError);
      if (ready) ask();
    });
  }
}
