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

/** The end of what an application of Dev wrote: enough to see why it stopped. */
export const DEV_OUTPUT = 32 * 1024;

export type DevProcessSpec = {
  command: string;
  args: string[];
  cwd: string;
  /** All of its environment: nothing of the executor's. */
  env: Record<string, string>;
  account?: Account;
  /**
   * Told of each stop it did not ask for: how it stopped, and how long it waits, in milliseconds,
   * before it starts again. Not of what it wrote, which is the project's.
   */
  onStop?: (how: string, delay: number) => void;
};

/** How long an application that stopped waits before it starts again, in milliseconds. */
export type RestartTiming = { first: number; max: number; stable: number };

export const RESTART: RestartTiming = { first: 1_000, max: 30_000, stable: 60_000 };

export type DevProcessState = {
  status: "running" | "restarting" | "stopped";
  /** How many times it started again after a stop it did not ask for. */
  restarts: number;
  startedAt: string | null;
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

  constructor(spec: DevProcessSpec, timing: RestartTiming = RESTART) {
    this.spec = spec;
    this.timing = timing;
  }

  get current(): DevProcessState {
    return { ...this.state };
  }

  private write(text: string) {
    const output = this.state.output + text;
    this.state.output = output.length <= DEV_OUTPUT ? output : output.slice(-DEV_OUTPUT);
  }

  start() {
    if (this.stopping || this.child) return;
    const { command, args, cwd, env, account } = this.spec;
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
    this.exited = new Promise((resolve) => {
      let ended = false;
      const end = (how: string) => {
        if (ended) return;
        ended = true;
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
        this.write(`\n[Stopped: ${how}. Starting again in ${this.delay / 1000} s]\n`);
        this.timer = setTimeout(() => this.start(), this.delay);
        this.spec.onStop?.(how, this.delay);
      };
      child.once("error", (error) => end(error.message));
      child.once("exit", (code, signal) => end(signal ? `signal ${signal}` : `exit code ${code}`));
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
