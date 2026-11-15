import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

import type { Account, CommandOptions, CommandResult } from "#src/command";
import { PROJECT_ID } from "#src/names";

type Run = (bin: string, args: string[], options: CommandOptions) => Promise<CommandResult>;

/** The owner of a folder; undefined when it does not exist. */
type Owner = (path: string) => Promise<{ uid: number; gid: number } | undefined>;

async function ownerOf(path: string) {
  try {
    const { uid, gid } = await stat(path);
    return { uid, gid };
  } catch {
    return undefined;
  }
}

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

  constructor(
    readonly enabled: boolean,
    private readonly run: Run,
    private readonly owner: Owner = ownerOf,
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
   * one, which would otherwise be the number of an old project, and open its files.
   */
  async restore(root: string, warn: (message: string) => void) {
    if (!this.enabled) return;
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !PROJECT_ID.test(entry.name)) continue;
      try {
        await this.account(entry.name, join(root, entry.name));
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

  /** Removes a project's user, when the project is deleted. */
  async forget(projectId: string) {
    if (!this.enabled) return;
    this.accounts.delete(projectId);
    try {
      await this.run("userdel", [projectUser(projectId)], { cwd: "/", timeoutMs: 30_000 });
    } catch {
      // Already gone.
    }
  }
}
