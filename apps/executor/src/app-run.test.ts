import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runOf, spawnOf } from "#src/app-run";

let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "app-run-"));
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const NEST = {
  built: "dist/main.js",
  start: ["node", "dist/main.js"],
  migrate: { requires: "dist/migrate.js", command: ["node", "dist/migrate.js"] },
};

describe("runOf", () => {
  it("runs an API of the tool as its kind says", async () => {
    await writeFile(
      join(folder, "package.json"),
      JSON.stringify({ dependencies: { "@nestjs/core": "12", "@repo/workflow": "workspace:*" } }),
    );
    expect(await runOf(folder)).toEqual(NEST);
  });

  it("runs a guest kind its package.json names with uv (ADR 0032)", async () => {
    await writeFile(join(folder, "package.json"), JSON.stringify({ nocode: { kind: "fastapi" } }));
    expect(await runOf(folder)).toEqual({
      built: ".venv/pyvenv.cfg",
      start: ["uv", "run", "--no-sync", "python", "-m", "app"],
    });
  });

  it("runs as before a folder whose kind it cannot tell: no manifest, or one that does not read", async () => {
    expect(await runOf(folder)).toEqual(NEST);
    await writeFile(join(folder, "package.json"), "{ not json");
    expect(await runOf(folder)).toEqual(NEST);
    await writeFile(join(folder, "package.json"), "[]");
    expect(await runOf(folder)).toEqual(NEST);
  });
});

describe("spawnOf", () => {
  it("starts `node` as the executor's own Node, under nice on Linux", () => {
    expect(spawnOf(["node", "dist/main.js"], true)).toEqual({
      command: "nice",
      args: ["-n", "10", process.execPath, "dist/main.js"],
    });
    expect(spawnOf(["node", "dist/main.js"], false)).toEqual({
      command: process.execPath,
      args: ["dist/main.js"],
    });
  });

  it("starts any other program as it is named", () => {
    expect(spawnOf(["uv", "run", "fastapi", "run"], false)).toEqual({
      command: "uv",
      args: ["run", "fastapi", "run"],
    });
  });
});
