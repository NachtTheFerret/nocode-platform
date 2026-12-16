import { type ChildProcess, spawn } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";

import type { Account } from "#src/command";

/**
 * Kills every process of a system user: what an executor stopped without warning (killed, out
 * of memory) left running of a project's Dev, which would hold its ports. Linux only, where
 * each project has its user; it reads /proc.
 */
export async function killProcessesOf(uid: number) {
  if (process.platform !== "linux" || uid === 0) return 0;
  let killed = 0;
  for (const entry of await readdir("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const status = await readFile(`/proc/${entry}/status`, "utf8");
      // Uid: real, effective, saved, filesystem.
      const real = /^Uid:\s+(\d+)/m.exec(status)?.[1];
      if (Number(real) !== uid) continue;
      process.kill(Number(entry), "SIGKILL");
      killed += 1;
    } catch {
      // Gone in between.
    }
  }
  return killed;
}

/**
 * The memory a process takes, in bytes, what was moved to the swap included: as much is taken from
 * the server. Nothing once it is gone, nor elsewhere than on Linux, where /proc says it.
 */
export async function memoryOf(pid: number) {
  if (process.platform !== "linux") return undefined;
  try {
    const status = await readFile(`/proc/${pid}/status`, "utf8");
    const kilobytes = ["VmRSS", "VmSwap"].map((name) =>
      Number(new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(status)?.[1] ?? 0),
    );
    return (kilobytes[0]! + kilobytes[1]!) * 1024;
  } catch {
    return undefined;
  }
}

/**
 * The most memory an application of Dev may take, all of it: its JavaScript objects stop at half
 * of that, but not its buffers (test of 2026-12-15, L9; the figure is the owner's, 2026-12-16).
 */
export const DEV_MEMORY = 1024 ** 3;

/** The end of what an application of Dev wrote: enough to see why it stopped. */
export const DEV_OUTPUT = 32 * 1024;

export type DevProcessSpec = {
  command: string;
  args: string[];
  cwd: string;
  /** All of its environment: nothing of the executor's. */
  env: Record<string, string>;
  account?: Account;
  /** The most memory it may take, in bytes: over it, it is stopped and starts again. */
  maxMemory?: number;
  /**
   * Told of each stop it did not ask for: how it stopped, and how long it waits, in milliseconds,
   * before it starts again. Not of what it wrote, which is the project's.
   */
  onStop?: (how: string, delay: number) => void;
};

/** How long an application that stopped waits before it starts again, in milliseconds. */
export type RestartTiming = {
  first: number;
  max: number;
  stable: number;
  /** How often its memory is read. */
  watch: number;
};

export const RESTART: RestartTiming = {
  first: 1_000,
  max: 30_000,
  stable: 60_000,
  watch: 1_000,
};

export type DevProcessState = {
  status: "running" | "restarting" | "stopped";
  /** How many times it started again after a stop it did not ask for. */
  restarts: number;
  startedAt: string | null;
  /** Its last stop was for the memory it took, over the most it may. */
  stoppedFor?: "memory";
  /** The end of what it wrote, its last start included. */
  output: string;
};

/**
 * An application of Dev: started as the project's user, started again when it stops, with a
 * longer wait each time it stops in a row, until `stop`.
 */
export class DevProcess {
  private readonly spec: DevProcessSpec;
  private readonly timing: RestartTiming;
  private readonly memory: typeof memoryOf;
  private child: ChildProcess | undefined;
  private exited: Promise<void> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;
  private delay = 0;
  private stopping = false;
  private state: DevProcessState = {
    status: "stopped",
    restarts: 0,
    startedAt: null,
    output: "",
  };

  constructor(spec: DevProcessSpec, timing: RestartTiming = RESTART, memory = memoryOf) {
    this.spec = spec;
    this.timing = timing;
    this.memory = memory;
  }

  get current(): DevProcessState {
    return { ...this.state };
  }

  private write(text: string) {
    const output = this.state.output + text;
    this.state.output = output.length <= DEV_OUTPUT ? output : output.slice(-DEV_OUTPUT);
  }

  /**
   * Kills a process that takes more memory than it may; `over` is told first. Killed at once: one
   * that fills the memory has no time to stop in good order, and a step that does it counts as cut,
   * so that the engine fails it rather than start it again for ever (L8).
   */
  private watch(child: ChildProcess, max: number, over: () => void) {
    let reading = false;
    const timer = setInterval(() => {
      if (reading || child.pid === undefined) return;
      reading = true;
      void this.memory(child.pid).then((taken) => {
        reading = false;
        if (taken === undefined || taken <= max || this.child !== child || this.stopping) return;
        clearInterval(timer);
        over();
        child.kill("SIGKILL");
      });
    }, this.timing.watch);
    timer.unref();
    return timer;
  }

  start() {
    if (this.stopping || this.child) return;
    const { command, args, cwd, env, account, maxMemory } = this.spec;
    const startedAt = Date.now();
    this.state.startedAt = new Date(startedAt).toISOString();
    this.state.status = "running";
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      ...(account ? { uid: account.uid, gid: account.gid } : {}),
    });
    this.child = child;
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => this.write(chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => this.write(chunk));
    let filled = false;
    const watching =
      maxMemory === undefined
        ? undefined
        : this.watch(child, maxMemory, () => {
            filled = true;
          });
    this.exited = new Promise((resolve) => {
      let ended = false;
      const end = (how: string) => {
        if (ended) return;
        ended = true;
        clearInterval(watching);
        this.child = undefined;
        resolve();
        if (this.stopping) {
          this.state.status = "stopped";
          return;
        }
        const ran = Date.now() - startedAt;
        this.delay =
          ran >= this.timing.stable
            ? this.timing.first
            : Math.min(Math.max(this.delay * 2, this.timing.first), this.timing.max);
        this.state.status = "restarting";
        this.state.restarts += 1;
        if (filled) this.state.stoppedFor = "memory";
        else delete this.state.stoppedFor;
        this.write(`\n[Stopped: ${how}. Starting again in ${this.delay / 1000} s]\n`);
        this.timer = setTimeout(() => this.start(), this.delay);
        this.spec.onStop?.(how, this.delay);
      };
      child.once("error", (error) => end(error.message));
      child.once("exit", (code, signal) => {
        if (filled) end(`it took more than ${Math.round(maxMemory! / 1024 ** 2)} MB of memory`);
        else end(signal ? `signal ${signal}` : `exit code ${code}`);
      });
    });
  }

  /** Stops it for good: SIGTERM, then SIGKILL after `timeoutMs`. */
  async stop(timeoutMs = 10_000) {
    this.stopping = true;
    clearTimeout(this.timer);
    const child = this.child;
    if (!child) {
      this.state.status = "stopped";
      return;
    }
    child.kill("SIGTERM");
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), timeoutMs);
    });
    if ((await Promise.race([this.exited, late])) === "late") {
      child.kill("SIGKILL");
      await this.exited;
    }
    clearTimeout(timer);
  }
}
