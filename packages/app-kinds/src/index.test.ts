import { describe, expect, it } from "vitest";

import {
  APP_KINDS,
  APPLICATION_FAMILIES,
  detectKind,
  familyCan,
  kindOfManifest,
  servesAdmin,
} from "./index";

const deps = (...names: string[]) => new Set(names);

describe("detectKind", () => {
  it("recognises an API of the tool by NestJS and the engine", () => {
    expect(detectKind("package.json", deps("@nestjs/core", "@repo/workflow", "zod"))?.id).toBe(
      "nestjs",
    );
  });

  it("recognises a site by Vite", () => {
    expect(detectKind("package.json", deps("vite", "react"))?.id).toBe("vite");
  });

  it("takes an API that also builds with Vite for an API", () => {
    expect(detectKind("package.json", deps("@nestjs/core", "@repo/workflow", "vite"))?.id).toBe(
      "nestjs",
    );
  });

  it("does not take NestJS without the engine for an API", () => {
    expect(detectKind("package.json", deps("@nestjs/core"))).toBeUndefined();
  });

  it("knows no kind for a folder of neither", () => {
    expect(detectKind("package.json", deps("express"))).toBeUndefined();
    expect(detectKind("package.json", deps())).toBeUndefined();
  });
});

describe("the kinds", () => {
  it("have identifiers of their own", () => {
    const ids = APP_KINDS.map((kind) => kind.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("give each family at least one kind", () => {
    for (const family of APPLICATION_FAMILIES) {
      expect(APP_KINDS.some((kind) => kind.family === family)).toBe(true);
    }
  });
});

describe("what a family can do", () => {
  it("has the APIs serve the admin API, and not the sites", () => {
    expect(familyCan("api", "admin")).toBe(true);
    expect(familyCan("web", "admin")).toBe(false);
    expect(servesAdmin({ type: "api" })).toBe(true);
    expect(servesAdmin({ type: "web" })).toBe(false);
  });
});

describe("how Dev runs a kind", () => {
  it("runs an API of the tool with Node from its build, and migrates with it", () => {
    expect(detectKind("package.json", deps("@nestjs/core", "@repo/workflow"))?.run).toEqual({
      built: "dist/main.js",
      start: ["node", "dist/main.js"],
      migrate: { requires: "dist/migrate.js", command: ["node", "dist/migrate.js"] },
    });
  });

  it("runs every kind that serves the admin API, and no site", () => {
    for (const kind of APP_KINDS) {
      expect(kind.run !== undefined).toBe(kind.capabilities.includes("admin"));
    }
  });
});

describe("kindOfManifest", () => {
  it("takes the kind a manifest names, before its dependencies", () => {
    expect(kindOfManifest({ nocode: { kind: "fastapi" }, scripts: { dev: "uv run" } })?.id).toBe(
      "fastapi",
    );
    expect(
      kindOfManifest({ nocode: { kind: "vite" }, dependencies: { "@nestjs/core": "12" } })?.id,
    ).toBe("vite");
  });

  it("goes by the dependencies when the name is absent or names no kind", () => {
    const nest = {
      dependencies: { "@nestjs/core": "12" },
      devDependencies: { "@repo/workflow": "*" },
    };
    expect(kindOfManifest(nest)?.id).toBe("nestjs");
    expect(kindOfManifest({ ...nest, nocode: { kind: "flutter" } })?.id).toBe("nestjs");
    expect(kindOfManifest({ ...nest, nocode: "fastapi" })?.id).toBe("nestjs");
  });

  it("never takes a guest by its dependencies alone", () => {
    expect(kindOfManifest({ dependencies: { fastapi: "1" } })).toBeUndefined();
  });
});

describe("a guest kind", () => {
  it("runs its API in Python with uv, and serves the admin API", () => {
    const fastapi = APP_KINDS.find((kind) => kind.id === "fastapi")!;
    expect(fastapi).toMatchObject({ family: "api", language: "python", capabilities: ["admin"] });
    expect(fastapi.run?.start).toEqual(["uv", "run", "--no-sync", "python", "-m", "app"]);
    expect(fastapi.run?.migrate).toBeUndefined();
  });
});
