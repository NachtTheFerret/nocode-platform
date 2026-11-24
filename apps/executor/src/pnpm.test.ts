import { tmpdir } from "node:os";

import { describe, expect, it } from "vitest";

import { runCommand } from "#src/command";
import { pnpmCommand } from "#src/pnpm";

describe("how the executor starts pnpm", () => {
  it("starts the pnpm that runs it on Windows, where pnpm on the PATH is a .cmd", () => {
    const exe = "C:\\Users\\me\\AppData\\Local\\pnpm\\pnpm.exe";

    expect(pnpmCommand("pnpm", { npm_execpath: exe }, "win32")).toEqual({ bin: exe, args: [] });
    // Installed by npm or corepack, pnpm is a script, which this Node runs.
    const script = "C:\\Program Files\\nodejs\\node_modules\\pnpm\\bin\\pnpm.cjs";
    expect(pnpmCommand("pnpm", { npm_execpath: script }, "win32")).toEqual({
      bin: process.execPath,
      args: [script],
    });
    // npm runs it: npm_execpath is npm's own, which is not pnpm.
    const npm = "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js";
    expect(pnpmCommand("pnpm", { npm_execpath: npm }, "win32")).toEqual({
      bin: "pnpm",
      args: [],
    });
  });

  it("keeps pnpm on the PATH elsewhere, and what PNPM names when it is set", () => {
    const exe = "/usr/local/lib/pnpm/pnpm";

    expect(pnpmCommand("pnpm", { npm_execpath: exe }, "linux")).toEqual({ bin: "pnpm", args: [] });
    expect(pnpmCommand("D:\\tools\\pnpm.exe", { npm_execpath: exe }, "win32")).toEqual({
      bin: "D:\\tools\\pnpm.exe",
      args: [],
    });
    expect(pnpmCommand("/opt/pnpm/pnpm.mjs", {}, "linux")).toEqual({
      bin: process.execPath,
      args: ["/opt/pnpm/pnpm.mjs"],
    });
  });

  it("starts pnpm on this machine, run by pnpm as the dev server is", async () => {
    const { bin, args } = pnpmCommand("pnpm");

    const { stdout } = await runCommand(bin, [...args, "--version"], {
      cwd: tmpdir(),
      timeoutMs: 30_000,
    });
    expect(stdout.toString().trim()).toMatch(/^\d+\.\d+\.\d+/);
  });
});
