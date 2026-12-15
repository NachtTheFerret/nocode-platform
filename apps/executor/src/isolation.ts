import { lstat, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

import { type Account, CommandError, type CommandOptions, type CommandResult } from "#src/command";
import { killProcessesOf } from "#src/dev-process";
import { PROJECT_ID } from "#src/names";

type Run = (bin: string, args: string[], options: CommandOptions) => Promise<CommandResult>;

/** The owner of a folder; undefined when it does not exist. */
type Owner = (path: string) => Promise<{ uid: number; gid: number } | undefined>;

/** Kills every process of a system user, and says how many it killed. */
type Kill = (uid: number) => Promise<number>;

async function ownerOf(path: string) {
  try {
    const { uid, gid } = await stat(path);
    return { uid, gid };
  } catch {
    return undefined;
  }
}

/** What is at a path, a link itself and not what it leads to; undefined when nothing is. */
async function entryAt(path: string) {
  try {
    return await lstat(path);
  } catch {
    return undefined;
  }
}

/**
 * Moves a file to a new name, or removes it when that name is taken. Only a file: a link or a
 * folder at its path stays, and nothing that a link leads to is touched.
 */
async function moveFile(from: string, to: string) {
  if (!(await entryAt(from))?.isFile()) return;
  if (await entryAt(to)) await rm(from, { force: true });
  else await rename(from, to);
}

/** moveFile, as a script of its own for Node: the project's user runs it. */
const MOVE_FILE_SCRIPT = `
const fs = require("node:fs");
const [from, to] = process.argv.slice(1);
const entryAt = (path) => { try { return fs.lstatSync(path); } catch { return undefined; } };
if (entryAt(from)?.isFile()) {
  if (entryAt(to)) fs.rmSync(from, { force: true });
  else fs.renameSync(from, to);
}
`;

/** userdel's exit codes: the user does not exist, the user still runs a process. */
const NO_SUCH_USER = 6;
const USER_BUSY = 8;

/** Whether the commands of each project run as a system user of their own. */
export function isolationEnabled(
  mode: "auto" | "on" | "off",
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.(),
) {
  return mode === "on" || (mode === "auto" && platform === "linux" && uid === 0);
}

/** The system user of a project: `p_` and the first 24 hex digits of its id. */
export function projectUser(projectId: string) {
  return `p_${projectId.replaceAll("-", "").slice(0, 24)}`;
}

/**
 * Gives each project a system user of its own, so that the code of one project (its install
 * scripts, its Dev) cannot read another project's files. Needs root, as in the image of the tool.
 */
export class Isolation {
  private readonly accounts = new Map<string, Account>();
  private readonly making = new Map<string, Promise<Account>>();

  constructor(
    readonly enabled: boolean,
    private readonly run: Run,
    private readonly owner: Owner = ownerOf,
    private readonly killAll: Kill = killProcessesOf,
    private readonly pause: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  /**
   * The account of a project, created the first time; undefined when isolation is off. The users
   * live in the container and the folders in the volume: in a new container (an update), the
   * user of a project comes back with the numbers that own its folder, so that it reads its own
   * files, and never those of another project.
   */
  async account(projectId: string, home: string): Promise<Account> {
    if (!this.enabled) return undefined;
    const known = this.accounts.get(projectId);
    if (known) return known;
    // Shared by the actions that come together: each would make the user, and all but one fail.
    let making = this.making.get(projectId);
    if (!making) {
      making = this.make(projectId, home).finally(() => this.making.delete(projectId));
      this.making.set(projectId, making);
    }
    return making;
  }

  private async make(projectId: string, home: string): Promise<Account> {
    const user = projectUser(projectId);
    const options = { cwd: "/", timeoutMs: 30_000 };
    const id = async (flag: "-u" | "-g") =>
      Number((await this.run("id", [flag, user], options)).stdout.toString().trim());
    try {
      await this.run("id", ["-u", user], options);
    } catch {
      const common = ["--system", "--no-create-home", "--home-dir", home];
      const shell = ["--shell", "/usr/sbin/nologin"];
      const owner = await this.owner(home);
      // A folder that root owns is one the executor has just made: a new project.
      if (owner && owner.uid !== 0) {
        const [uid, gid] = [String(owner.uid), String(owner.gid)];
        await this.run("groupadd", ["--system", "--gid", gid, user], options);
        await this.run("useradd", [...common, ...shell, "--uid", uid, "--gid", gid, user], options);
      } else {
        await this.run("useradd", [...common, ...shell, "--user-group", user], options);
      }
    }
    const account = { uid: await id("-u"), gid: await id("-g") };
    this.accounts.set(projectId, account);
    return account;
  }

  /**
   * The users of every project that has a folder in `root`, made again at the start of the
   * executor: in a new container, they take back their numbers before a new project is given
   * one, which would otherwise be the number of an old project, and open its files. A folder
   * root still owns is a creation that never ended: it takes no number before the old ones.
   */
  async restore(root: string, warn: (message: string) => void) {
    if (!this.enabled) return;
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !PROJECT_ID.test(entry.name)) continue;
      const home = join(root, entry.name);
      try {
        const owner = await this.owner(home);
        if (!owner || owner.uid === 0) continue;
        await this.account(entry.name, home);
      } catch (error) {
        warn(`The user of project ${entry.name} cannot be made: ${(error as Error).message}`);
      }
    }
  }

  /** Makes a project's folder its user's, and closed to every other one. */
  async own(home: string, account: Account) {
    if (!account) return;
    const options = { cwd: "/", timeoutMs: 120_000 };
    await this.run("chown", ["-R", `${account.uid}:${account.gid}`, home], options);
    await this.run("chmod", ["-R", "u+rwX,go-rwx", home], options);
  }

  /**
   * Makes a folder and those above it that are missing, inside the folder of a project (`cwd`),
   * as the project's user: they are its own from the start, and a link its code put on the way
   * leads nowhere its user may not write.
   */
  async folder(path: string, cwd: string, account: Account) {
    if (!account) {
      await mkdir(path, { recursive: true });
      return;
    }
    await this.run("mkdir", ["-p", path], { cwd, timeoutMs: 30_000, account });
  }

  /**
   * Moves a file inside the folder of a project (`cwd`) to a new name, or removes it when that
   * name is taken; a link or a folder at its path stays. As the project's user: its code may
   * have put a link on the way, which then leads nowhere its user may not write.
   */
  async moveFile(from: string, to: string, cwd: string, account: Account) {
    if (!account) {
      await moveFile(from, to);
      return;
    }
    await this.run(process.execPath, ["-e", MOVE_FILE_SCRIPT, from, to], {
      cwd,
      timeoutMs: 30_000,
      account,
    });
  }

  /** The uid of a project's user, if it has one: never made here. */
  private async uidOf(projectId: string) {
    const known = this.accounts.get(projectId);
    if (known) return known.uid;
    try {
      const { stdout } = await this.run("id", ["-u", projectUser(projectId)], {
        cwd: "/",
        timeoutMs: 30_000,
      });
      return Number(stdout.toString().trim());
    } catch {
      return undefined;
    }
  }

  /**
   * Kills every process of a project's user, again until none is left: what a process starts
   * while the others die is killed in the next round. A project without a user has none.
   */
  async kill(projectId: string) {
    if (!this.enabled) return;
    const uid = await this.uidOf(projectId);
    if (uid === undefined || !Number.isInteger(uid) || uid === 0) return;
    for (let round = 0; round < 20; round += 1) {
      if ((await this.killAll(uid)) === 0) return;
      await this.pause(50);
    }
  }

  /**
   * Removes a project's user, when the project is deleted. A user gone already is no error; one
   * that still runs a process has it killed, then is removed again.
   */
  async forget(projectId: string) {
    if (!this.enabled) return;
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.run("userdel", [projectUser(projectId)], { cwd: "/", timeoutMs: 30_000 });
        break;
      } catch (error) {
        if (error instanceof CommandError && error.exitCode === NO_SUCH_USER) break;
        if (!(error instanceof CommandError && error.exitCode === USER_BUSY) || attempt >= 5) {
          throw error;
        }
        await this.kill(projectId);
        await this.pause(200);
      }
    }
    this.accounts.delete(projectId);
  }
}
