import { spawn } from "node:child_process";

/**
 * The null device as git names it, on Linux and in Git for Windows alike (which refuses `\.
ul`).
 */
export const GIT_DEV_NULL = "/dev/null";

/** The account a command runs as: the executor's own, or the system user of a project. */
export type Account = { uid: number; gid: number } | undefined;

export type CommandOptions = {
  cwd: string;
  /** Added to the minimal environment every command gets. */
  env?: Record<string, string>;
  input?: string | Buffer;
  timeoutMs: number;
  /** The most bytes of standard output kept; past it the command is stopped. */
  maxOutput?: number;
  account?: Account;
  /** Exit codes other than 0 that are an answer, not a failure: `git merge-file`'s conflicts. */
  accept?: (exitCode: number) => boolean;
};

export type CommandResult = { stdout: Buffer; stderr: string; exitCode: number };

/** Why a command failed: its exit code, a timeout, or an output larger than allowed. */
export class CommandError extends Error {
  constructor(
    readonly reason: "exit" | "timeout" | "output",
    readonly exitCode: number | null,
    readonly stderr: string,
  ) {
    super(
      reason === "timeout"
        ? "The command took too long"
        : reason === "output"
          ? "The command wrote too much"
          : `The command failed (${exitCode}): ${stderr.trim().split("\n").at(-1) ?? ""}`,
    );
  }
}

/**
 * The environment every command starts from: no inherited variable, so nothing of the
 * executor (its secret above all) reaches the commands of a project.
 */
export function baseEnv(home: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: home,
    LANG: "C.UTF-8",
    // Git asks nothing on a terminal, and reads no configuration of the machine or the user.
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: GIT_DEV_NULL,
    // A path is a path: `*` or `:(glob)` in a file name matches nothing else.
    GIT_LITERAL_PATHSPECS: "1",
    ...(process.platform === "win32" && process.env.SystemRoot
      ? { SystemRoot: process.env.SystemRoot }
      : {}),
  };
}

/** Runs a program without a shell, and resolves with its output once it exits with 0. */
export function runCommand(bin: string, args: string[], options: CommandOptions) {
  const maxOutput = options.maxOutput ?? 64 * 1024 * 1024;
  return new Promise<CommandResult>((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd: options.cwd,
      env: { ...baseEnv(options.cwd), ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      ...(options.account ? { uid: options.account.uid, gid: options.account.gid } : {}),
    });
    const out: Buffer[] = [];
    let outSize = 0;
    let err = "";
    let failed: CommandError | undefined;
    const stop = (error: CommandError) => {
      failed ??= error;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => stop(new CommandError("timeout", null, err)), options.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      outSize += chunk.length;
      if (outSize > maxOutput) {
        stop(new CommandError("output", null, err));
        return;
      }
      out.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      // Enough to explain a failure, never the whole of a long log.
      if (err.length < 16_384) err += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (failed) reject(failed);
      else if (code !== 0 && !(code !== null && options.accept?.(code))) {
        reject(new CommandError("exit", code, err));
      } else resolve({ stdout: Buffer.concat(out), stderr: err, exitCode: code ?? 0 });
    });
    child.stdin.on("error", () => {
      // A command that exits before reading its input: its exit code tells what happened.
    });
    child.stdin.end(options.input ?? "");
  });
}
