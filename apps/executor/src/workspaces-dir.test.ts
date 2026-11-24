import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { appEnv } from "#src/env";
import { defaultWorkspacesDir, repositoryAround } from "#src/workspaces-dir";
import { WorkspacesService } from "#src/workspaces.service";

let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "executor-workspaces-dir-"));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("where the projects live", () => {
  it("is a folder of the user's by default, out of any repository, as /data in the image", () => {
    // Not in AppData: Windows gives what a packaged app starts a folder of that app's there.
    expect(defaultWorkspacesDir("C:\\Users\\me")).toBe(
      join("C:\\Users\\me", ".nocode-platform", "workspaces"),
    );
    expect(defaultWorkspacesDir("/home/me")).toBe(
      join("/home/me", ".nocode-platform", "workspaces"),
    );
    expect(defaultWorkspacesDir()).toBe(join(homedir(), ".nocode-platform", "workspaces"));
  });

  it("is that folder when WORKSPACES_DIR says nothing, and what it says otherwise", () => {
    expect(appEnv({}).WORKSPACES_DIR).toBe(defaultWorkspacesDir());
    expect(appEnv({ WORKSPACES_DIR: "/srv/projects" }).WORKSPACES_DIR).toBe("/srv/projects");
  });

  it("finds the repository a folder is in: its .gitignore would hide the projects' files", async () => {
    const repository = join(root, "repository");
    await mkdir(join(repository, ".git"), { recursive: true });
    await mkdir(join(root, "apart"), { recursive: true });

    expect(repositoryAround(join(repository, "apps", "executor", ".workspaces"))).toBe(repository);
    expect(repositoryAround(join(root, "apart", "workspaces"))).not.toBe(repository);
  });

  it("says so when it starts with its projects in a repository, as an old .env still has it", async () => {
    const repository = join(root, "checkout");
    await mkdir(join(repository, ".git"), { recursive: true });
    const service = new WorkspacesService(
      appEnv({ WORKSPACES_DIR: join(repository, ".workspaces"), ISOLATE: "off" }),
    );
    const warn = vi.spyOn(service["logger"], "warn").mockImplementation(() => {});

    await service.onModuleInit();
    await service.onApplicationShutdown();

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(`inside the repository ${repository}`),
    );
  });
});
