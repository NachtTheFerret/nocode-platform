import { type ChildProcess, spawn } from "node:child_process";

import type { Service } from "#src/config";

export type Log = (message: string) => void;

/** How long a stopped service waits before it starts again, in milliseconds. */
export type Timing = {
  /** The first wait. */
  first: number;
  /** The longest: each stop in a row doubles the wait, up to it. */
  max: number;
  /** A service that ran that long had recovered: its next wait is the first again. */
  stable: number;
};

export const TIMING: Timing = { first: 1_000, max: 30_000, stable: 60_000 };

/** The wait before the next start of a service that ran `ranMs` and waited `previous` before. */
export function nextDelay(previous: number, ranMs: number, timing: Timing = TIMING) {
  if (ranMs >= timing.stable) return timing.first;
  return Math.min(Math.max(previous * 2, timing.first), timing.max);
}

/**
 * A service the supervisor keeps running: started again after it stops, with a longer wait each
 * time it stops in a row, until `stop`. It writes on the output of the container.
 */
export class Supervised {
  readonly service: Service;
  private readonly log: Log;
  private readonly timing: Timing;
  private child: ChildProcess | undefined;
  private exited: Promise<void> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;
  private delay = 0;
  private stopping = false;
  /** How many times it started: the first time, then each restart. */
  starts = 0;

  constructor(service: Service, log: Log, timing: Timing = TIMING) {
    this.service = service;
    this.log = log;
    this.timing = timing;
  }

  get running() {
    return this.child !== undefined;
  }

  start() {
    if (this.stopping || this.child) return;
    const { name, command, args, cwd, env, user } = this.service;
    const startedAt = Date.now();
    this.starts += 1;
    // A process group of its own: a signal for the container reaches the supervisor, which
    // stops the services in order.
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: "inherit",
      detached: true,
      ...(user ? { uid: user.uid, gid: user.gid } : {}),
    });
    this.child = child;
    this.exited = new Promise((resolve) => {
      let ended = false;
      const end = (how: string) => {
        if (ended) return;
        ended = true;
        this.child = undefined;
        resolve();
        if (this.stopping) {
          this.log(`${name} stopped`);
          return;
        }
        this.delay = nextDelay(this.delay, Date.now() - startedAt, this.timing);
        this.log(`${name} stopped (${how}): starting again in ${this.delay / 1000} s`);
        this.timer = setTimeout(() => this.start(), this.delay);
      };
      // A program that cannot start (missing, not executable) gives an error, and maybe no exit.
      child.once("error", (error) => end(error.message));
      child.once("exit", (code, signal) => end(signal ? `signal ${signal}` : `exit code ${code}`));
    });
  }

  /** Stops it and keeps it stopped: its stop signal, then SIGKILL after `timeoutMs`. */
  async stop(timeoutMs: number) {
    this.stopping = true;
    clearTimeout(this.timer);
    const child = this.child;
    if (!child) return;
    child.kill(this.service.stopSignal ?? "SIGTERM");
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), timeoutMs);
    });
    if ((await Promise.race([this.exited, late])) === "late") {
      this.log(`${this.service.name} did not stop within ${timeoutMs / 1000} s: killed`);
      child.kill("SIGKILL");
      await this.exited;
    }
    clearTimeout(timer);
  }
}

/**
 * Stops groups of services in order, the services of a group side by side: those that use the
 * others first.
 */
export async function stopInOrder(groups: Supervised[][], timeoutMs: number) {
  for (const group of groups) {
    await Promise.all(group.map((service) => service.stop(timeoutMs)));
  }
}
