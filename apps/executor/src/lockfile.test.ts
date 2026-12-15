import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AppModule } from "#src/app.module";
import { configureApp } from "#src/app.setup";
import { appEnv, ENV } from "#src/env";
import type { Job } from "#src/jobs";

const SECRET = "ef".repeat(32);
const author = { name: "Ada", email: "ada@example.com" };

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** The package.json of a package, packed as a registry serves it. */
function packed(manifest: object) {
  const content = Buffer.from(json(manifest));
  const header = Buffer.alloc(512);
  header.write("package/package.json", 0);
  header.write("0000644\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write(`${content.length.toString(8).padStart(11, "0")}\0`, 124);
  header.write("00000000000\0", 136);
  // The checksum is that of the header with spaces in its own place.
  header.write("        ", 148);
  header.write("0", 156);
  header.write("ustar\u000000", 257);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  const padding = Buffer.alloc((512 - (content.length % 512)) % 512);
  return gzipSync(Buffer.concat([header, content, padding, Buffer.alloc(1024)]));
}

/** The libraries of the registry of the tests: the one a project starts with, and one to add. */
const LIBRARIES = Object.fromEntries(
  [
    { name: "socle", version: "1.0.0" },
    { name: "marque", version: "1.2.0" },
  ].map((manifest) => {
    const tarball = packed(manifest);
    const integrity = `sha512-${createHash("sha512").update(tarball).digest("base64")}`;
    return [manifest.name, { ...manifest, tarball, integrity }];
  }),
);

/** A registry on this machine: the tests reach no other. */
function registry() {
  const server = createServer((req, res) => {
    const [, name = "", file] = (req.url ?? "").split("/");
    const library = LIBRARIES[name];
    if (library === undefined) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json");
      res.end('{"error":"Not found"}');
      return;
    }
    if (file !== undefined) {
      res.end(library.tarball);
      return;
    }
    const { version, integrity } = library;
    const tarball = `http://${req.headers.host}/${name}/-/${name}-${version}.tgz`;
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        name,
        "dist-tags": { latest: version },
        // Old enough for pnpm, which refuses what was published today.
        time: { created: "2020-01-01T00:00:00.000Z", [version]: "2020-01-01T00:00:00.000Z" },
        versions: { [version]: { name, version, dist: { tarball, integrity } } },
      }),
    );
  });
  return new Promise<Server>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

/**
 * A monorepo as the tool makes one, with its lockfile. That one holds a package: pnpm takes a
 * lockfile with none for no lockfile, and refuses nothing.
 */
const MONOREPO = {
  "package.json": json({
    name: "essai",
    private: true,
    scripts: { check: "node --version" },
    dependencies: { socle: "^1.0.0" },
  }),
  "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/*\n",
  "pnpm-lock.yaml": `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .:
    dependencies:
      socle:
        specifier: ^1.0.0
        version: 1.0.0

  packages/outils: {}

packages:

  socle@1.0.0:
    resolution: {integrity: ${LIBRARIES.socle!.integrity}}

snapshots:

  socle@1.0.0: {}
`,
  "packages/outils/package.json": json({ name: "@repo/outils", version: "1.0.0", private: true }),
};

/** What « Nouvelle application » adds: a folder, with the packages it uses. */
const APPLICATION = {
  "apps/livraison/package.json": json({
    name: "livraison",
    private: true,
    dependencies: { "@repo/outils": "workspace:*", marque: "^1.0.0" },
  }),
};

/** The package of the monorepo, with a library more. */
const withLibrary = (library: string) => ({
  "packages/outils/package.json": json({
    name: "@repo/outils",
    version: "1.0.0",
    private: true,
    dependencies: { [library]: "^1.0.0" },
  }),
});

describe("the lockfile of a project", { timeout: 60_000 }, () => {
  let app: INestApplication;
  let root: string;
  let packages: Server;

  const call = (method: "get" | "post" | "put", path: string) =>
    request(app.getHttpServer())[method](path).set("Authorization", `Bearer ${SECRET}`);

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "executor-lockfile-"));
    packages = await registry();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENV)
      .useValue(
        appEnv({
          LOG_LEVEL: "silent",
          ISOLATE: "off",
          EXECUTOR_SECRET: SECRET,
          WORKSPACES_DIR: root,
          PNPM: process.env.npm_execpath ?? "pnpm",
          CHECK_ARGS: "run check",
        }),
      )
      .compile();
    app = configureApp(
      moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await new Promise((resolve) => packages.close(resolve));
    await rm(root, { recursive: true, force: true });
  });

  async function commit(id: string, parent: string | null, files: Record<string, string | null>) {
    const { body } = await call("post", `/v1/projects/${id}/commits`)
      .send({
        branch: "main",
        parent,
        message: "chore: un commit",
        author,
        changes: Object.entries(files).map(([path, content]) => ({ path, content })),
      })
      .expect(201);
    return body.commit as string;
  }

  async function project(files: Record<string, string> = MONOREPO) {
    const id = randomUUID();
    await call("put", `/v1/projects/${id}/workspace`).send({ defaultBranch: "main" }).expect(201);
    const { port } = packages.address() as AddressInfo;
    const npmrc = `registry=http://127.0.0.1:${port}/\n`;
    return { id, head: await commit(id, null, { ...files, ".npmrc": npmrc }) };
  }

  /** The job asked, once it ended: each of its steps by name. */
  async function run(id: string, body: Record<string, unknown>) {
    const { body: started } = await call("post", `/v1/projects/${id}/jobs`)
      .send({ branch: "main", ...body })
      .expect(202);
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const { body: job } = await call("get", `/v1/projects/${id}/jobs/${started.id}`).expect(200);
      if (job.status === "passed" || job.status === "failed") {
        const steps = (job as Job).steps;
        return {
          job: job as Job,
          step: (name: string) => steps.find((step) => step.name === name)!,
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("The job did not end");
  }

  const lockfile = (id: string) =>
    run(id, {
      kind: "lockfile",
      message: "chore: package versions",
      author: { name: "Outil", email: "outil@nocode.local" },
    });

  async function read(id: string, path: string) {
    const { body } = await call("get", `/v1/projects/${id}/file`)
      .query({ branch: "main", path })
      .expect(200);
    return body.content as string;
  }

  async function headOf(id: string) {
    const { body } = await call("get", `/v1/projects/${id}/workspace`).expect(200);
    return body.branches[0].head as string;
  }

  it("takes in an application added, which every install refuses until then (L14)", async () => {
    const { id, head } = await project();
    const added = await commit(id, head, APPLICATION);

    const before = await run(id, { kind: "checks" });
    expect(before.step("install")).toMatchObject({ status: "failed" });
    expect(before.step("install").output).toContain("pnpm-lock.yaml");
    expect(before.step("install").output).toContain("apps/livraison");

    const written = await lockfile(id);
    expect(written.job).toMatchObject({ kind: "lockfile", status: "passed", commit: added });
    expect(written.step("commit").output).toMatch(/^pnpm-lock\.yaml\nCommit [0-9a-f]{40}\n$/);
    expect(await read(id, "pnpm-lock.yaml")).toContain("apps/livraison:");

    const after = await run(id, { kind: "checks" });
    expect(after.job).toMatchObject({ status: "passed", commit: await headOf(id) });
  });

  it("takes in a library added to a package, at the version the registry has (L13)", async () => {
    const { id, head } = await project();
    await commit(id, head, withLibrary("marque"));
    expect((await run(id, { kind: "checks" })).step("install").status).toBe("failed");

    expect((await lockfile(id)).job.status).toBe("passed");

    expect(await read(id, "pnpm-lock.yaml")).toContain("marque@1.2.0:");
    expect((await run(id, { kind: "checks" })).job.status).toBe("passed");
  });

  it("commits nothing when the lockfile has all the manifests ask", async () => {
    const { id, head } = await project();
    const changed = await commit(id, head, {
      "package.json": json({
        name: "essai",
        private: true,
        scripts: { check: "node -p 1" },
        dependencies: { socle: "^1.0.0" },
      }),
    });

    const written = await lockfile(id);

    expect(written.step("commit")).toMatchObject({
      status: "passed",
      output: "The lockfile was up to date\n",
    });
    expect(await headOf(id)).toBe(changed);
  });

  // As the tool makes a project: the install of its first checks left a lockfile in their folder,
  // which git does not have. The job committed that one, behind the manifests (test of 2026-12-15,
  // M2).
  describe("of a project git has none of", () => {
    const { "pnpm-lock.yaml": _, ...WITHOUT } = MONOREPO;

    it("writes its first one, with the application added (M2)", async () => {
      const { id, head } = await project(WITHOUT);
      expect((await run(id, { kind: "checks" })).job.status).toBe("passed");
      const added = await commit(id, head, APPLICATION);

      const written = await lockfile(id);

      expect(written.job).toMatchObject({ status: "passed", commit: added });
      expect(written.step("commit").output).toMatch(/^pnpm-lock\.yaml\nCommit [0-9a-f]{40}\n$/);
      const text = await read(id, "pnpm-lock.yaml");
      expect(text).toContain("apps/livraison:");
      expect(text).toContain("marque@1.2.0:");
      expect((await run(id, { kind: "checks" })).job).toMatchObject({
        status: "passed",
        commit: await headOf(id),
      });
    });

    it("installs it whatever the install before left, for a commit made elsewhere (M2)", async () => {
      const { id, head } = await project(WITHOUT);
      expect((await run(id, { kind: "checks" })).job.status).toBe("passed");
      await commit(id, head, APPLICATION);

      const checked = await run(id, { kind: "checks" });

      expect(checked.step("install").output).not.toContain("ERR_PNPM");
      expect(checked.job.status).toBe("passed");
    });

    it("gives none to a project that keeps it out of git", async () => {
      const { id } = await project({ ...WITHOUT, ".gitignore": "node_modules\npnpm-lock.yaml\n" });
      const head = await headOf(id);

      const written = await lockfile(id);

      expect(written.job.status).toBe("passed");
      expect(written.step("commit").output).toBe("The project has no pnpm-lock.yaml\n");
      expect(await headOf(id)).toBe(head);
    });
  });

  it("says why a package does not resolve, and leaves the branch where it was", async () => {
    const { id, head } = await project();
    const broken = await commit(id, head, withLibrary("introuvable"));

    const written = await lockfile(id);

    expect(written.job.status).toBe("failed");
    expect(written.step("lock")).toMatchObject({ status: "failed" });
    expect(written.step("lock").output).toContain("introuvable");
    expect(written.step("commit").status).toBe("skipped");
    expect(await headOf(id)).toBe(broken);
  });

  it("checks the drafts of a manifest as their commit would be, its lockfile written", async () => {
    const { id, head } = await project();

    const checked = await run(id, {
      kind: "checks",
      drafts: {
        savedAt: "2026-12-15T15:00:00.000Z",
        changes: Object.entries(APPLICATION).map(([path, content]) => ({ path, content })),
      },
    });

    expect(checked.step("install").output).not.toContain("ERR_PNPM");
    expect(checked.job.status).toBe("passed");
    expect(await headOf(id)).toBe(head);
  });

  it("refuses a branch that is not there", async () => {
    const { id } = await project();

    await call("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "lockfile", branch: "absente", message: "chore: versions", author })
      .expect(404);
  });
});
