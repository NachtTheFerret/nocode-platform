import { type SpawnOptions, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { CommandError, type CommandOptions, runCommand } from "#src/command";
import { Isolation, isolationEnabled, projectUser } from "#src/isolation";
import { Locks } from "#src/locks";
import { branchName, InvalidRequest, objectId, projectId, repoPath } from "#src/names";
import { alive } from "#src/test-processes";
import { hasConsole } from "#src/windows-console";

// The processes the code starts, counted: on Windows, a stop starts taskkill.
vi.mock(import("node:child_process"), async (importOriginal) => {
  const actual = await importOriginal();
  // A mock of spawn's overloads is not one of them: typed as spawn, read back with vi.mocked.
  return { ...actual, spawn: vi.fn(actual.spawn) as unknown as typeof actual.spawn };
});

// The console of the executor, which a test cannot take away from its own process: given instead.
vi.mock(import("#src/windows-console"), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, hasConsole: vi.fn(actual.hasConsole) };
});

let cwd: string;

beforeAll(async () => {
  cwd = await mkdtemp(join(tmpdir(), "executor-command-"));
});

afterAll(async () => {
  await rm(cwd, { recursive: true, force: true });
});

function node(script: string, options: Partial<CommandOptions> = {}) {
  return runCommand(process.execPath, ["-e", script], { cwd, timeoutMs: 10_000, ...options });
}

describe("runCommand", () => {
  it("gives the output, and passes the input", async () => {
    const { stdout } = await node("process.stdin.pipe(process.stdout)", { input: "bonjour" });
    expect(stdout.toString()).toBe("bonjour");
  });

  describe("a conversation", () => {
    /** Answers each line it reads with the line in capitals, then the line's bytes. */
    const echo =
      'require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => process.stdout.write(`${line.toUpperCase()}\\n${line}\\n`));';

    it("reads what the command answers as it answers, then closes its input", async () => {
      const heard: string[] = [];
      const { stdout, exitCode } = await node(echo, {
        converse: async (command) => {
          command.write("abc\n");
          heard.push(await command.line());
          heard.push((await command.bytes(4)).toString());
          // Asked after the answer before: it writes nothing unasked.
          command.write("é\n");
          heard.push(await command.line());
          heard.push((await command.bytes(0)).toString());
        },
      });
      expect(heard).toEqual(["ABC", "abc\n", "É", ""]);
      // What the conversation left unread.
      expect(stdout.toString()).toBe("é\n");
      expect(exitCode).toBe(0);
    });

    it("fails with its own error, once the command has ended", async () => {
      const refusal = new Error("refused");
      const error = await node(echo, {
        converse: async (command) => {
          command.write("abc\n");
          await command.line();
          throw refusal;
        },
      }).catch((caught) => caught);
      expect(error).toBe(refusal);
    });

    it("fails when the command ends before answering, with its exit code if it failed", async () => {
      const ended = await node("process.stdout.write('abc')", {
        converse: async (command) => void (await command.line()),
      }).catch((caught) => caught);
      expect(ended.message).toBe("The command ended before answering");
      await expect(
        node("process.exit(3)", { converse: async (command) => void (await command.bytes(1)) }),
      ).rejects.toMatchObject({ reason: "exit", exitCode: 3 });
    });

    it("is stopped by the command's limit, waiting for an answer that never comes", async () => {
      const error = await node("setTimeout(() => {}, 60_000)", {
        timeoutMs: 1_000,
        converse: async (command) => void (await command.line()),
      }).catch((caught) => caught);
      expect(error).toMatchObject({ reason: "timeout", limitMs: 1_000 });
    });

    it("counts what the command answers against its output's limit", async () => {
      const error = await node("process.stdout.write('x'.repeat(100_000))", {
        maxOutput: 1000,
        converse: async (command) => void (await command.bytes(100_000)),
      }).catch((caught) => caught);
      expect(error).toMatchObject({ reason: "output" });
    });
  });

  it("tells what the command writes as it comes, both outputs, a character split in two whole", async () => {
    const heard: string[] = [];
    const before = Promise.withResolvers<void>();
    // It writes, the first byte of « é » apart from the second, then waits for a line before its
    // end: what was heard by then came while it ran.
    const script =
      'process.stdout.write("un\\n"); process.stderr.write("deux\\n");\n' +
      "process.stdout.write(Buffer.from([0xc3]));\n" +
      "setTimeout(() => process.stdout.write(Buffer.from([0xa9, 10])), 50);\n" +
      'require("node:readline").createInterface({ input: process.stdin }).once("line", () => { console.log("trois"); process.exit(0); });\n';
    const { stdout, stderr } = await node(script, {
      onOutput: (text) => {
        heard.push(text);
        const all = heard.join("");
        if (["un\n", "deux\n", "é\n"].every((part) => all.includes(part))) before.resolve();
      },
      converse: async (command) => {
        await before.promise;
        command.write("go\n");
      },
    });
    expect(heard.join("")).toContain("trois\n");
    expect(heard.join("")).not.toContain("�");
    // What it resolves with is as without a listener.
    expect(stdout.toString()).toBe("un\né\ntrois\n");
    expect(stderr).toBe("deux\n");
  });

  it("fails with the exit code and the end of the error output", async () => {
    const error = await node("console.error('boom'); process.exit(3)").catch((caught) => caught);
    expect(error).toBeInstanceOf(CommandError);
    expect(error).toMatchObject({ reason: "exit", exitCode: 3 });
    expect(error.message).toContain("boom");
  });

  it("stops a command that runs too long, names its limit, and keeps what it wrote", async () => {
    const error = await node("console.log('début'); setTimeout(() => {}, 60_000)", {
      timeoutMs: 1_000,
    }).catch((caught) => caught);
    expect(error).toMatchObject({ reason: "timeout", limitMs: 1_000 });
    expect(error.message).toBe("The command took longer than 1000 ms");
    expect(error.stdout).toContain("début");
  });

  it.skipIf(process.platform === "win32")(
    "stops what the command started along with it",
    async () => {
      const pidFile = join(cwd, "grandchild.pid");
      // A process the command starts, which holds its output: it would keep it from ending.
      const script =
        'const { spawn } = require("node:child_process");\n' +
        'const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: ["ignore", "inherit", "inherit"] });\n' +
        `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));\n` +
        "setTimeout(() => {}, 60_000);\n";
      const started = Date.now();
      const error = await node(script, { timeoutMs: 1_000 }).catch((caught) => caught);
      expect(error).toMatchObject({ reason: "timeout" });
      expect(Date.now() - started).toBeLessThan(4_000);
      const pid = Number(await readFile(pidFile, "utf8"));
      await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 2_000 });
    },
  );

  it("ends once the command exits, though a process it started holds its output", async () => {
    // Detached on Windows, so that it outlives the command there too; out of the folder of the
    // tests, which Windows would not remove while it runs there.
    const script =
      'const { spawn } = require("node:child_process");\n' +
      'spawn(process.execPath, ["-e", "setTimeout(() => {}, 8_000)"], { cwd: require("node:os").tmpdir(), stdio: ["ignore", "inherit", "inherit"], detached: process.platform === "win32" }).unref();\n' +
      'console.log("fini");\n';
    const started = Date.now();
    const { stdout } = await node(script, { timeoutMs: 6_000 });
    expect(stdout.toString()).toContain("fini");
    expect(Date.now() - started).toBeLessThan(6_000);
  }, 10_000);

  it("ends with its exit code a command that exited in time, though its limit passes after", async () => {
    // It exits at once; what it started holds its output past the limit, which comes before
    // the grace given to that output ends.
    const script =
      'const { spawn } = require("node:child_process");\n' +
      'spawn(process.execPath, ["-e", "setTimeout(() => {}, 8_000)"], { cwd: require("node:os").tmpdir(), stdio: ["ignore", "inherit", "inherit"], detached: process.platform === "win32" }).unref();\n' +
      'console.log("fini");\n';
    const { stdout, exitCode } = await node(script, { timeoutMs: 1_500 });
    expect(exitCode).toBe(0);
    expect(stdout.toString()).toContain("fini");
  }, 10_000);

  it("stops a command when asked to", async () => {
    const controller = new AbortController();
    const running = node("console.log('en cours'); setTimeout(() => {}, 60_000)", {
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 500);
    const error = await running.catch((caught) => caught);
    expect(error).toMatchObject({ reason: "aborted" });
    expect(error.stdout).toContain("en cours");
    // Asked before it starts: it stops at once.
    const before = new AbortController();
    before.abort();
    await expect(
      node("setTimeout(() => {}, 60_000)", { signal: before.signal }),
    ).rejects.toMatchObject({ reason: "aborted" });
  });

  it("stops a command that writes too much", async () => {
    const error = await node("process.stdout.write('x'.repeat(100_000))", {
      maxOutput: 1000,
    }).catch((caught) => caught);
    expect(error).toMatchObject({ reason: "output" });
  });

  it("stops a command that writes too much once, however much it writes after", async () => {
    vi.mocked(spawn).mockClear();
    const kill = vi.spyOn(process, "kill");
    try {
      const error = await node(
        "const chunk = 'x'.repeat(65_536); (function write() { process.stdout.write(chunk, write); })();",
        { maxOutput: 1000 },
      ).catch((caught) => caught);
      expect(error).toMatchObject({ reason: "output" });
      // On Windows, taskkill ends it and what it started; elsewhere, a signal to its group.
      const stops =
        process.platform === "win32"
          ? vi.mocked(spawn).mock.calls.filter(([bin]) => bin === "taskkill")
          : kill.mock.calls.filter(([pid]) => pid < 0);
      expect(stops).toHaveLength(1);
    } finally {
      kill.mockRestore();
    }
  });

  it("hands the command none of the executor's variables", async () => {
    process.env.EXECUTOR_SECRET_OF_TEST = "secret";
    try {
      const { stdout } = await node(
        "console.log(JSON.stringify([process.env.EXECUTOR_SECRET_OF_TEST ?? null, process.env.HOME, process.env.GIT_TERMINAL_PROMPT, process.env.EXTRA]))",
        { env: { EXTRA: "given" } },
      );
      expect(JSON.parse(stdout.toString())).toEqual([null, cwd, "0", "given"]);
    } finally {
      delete process.env.EXECUTOR_SECRET_OF_TEST;
    }
  });

  it("gives a command the extensions Windows finds a program by: pnpm finds turbo.cmd", async () => {
    const { stdout } = await node("console.log(JSON.stringify(process.env.PATHEXT ?? null))");

    expect(JSON.parse(stdout.toString())).toBe(
      process.platform === "win32" ? (process.env.PATHEXT ?? null) : null,
    );
  });
});

/** Whether a Node process started with these options has a console, as the executor asks. */
function consoleOf(options: SpawnOptions) {
  const source = pathToFileURL(join(import.meta.dirname, "windows-console.ts")).href;
  return new Promise<boolean>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { hasConsole } = await import(${JSON.stringify(source)}); console.log(hasConsole());`,
      ],
      { ...options, cwd, stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    child.stdout?.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (err += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve(JSON.parse(out) as boolean) : reject(new Error(`${code}: ${err}`)),
    );
  });
}

/**
 * The console a command gets, seen from inside: how many processes share it, and whether a window
 * of it shows. PowerShell asks the console API, which Node does not reach.
 */
async function consoleOfCommand() {
  const api =
    '[DllImport("kernel32.dll")] public static extern uint GetConsoleProcessList(uint[] list, uint count); ' +
    '[DllImport("kernel32.dll")] public static extern System.IntPtr GetConsoleWindow(); ' +
    '[DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr window);';
  const script = [
    `$api = Add-Type -Namespace ExecutorTest -Name Console -PassThru -MemberDefinition '${api}'`,
    "$processes = $api::GetConsoleProcessList((New-Object 'uint32[]' 64), 64)",
    "ConvertTo-Json -Compress @{ processes = $processes; shown = $api::IsWindowVisible($api::GetConsoleWindow()) }",
  ].join("; ");
  const { stdout } = await runCommand(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    // Add-Type compiles in the temporary folder, which the base environment does not name.
    { cwd, env: { TEMP: tmpdir(), TMP: tmpdir() }, timeoutMs: 30_000 },
  );
  return JSON.parse(stdout.toString()) as { processes: number; shown: boolean };
}

describe.runIf(process.platform === "win32")("the console of the executor, on Windows", () => {
  it("is none when the executor was started without one: detached, as a service", async () => {
    expect(await consoleOf({ detached: true, windowsHide: true })).toBe(false);
  });

  it("is one when it has a console, a hidden one too", async () => {
    expect(await consoleOf({ windowsHide: true })).toBe(true);
  });

  // Tests started from a terminal, or by turbo, have one; started detached, nothing is shared.
  it.runIf(hasConsole())(
    "is shared with a command, which then costs no console of its own",
    async () => {
      expect((await consoleOfCommand()).processes).toBeGreaterThan(1);
    },
    30_000,
  );

  it("gives way to a hidden console of the command's own when there is none: no window shows", async () => {
    // Without a console, a command started as is would get a new one, in a window of its own.
    vi.mocked(hasConsole).mockReturnValueOnce(false);
    expect(await consoleOfCommand()).toEqual({ processes: 1, shown: false });
  }, 30_000);
});

describe("names", () => {
  it("accepts lowercase uuids as project ids", () => {
    expect(projectId("0f8b3c1e-2a4d-4b6f-8c9e-1a2b3c4d5e6f")).toBeTruthy();
    for (const id of ["0F8B3C1E-2A4D-4B6F-8C9E-1A2B3C4D5E6F", "../x", "", "a".repeat(36)]) {
      expect(() => projectId(id)).toThrow(InvalidRequest);
    }
  });

  it("accepts the branch names of a project", () => {
    for (const name of ["main", "dev", "feature/orders-v2", "release_1.2", "a/b/c", "a./b"]) {
      expect(branchName(name)).toBe(name);
    }
    for (const name of [
      "",
      "-f",
      "a..b",
      "a.lock",
      // git refuses a part that ends with `.lock`, and a name that ends with `.`.
      "a.lock/b",
      "release.",
      ".a",
      "a/.b",
      "a/-b",
      "a//b",
      "a/",
      "a b",
      "a~1",
      "a^",
      "a:b",
      "@{1}",
      "x".repeat(201),
    ]) {
      expect(() => branchName(name), name).toThrow(InvalidRequest);
    }
  });

  it("accepts relative paths inside the repository", () => {
    expect(repoPath("apps/api/src/a.ts")).toBe("apps/api/src/a.ts");
    expect(repoPath(".github/workflows/ci.yml")).toBe(".github/workflows/ci.yml");
    expect(repoPath("", { allowRoot: true })).toBe("");
    for (const path of [
      "",
      "/a",
      "a/",
      "../a",
      "a/../b",
      "./a",
      "a//b",
      ".git",
      "a/.git/b",
      "a\\b",
      "-a",
      "a\tb",
      "a\u0000b",
      "x".repeat(1025),
    ]) {
      expect(() => repoPath(path), JSON.stringify(path)).toThrow(InvalidRequest);
    }
  });

  it("accepts full object ids only", () => {
    expect(objectId("a".repeat(40))).toBe("a".repeat(40));
    for (const id of ["a".repeat(39), "A".repeat(40), "HEAD", "-p"]) {
      expect(() => objectId(id)).toThrow(InvalidRequest);
    }
  });
});

describe("Locks", () => {
  it("runs the actions of a key one after the other, whatever their outcome", async () => {
    const locks = new Locks();
    const order: string[] = [];
    const step = (name: string, ms: number, fail = false) =>
      locks.run("p", async () => {
        order.push(`start ${name}`);
        await new Promise((resolve) => setTimeout(resolve, ms));
        order.push(`end ${name}`);
        if (fail) throw new Error(name);
        return name;
      });
    const results = await Promise.allSettled([step("a", 30, true), step("b", 1), step("c", 10)]);
    expect(results.map((result) => result.status)).toEqual(["rejected", "fulfilled", "fulfilled"]);
    expect(order).toEqual(["start a", "end a", "start b", "end b", "start c", "end c"]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(locks.busy).toBe(0);
  });

  it("never makes two keys wait for each other", async () => {
    const locks = new Locks();
    let release!: () => void;
    const slow = locks.run("p", () => new Promise<void>((resolve) => (release = resolve)));
    await expect(locks.run("q", async () => "q")).resolves.toBe("q");
    expect(locks.busy).toBe(1);
    release();
    await slow;
  });

  /** An action that starts and ends when told, and says both in `order`. */
  function held(order: string[], name: string) {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const action = async () => {
      order.push(`start ${name}`);
      await released;
      order.push(`end ${name}`);
      return name;
    };
    return { action, release };
  }
  const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("reads beside an action that runs, another that waits, and other reads", async () => {
    const locks = new Locks();
    const order: string[] = [];
    const [push, commit, first] = ["push", "commit", "first"].map((name) => held(order, name));
    const pushed = locks.run("p", push!.action);
    const committed = locks.run("p", commit!.action);
    const read = locks.read("p", first!.action);
    await expect(locks.read("p", async () => "second")).resolves.toBe("second");
    expect(order).toEqual(["start push", "start first"]);
    // An action does not wait for the reads either.
    push!.release();
    await pushed;
    await turn();
    expect(order).toEqual(["start push", "start first", "end push", "start commit"]);
    commit!.release();
    first!.release();
    await Promise.all([committed, read]);
    await turn();
    expect(locks.busy).toBe(0);
  });

  it("runs alone after all that was asked before, reads too, and before all that comes after", async () => {
    const locks = new Locks();
    const order: string[] = [];
    const [read, commit, deletion] = ["read", "commit", "deletion"].map((name) =>
      held(order, name),
    );
    const before = [locks.read("p", read!.action), locks.run("p", commit!.action)];
    const deleted = locks.alone("p", deletion!.action);
    const after = [
      locks.read("p", async () => order.push("late read")),
      locks.run("p", async () => order.push("late commit")),
    ];
    commit!.release();
    await turn();
    expect(order).toEqual(["start read", "start commit", "end commit"]);
    read!.release();
    await Promise.all(before);
    await turn();
    expect(order.slice(3)).toEqual(["end read", "start deletion"]);
    deletion!.release();
    await Promise.all([deleted, ...after]);
    expect(order.slice(5)).toEqual(["end deletion", "late read", "late commit"]);
    await turn();
    expect(locks.busy).toBe(0);
  });

  it("goes on after a read or a lone action that failed", async () => {
    const locks = new Locks();
    const fails = async () => {
      throw new Error("no");
    };
    const results = await Promise.allSettled([
      locks.read("p", fails),
      locks.alone("p", fails),
      locks.read("p", async () => "read"),
      locks.run("p", async () => "run"),
    ]);
    expect(results.map((result) => result.status)).toEqual([
      "rejected",
      "rejected",
      "fulfilled",
      "fulfilled",
    ]);
    await turn();
    expect(locks.busy).toBe(0);
  });
});

describe("Isolation", () => {
  const id = "0f8b3c1e-2a4d-4b6f-8c9e-1a2b3c4d5e6f";

  it("is on as root on Linux, or when asked", () => {
    expect(isolationEnabled("auto", "linux", 0)).toBe(true);
    expect(isolationEnabled("auto", "linux", 1000)).toBe(false);
    expect(isolationEnabled("auto", "win32", undefined)).toBe(false);
    expect(isolationEnabled("on", "darwin", 501)).toBe(true);
    expect(isolationEnabled("off", "linux", 0)).toBe(false);
  });

  it("names a project's user from its id", () => {
    expect(projectUser(id)).toBe("p_0f8b3c1e2a4d4b6f8c9e1a2b");
  });

  it("creates the user of a project once, then remembers it", async () => {
    const calls: string[] = [];
    let exists = false;
    const isolation = new Isolation(
      true,
      async (bin, args) => {
        calls.push([bin, ...args].join(" "));
        if (bin === "id" && args[0] === "-u" && !exists)
          throw new CommandError("exit", 1, "no such user");
        if (bin === "useradd") exists = true;
        return {
          stdout: Buffer.from(args[0] === "-u" ? "1001\n" : "1002\n"),
          stderr: "",
          exitCode: 0,
        };
      },
      async () => undefined,
    );
    expect(await isolation.account(id, "/workspaces/x")).toEqual({ uid: 1001, gid: 1002 });
    expect(await isolation.account(id, "/workspaces/x")).toEqual({ uid: 1001, gid: 1002 });
    expect(calls.filter((call) => call.startsWith("useradd"))).toHaveLength(1);
    expect(calls).toContain(
      "useradd --system --no-create-home --home-dir /workspaces/x --shell /usr/sbin/nologin --user-group p_0f8b3c1e2a4d4b6f8c9e1a2b",
    );

    calls.length = 0;
    await isolation.own("/workspaces/x", { uid: 1001, gid: 1002 });
    expect(calls).toEqual([
      "chown -R 1001:1002 /workspaces/x",
      "chmod -R u+rwX,go-rwx /workspaces/x",
    ]);
  });

  it("makes the user of a project once for the actions that come together", async () => {
    const made: string[] = [];
    const isolation = new Isolation(
      true,
      async (bin, args) => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        if (bin === "id" && made.length === 0) throw new CommandError("exit", 1, "no such user");
        if (bin === "useradd") {
          // As useradd does of a name that is there already.
          if (made.length > 0) throw new CommandError("exit", 9, "user already exists");
          made.push(args.at(-1)!);
        }
        return { stdout: Buffer.from("1001\n"), stderr: "", exitCode: 0 };
      },
      async () => undefined,
    );
    const account = { uid: 1001, gid: 1001 };
    expect(await Promise.all([1, 2, 3].map(() => isolation.account(id, "/workspaces/x")))).toEqual([
      account,
      account,
      account,
    ]);
    expect(made).toHaveLength(1);
  });

  it("makes the user of a project again with the numbers that own its folder", async () => {
    // A new container (an update): the folder is in the volume, its user is gone.
    const calls: string[] = [];
    const isolation = new Isolation(
      true,
      async (bin, args) => {
        calls.push([bin, ...args].join(" "));
        if (bin === "id" && calls.length === 1) throw new CommandError("exit", 1, "no such user");
        return {
          stdout: Buffer.from(args[0] === "-u" ? "998\n" : "997\n"),
          stderr: "",
          exitCode: 0,
        };
      },
      async () => ({ uid: 998, gid: 997 }),
    );
    expect(await isolation.account(id, "/workspaces/x")).toEqual({ uid: 998, gid: 997 });
    expect(calls).toContain("groupadd --system --gid 997 p_0f8b3c1e2a4d4b6f8c9e1a2b");
    expect(calls).toContain(
      "useradd --system --no-create-home --home-dir /workspaces/x --shell /usr/sbin/nologin --uid 998 --gid 997 p_0f8b3c1e2a4d4b6f8c9e1a2b",
    );
  });

  it("gives a new project a user of its own, its folder still root's", async () => {
    const calls: string[] = [];
    const isolation = new Isolation(
      true,
      async (bin, args) => {
        calls.push([bin, ...args].join(" "));
        if (bin === "id" && calls.length === 1) throw new CommandError("exit", 1, "no such user");
        return { stdout: Buffer.from("996\n"), stderr: "", exitCode: 0 };
      },
      async () => ({ uid: 0, gid: 0 }),
    );
    await isolation.account(id, "/workspaces/x");
    expect(calls.some((call) => call.startsWith("groupadd"))).toBe(false);
    expect(calls.some((call) => call.endsWith("--user-group p_0f8b3c1e2a4d4b6f8c9e1a2b"))).toBe(
      true,
    );
  });

  it("makes the users of every project folder again when the executor starts", async () => {
    const root = await mkdtemp(join(tmpdir(), "executor-restore-"));
    const broken = "1f8b3c1e-2a4d-4b6f-8c9e-1a2b3c4d5e6f";
    try {
      await mkdir(join(root, id));
      await mkdir(join(root, broken));
      // Not a project: another folder, a file.
      await mkdir(join(root, "lost+found"));
      await writeFile(join(root, `${id}.txt`), "");
      const made: string[] = [];
      const isolation = new Isolation(
        true,
        async (bin, args) => {
          if (bin === "id" && args[0] === "-u" && !made.includes(args[1] ?? "")) {
            throw new CommandError("exit", 1, "no such user");
          }
          if (bin === "groupadd" && args.at(-1) === projectUser(broken)) {
            throw new CommandError("exit", 4, "GID '996' already exists");
          }
          if (bin === "useradd") made.push(args.at(-1) ?? "");
          return { stdout: Buffer.from("998\n"), stderr: "", exitCode: 0 };
        },
        async (path) => (path.endsWith(broken) ? { uid: 996, gid: 996 } : { uid: 998, gid: 998 }),
      );
      const warnings: string[] = [];
      await isolation.restore(root, (message) => warnings.push(message));
      expect(made).toEqual([projectUser(id)]);
      // One that cannot be made is said, and stops nothing else.
      expect(warnings).toEqual([
        `The user of project ${broken} cannot be made: The command failed (4): GID '996' already exists`,
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("leaves a folder root still owns, a creation that never ended, without a user", async () => {
    const root = await mkdtemp(join(tmpdir(), "executor-restore-"));
    const unfinished = "2f8b3c1e-2a4d-4b6f-8c9e-1a2b3c4d5e6f";
    try {
      await mkdir(join(root, id));
      await mkdir(join(root, unfinished));
      const calls: string[] = [];
      const isolation = new Isolation(
        true,
        async (bin, args) => {
          calls.push([bin, ...args].join(" "));
          if (
            bin === "id" &&
            args[0] === "-u" &&
            !calls.some((call) => call.startsWith("useradd"))
          ) {
            throw new CommandError("exit", 1, "no such user");
          }
          return { stdout: Buffer.from("998\n"), stderr: "", exitCode: 0 };
        },
        async (path) => (path.endsWith(unfinished) ? { uid: 0, gid: 0 } : { uid: 998, gid: 998 }),
      );
      await isolation.restore(root, () => {});
      expect(calls.filter((call) => call.startsWith("useradd"))).toEqual([
        `useradd --system --no-create-home --home-dir ${join(root, id)} --shell /usr/sbin/nologin --uid 998 --gid 998 ${projectUser(id)}`,
      ]);
      expect(calls.some((call) => call.includes(projectUser(unfinished)))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("makes the folders of a checkout as the project's user, without chown or chmod", async () => {
    const calls: { line: string; options: CommandOptions }[] = [];
    const isolation = new Isolation(true, async (bin, args, options) => {
      calls.push({ line: [bin, ...args].join(" "), options });
      return { stdout: Buffer.from(""), stderr: "", exitCode: 0 };
    });
    const account = { uid: 1001, gid: 1002 };
    await isolation.folder("/workspaces/x/work/main", "/workspaces/x", account);
    expect(calls.map((call) => call.line)).toEqual(["mkdir -p /workspaces/x/work/main"]);
    expect(calls[0]?.options).toMatchObject({ cwd: "/workspaces/x", account });

    // Off: the executor makes them itself.
    const off = new Isolation(false, async () => {
      throw new Error("no command expected");
    });
    const folder = join(cwd, "folder", "work", "main");
    await off.folder(folder, cwd, undefined);
    expect(existsSync(folder)).toBe(true);
  });

  it("moves an old file as the project's user, never a folder or what a link leads to", async () => {
    const calls: { bin: string; args: string[]; options: CommandOptions }[] = [];
    // The command its user would run, run here by the user of the tests.
    const on = new Isolation(true, async (bin, args, options) => {
      calls.push({ bin, args, options });
      return runCommand(bin, args, { ...options, account: undefined });
    });
    const off = new Isolation(false, async () => {
      throw new Error("no command expected");
    });
    const account = { uid: 1001, gid: 1002 };
    for (const [isolation, user] of [
      [on, account],
      [off, undefined],
    ] as const) {
      const folder = await mkdtemp(join(cwd, "move-"));
      const at = (name: string) => join(folder, name);
      const move = (name: string) =>
        isolation.moveFile(at(`${name}.index`), at(`${name}~.index`), folder, user);
      // Moved to its new name.
      await writeFile(at("a.index"), "old");
      await move("a");
      expect(await readFile(at("a~.index"), "utf8")).toBe("old");
      expect(existsSync(at("a.index"))).toBe(false);
      // Removed when its new name is taken.
      await writeFile(at("b.index"), "old");
      await writeFile(at("b~.index"), "new");
      await move("b");
      expect(await readFile(at("b~.index"), "utf8")).toBe("new");
      expect(existsSync(at("b.index"))).toBe(false);
      // A folder of that name, a branch's, stays; nothing there is nothing to do.
      await mkdir(at("c.index"));
      await move("c");
      expect(existsSync(at("c.index"))).toBe(true);
      expect(existsSync(at("c~.index"))).toBe(false);
      await move("d");
      expect(existsSync(at("d~.index"))).toBe(false);
      if (process.platform !== "win32") {
        // A link stays, and so does what it leads to.
        await writeFile(at("elsewhere"), "kept");
        await symlink(at("elsewhere"), at("e.index"));
        await move("e");
        expect((await lstat(at("e.index"))).isSymbolicLink()).toBe(true);
        expect(existsSync(at("e~.index"))).toBe(false);
        expect(await readFile(at("elsewhere"), "utf8")).toBe("kept");
      }
    }
    expect(calls.length).toBeGreaterThan(0);
    for (const { bin, args, options } of calls) {
      expect([bin, args[0]]).toEqual([process.execPath, "-e"]);
      expect(options).toMatchObject({ account, cwd: expect.stringContaining("move-") });
    }
  });

  it("kills the processes of a project's user until none is left, and makes no user", async () => {
    const calls: string[] = [];
    const rounds = [3, 1, 0];
    const killed: number[] = [];
    const isolation = new Isolation(
      true,
      async (bin, args) => {
        calls.push([bin, ...args].join(" "));
        return { stdout: Buffer.from("1001\n"), stderr: "", exitCode: 0 };
      },
      async () => undefined,
      async (uid) => {
        killed.push(uid);
        return rounds.shift() ?? 0;
      },
      async () => {},
    );
    await isolation.kill(id);
    expect(killed).toEqual([1001, 1001, 1001]);
    expect(calls).toEqual([`id -u ${projectUser(id)}`]);

    // A project without a user: nothing to kill, and no user made for it.
    calls.length = 0;
    killed.length = 0;
    const none = new Isolation(
      true,
      async (bin, args) => {
        calls.push([bin, ...args].join(" "));
        throw new CommandError("exit", 1, "no such user");
      },
      async () => undefined,
      async (uid) => {
        killed.push(uid);
        return 0;
      },
    );
    await none.kill(id);
    expect(killed).toEqual([]);
    expect(calls.some((call) => call.startsWith("useradd"))).toBe(false);
  });

  it("does nothing when it is off", async () => {
    const isolation = new Isolation(false, async () => {
      throw new Error("no command expected");
    });
    expect(await isolation.account(id, "/x")).toBeUndefined();
    await isolation.own("/x", undefined);
    await isolation.kill(id);
    await isolation.forget(id);
  });

  it("removes the user of a deleted project, even when it is already gone", async () => {
    const isolation = new Isolation(true, async () => {
      throw new CommandError("exit", 6, "does not exist");
    });
    await expect(isolation.forget(id)).resolves.toBeUndefined();
  });

  it("kills what the user of a deleted project still runs, then removes it", async () => {
    const calls: string[] = [];
    let busy = true;
    const killed: number[] = [];
    const isolation = new Isolation(
      true,
      async (bin, args) => {
        calls.push([bin, ...args].join(" "));
        if (bin === "userdel" && busy) {
          busy = false;
          throw new CommandError("exit", 8, "user is currently used by process 1234");
        }
        return { stdout: Buffer.from("1001\n"), stderr: "", exitCode: 0 };
      },
      async () => undefined,
      async (uid) => {
        killed.push(uid);
        return 0;
      },
      async () => {},
    );
    await isolation.forget(id);
    expect(calls.filter((call) => call.startsWith("userdel"))).toHaveLength(2);
    expect(killed).toEqual([1001]);
  });

  it("says when the user of a deleted project cannot be removed", async () => {
    const isolation = new Isolation(true, async () => {
      throw new CommandError("exit", 10, "cannot lock /etc/group");
    });
    await expect(isolation.forget(id)).rejects.toThrow(/cannot lock/);
  });
});
