import { spawn } from "node:child_process";
import { connect } from "node:net";

import type { Account } from "#src/config";

export type RunOptions = {
  cwd: string;
  env: Record<string, string>;
  /** Root when undefined. */
  user?: Account | undefined;
  /** Written on its standard input, which is then closed. */
  input?: string;
};

/** The end of a command: its exit code (null after a signal) and what it wrote. */
export type RunResult = { code: number | null; output: string };

/** Runs a command to its end, its output kept: a step of the start, not a service. */
export function run(command: string, args: string[], options: RunOptions) {
  return new Promise<RunResult>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      ...(options.user ? { uid: options.user.uid, gid: options.user.gid } : {}),
    });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, output }));
    // A command that ends without reading all of it, or never starts, fails on its own.
    child.stdin.on("error", () => {});
    child.stdin.end(options.input ?? "");
  });
}

/** As `run`, failing when the command does not end with 0: with what it wrote. */
export async function runOrFail(command: string, args: string[], options: RunOptions) {
  const result = await run(command, args, options);
  if (result.code !== 0) {
    throw new Error(`${command} failed (${result.code}):\n${result.output.trim()}`);
  }
  return result.output;
}

/** Whether something listens on a TCP port. */
export function listening(port: number, host = "127.0.0.1", timeoutMs = 1_000) {
  return new Promise<boolean>((resolve) => {
    const socket = connect({ port, host, timeout: timeoutMs });
    const done = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

/** Waits until `ready` says yes, asking every `intervalMs`; fails after `timeoutMs`. */
export async function waitFor(
  what: string,
  ready: () => Promise<boolean>,
  { timeoutMs, intervalMs = 250 }: { timeoutMs: number; intervalMs?: number },
) {
  const until = Date.now() + timeoutMs;
  while (!(await ready())) {
    if (Date.now() >= until) throw new Error(`${what} is not ready after ${timeoutMs / 1000} s`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
