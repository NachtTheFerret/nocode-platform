import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

import { hasConsole } from "#src/windows-console";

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
  /** Stops the command, and what it started, when it aborts: a project being deleted. */
  signal?: AbortSignal;
  /**
   * Talks with the command instead of giving it `input`: asks, reads the answer, asks again.
   * Its input closes once the conversation ends. The command fails with the conversation's
   * error, unless it failed or was stopped itself; its `stdout` is what was left unread.
   */
  converse?: (command: Conversation) => Promise<void>;
  /**
   * Hears what the command writes on either output as it comes, decoded: a job shows the end of
   * it while its step runs. What the command resolves with is the same with it or without.
   */
  onOutput?: (text: string) => void;
};

/** What a conversation tells a command, and reads of its answers as they come. */
export type Conversation = {
  /** Writes to the command's standard input. */
  write(text: string): void;
  /** The next line the command writes, without its line feed. */
  line(): Promise<string>;
  /** The next `size` bytes the command writes. */
  bytes(size: number): Promise<Buffer>;
};

/** The standard output of a command: kept whole, or read by a conversation as it comes. */
class Output {
  private readonly chunks: Buffer[] = [];
  private size = 0;
  private ended = false;
  private waiting: (() => void)[] = [];

  push(chunk: Buffer) {
    this.chunks.push(chunk);
    this.size += chunk.length;
    this.wake();
  }

  /** The command is gone: a read waiting for more fails. */
  end() {
    this.ended = true;
    this.wake();
  }

  /** What was not read. */
  rest() {
    return Buffer.concat(this.chunks);
  }

  async line() {
    for (;;) {
      let offset = 0;
      for (const chunk of this.chunks) {
        const at = chunk.indexOf(10);
        if (at !== -1) return this.take(offset + at + 1).toString("utf8", 0, offset + at);
        offset += chunk.length;
      }
      await this.more();
    }
  }

  async bytes(size: number) {
    while (this.size < size) await this.more();
    return this.take(size);
  }

  private take(size: number) {
    const all = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks);
    this.chunks.length = 0;
    this.size = all.length - size;
    if (this.size > 0) this.chunks.push(all.subarray(size));
    return all.subarray(0, size);
  }

  private async more() {
    if (this.ended) throw new Error("The command ended before answering");
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  private wake() {
    for (const resolve of this.waiting.splice(0)) resolve();
  }
}

export type CommandResult = { stdout: Buffer; stderr: string; exitCode: number };

/** Why a command was stopped before its end: too long, too much output, or asked to. */
type StopReason = "timeout" | "output" | "aborted";

/**
 * Why a command failed: its exit code, a timeout, an output larger than allowed, or a stop it
 * was asked for. It keeps what the command wrote, to show where it was.
 */
export class CommandError extends Error {
  /** The standard output it wrote until then. */
  readonly stdout: string;
  /** The longest it could run, in milliseconds. */
  readonly limitMs: number | undefined;

  constructor(
    readonly reason: "exit" | StopReason,
    readonly exitCode: number | null,
    readonly stderr: string,
    details: { stdout?: string; limitMs?: number } = {},
  ) {
    super(
      reason === "timeout"
        ? details.limitMs === undefined
          ? "The command took too long"
          : `The command took longer than ${details.limitMs} ms`
        : reason === "output"
          ? "The command wrote too much"
          : reason === "aborted"
            ? "The command was asked to stop"
            : `The command failed (${exitCode}): ${stderr.trim().split("\n").at(-1) ?? ""}`,
    );
    this.stdout = details.stdout ?? "";
    this.limitMs = details.limitMs;
  }
}

/** How long the output of a command that exited may stay open: what it started holds it. */
const EXIT_GRACE_MS = 2_000;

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
    // The extensions Windows finds a program by: without them, `pnpm turbo` finds no turbo.cmd.
    ...(process.platform === "win32" && process.env.PATHEXT
      ? { PATHEXT: process.env.PATHEXT }
      : {}),
  };
}

/**
 * Runs a program without a shell, and resolves with its output once it exits with 0. On POSIX
 * it leads a process group of its own: a stop kills what it started too, and a process it left
 * behind holding its output never keeps it, or the job and the lock waiting for it, from ending.
 */
export function runCommand(bin: string, args: string[], options: CommandOptions) {
  const maxOutput = options.maxOutput ?? 64 * 1024 * 1024;
  const group = process.platform !== "win32";
  return new Promise<CommandResult>((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd: options.cwd,
      env: { ...baseEnv(options.cwd), ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
      // On Windows, a command shares the executor's console when it has one: a hidden console
      // made for each command costs ~10 ms a process. Without one (started detached, as a
      // service), Windows would open a window for each command: it gets a hidden console of its
      // own instead, which what it starts inherits. `detached` is no way out: a command without
      // any console opens a window for each program it starts as is (cmd, pnpm).
      windowsHide: !hasConsole(),
      detached: group,
      ...(options.account ? { uid: options.account.uid, gid: options.account.gid } : {}),
    });
    const out = new Output();
    let outSize = 0;
    /** How the conversation ended: its error if it failed. It never rejects. */
    let conversation: Promise<{ error: unknown } | undefined> | undefined;
    let err = "";
    let stopped: StopReason | undefined;
    let settled = false;
    let grace: NodeJS.Timeout | undefined;
    // One decoder per output: a character split between two chunks comes whole.
    const heard = options.onOutput && {
      tell: options.onOutput,
      out: new StringDecoder("utf8"),
      err: new StringDecoder("utf8"),
    };

    /** Kills the command and every process of its group; only itself where there is none. */
    const killAll = () => {
      if (group && child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGKILL");
          return;
        } catch {
          // The group is gone: the command itself may still be there.
        }
      } else if (
        process.platform === "win32" &&
        child.pid !== undefined &&
        child.exitCode === null &&
        child.signalCode === null
      ) {
        // While the command runs, its id names it alone: taskkill ends it and what it started,
        // which it finds through it, so the command must still be there when it looks.
        const killer = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
          stdio: "ignore",
          windowsHide: true,
        });
        killer.on("error", () => child.kill("SIGKILL"));
        killer.on("exit", (code) => {
          if (code !== 0) child.kill("SIGKILL");
        });
        return;
      }
      child.kill("SIGKILL");
    };
    // Once: each chunk written past the limit stops it again, and on Windows each stop would
    // start another taskkill.
    const stop = (reason: StopReason) => {
      if (stopped) return;
      stopped = reason;
      killAll();
    };
    const onAbort = () => stop("aborted");
    const timer = setTimeout(() => stop("timeout"), options.timeoutMs);

    /** Ends the promise once, whichever of its ends comes first. */
    const settle = (end: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      options.signal?.removeEventListener("abort", onAbort);
      // Nothing more will come: a conversation waiting for an answer ends.
      out.end();
      end();
    };
    const finish = (code: number | null) =>
      settle(() => {
        const stdout = out.rest();
        if (stopped) {
          reject(
            new CommandError(stopped, null, err, {
              stdout: stdout.toString("utf8"),
              limitMs: options.timeoutMs,
            }),
          );
        } else if (code !== 0 && !(code !== null && options.accept?.(code))) {
          reject(new CommandError("exit", code, err, { stdout: stdout.toString("utf8") }));
        } else if (conversation) {
          void conversation.then((failed) => {
            if (failed) reject(failed.error);
            else resolve({ stdout: out.rest(), stderr: err, exitCode: code ?? 0 });
          });
        } else resolve({ stdout, stderr: err, exitCode: code ?? 0 });
      });

    child.stdout.on("data", (chunk: Buffer) => {
      outSize += chunk.length;
      if (outSize > maxOutput) {
        stop("output");
        return;
      }
      out.push(chunk);
      if (heard) heard.tell(heard.out.write(chunk));
    });
    child.stderr.on("data", (chunk: Buffer) => {
      // Enough to explain a failure, never the whole of a long log.
      if (err.length < 16_384) err += chunk.toString("utf8");
      if (heard) heard.tell(heard.err.write(chunk));
    });
    child.on("error", (error) => settle(() => reject(error)));
    child.on("exit", (code) => {
      // It ended in time: its limit passing now would make its end a timeout. Asked to stop
      // meanwhile (its project deleted), what it started is stopped still.
      clearTimeout(timer);
      // Its output closes with it, unless a process it started still holds it.
      grace = setTimeout(() => {
        killAll();
        child.stdout.destroy();
        child.stderr.destroy();
        finish(code);
      }, EXIT_GRACE_MS);
    });
    child.on("close", (code) => finish(code));
    child.stdin.on("error", () => {
      // A command that exits before reading its input: its exit code tells what happened.
    });
    if (options.signal?.aborted) stop("aborted");
    else options.signal?.addEventListener("abort", onAbort, { once: true });
    const { converse } = options;
    if (converse) {
      const command: Conversation = {
        write: (text) => void child.stdin.write(text),
        line: () => out.line(),
        bytes: (size) => out.bytes(size),
      };
      conversation = Promise.resolve()
        .then(() => converse(command))
        .then(
          () => undefined,
          (error: unknown) => ({ error }),
        )
        .finally(() => child.stdin.end());
    } else child.stdin.end(options.input ?? "");
  });
}
