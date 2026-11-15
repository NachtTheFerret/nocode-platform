import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CommandError, type CommandOptions, runCommand } from "#src/command";
import { Isolation, isolationEnabled, projectUser } from "#src/isolation";
import { Locks } from "#src/locks";
import { branchName, InvalidRequest, objectId, projectId, repoPath } from "#src/names";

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

  it("fails with the exit code and the end of the error output", async () => {
    const error = await node("console.error('boom'); process.exit(3)").catch((caught) => caught);
    expect(error).toBeInstanceOf(CommandError);
    expect(error).toMatchObject({ reason: "exit", exitCode: 3 });
    expect(error.message).toContain("boom");
  });

  it("stops a command that runs too long", async () => {
    const error = await node("setTimeout(() => {}, 60_000)", { timeoutMs: 300 }).catch(
      (caught) => caught,
    );
    expect(error).toMatchObject({ reason: "timeout" });
  });

  it("stops a command that writes too much", async () => {
    const error = await node("process.stdout.write('x'.repeat(100_000))", {
      maxOutput: 1000,
    }).catch((caught) => caught);
    expect(error).toMatchObject({ reason: "output" });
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
});

describe("names", () => {
  it("accepts lowercase uuids as project ids", () => {
    expect(projectId("0f8b3c1e-2a4d-4b6f-8c9e-1a2b3c4d5e6f")).toBeTruthy();
    for (const id of ["0F8B3C1E-2A4D-4B6F-8C9E-1A2B3C4D5E6F", "../x", "", "a".repeat(36)]) {
      expect(() => projectId(id)).toThrow(InvalidRequest);
    }
  });

  it("accepts the branch names of a project", () => {
    for (const name of ["main", "dev", "feature/orders-v2", "release_1.2", "a/b/c"]) {
      expect(branchName(name)).toBe(name);
    }
    for (const name of [
      "",
      "-f",
      "a..b",
      "a.lock",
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

  it("does nothing when it is off", async () => {
    const isolation = new Isolation(false, async () => {
      throw new Error("no command expected");
    });
    expect(await isolation.account(id, "/x")).toBeUndefined();
    await isolation.own("/x", undefined);
    await isolation.forget(id);
  });

  it("removes the user of a deleted project, even when it is already gone", async () => {
    const isolation = new Isolation(true, async () => {
      throw new CommandError("exit", 6, "does not exist");
    });
    await expect(isolation.forget(id)).resolves.toBeUndefined();
  });
});
