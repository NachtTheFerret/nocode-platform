import type { Account, CommandOptions, CommandResult } from "#src/command";

type Run = (bin: string, args: string[], options: CommandOptions) => Promise<CommandResult>;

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
 * scripts, its Dev) cannot read another project's files. Needs root, as in the executor's image.
 */
export class Isolation {
  private readonly accounts = new Map<string, Account>();

  constructor(
    readonly enabled: boolean,
    private readonly run: Run,
  ) {}

  /** The account of a project, created the first time; undefined when isolation is off. */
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
      await this.run(
        "useradd",
        [
          "--system",
          "--no-create-home",
          "--home-dir",
          home,
          "--shell",
          "/usr/sbin/nologin",
          "--user-group",
          user,
        ],
        options,
      );
    }
    const account = { uid: await id("-u"), gid: await id("-g") };
    this.accounts.set(projectId, account);
    return account;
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
