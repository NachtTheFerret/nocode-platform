import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";

import { AppModule } from "#src/app.module";
import { configureApp } from "#src/app.setup";
import { appEnv, ENV } from "#src/env";
import { CLOSE, Framing, rewriter, VIRTUAL_ROOT } from "#src/language-server";
import { textOf } from "#src/language-server.gateway";

const SECRET = "ef".repeat(32);

describe("Framing", () => {
  it("reads whole messages, however the chunks fall, their length in bytes", () => {
    const framing = new Framing();
    const one = Framing.frame('{"id":1,"text":"é"}');
    const two = Framing.frame('{"id":2}');
    const both = Buffer.concat([one, two]);
    expect(framing.push(both.subarray(0, 10))).toEqual([]);
    expect(framing.push(both.subarray(10, one.length + 3))).toEqual(['{"id":1,"text":"é"}']);
    expect(framing.push(both.subarray(one.length + 3))).toEqual(['{"id":2}']);
  });
});

describe("rewriter", () => {
  it("names the files of the branch by the root of the editor, and back", () => {
    const folder = resolve("/data/workspaces/p/work/main");
    const names = rewriter(folder);
    const real = names.real;
    expect(names.toServer(`{"uri":"${VIRTUAL_ROOT}src/a.ts"}`)).toBe(`{"uri":"${real}src/a.ts"}`);
    expect(names.toClient(`{"uri":"${real}src/a.ts"}`)).toBe(`{"uri":"${VIRTUAL_ROOT}src/a.ts"}`);
  });

  it("takes the forms a server on Windows writes a drive in", () => {
    const names = rewriter("C:\\work\\main");
    expect(names.toClient('{"uri":"file:///c%3A/work/main/src/a.ts"}')).toBe(
      `{"uri":"${VIRTUAL_ROOT}src/a.ts"}`,
    );
    expect(names.toClient('{"uri":"file:///C:/work/main/src/a.ts"}')).toBe(
      `{"uri":"${VIRTUAL_ROOT}src/a.ts"}`,
    );
  });
});

describe("the language server of a branch", { timeout: 60_000 }, () => {
  let root: string;
  let app: INestApplication;
  let port: number;
  const links: string[] = [];

  /** The TypeScript 7 of this repository, where a project's install would put its own. */
  const TYPESCRIPT = resolve(import.meta.dirname, "../../../node_modules/@typescript/native");

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "executor-lsp-"));
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENV)
      .useValue(
        appEnv({
          LOG_LEVEL: "silent",
          ISOLATE: "off",
          EXECUTOR_SECRET: SECRET,
          WORKSPACES_DIR: join(root, "workspaces"),
        }),
      )
      .compile();
    app = configureApp(
      moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true }),
    );
    await app.listen(0, "127.0.0.1");
    port = (app.getHttpServer().address() as AddressInfo).port;
  });

  afterAll(async () => {
    await app?.close();
    // The links first: a removal that followed them would empty the TypeScript of the repository.
    for (const path of links) await unlink(path).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }, 60_000);

  /** A workspace whose branch main is installed: a tsconfig, two files, and TypeScript 7. */
  async function installed() {
    const id = randomUUID();
    await request(app.getHttpServer())
      .put(`/v1/projects/${id}/workspace`)
      .set("Authorization", `Bearer ${SECRET}`)
      .send({ defaultBranch: "main" })
      .expect(201);
    const folder = join(root, "workspaces", id, "work", "main");
    await mkdir(join(folder, "src"), { recursive: true });
    await mkdir(join(folder, "node_modules", "@typescript"), { recursive: true });
    const link = join(folder, "node_modules", "@typescript", "native");
    await symlink(TYPESCRIPT, link, "junction");
    links.push(link);
    await writeFile(
      join(folder, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { strict: true, target: "es2025", module: "preserve", noEmit: true },
        include: ["src"],
      }),
    );
    await writeFile(
      join(folder, "src", "total.ts"),
      "export const total = (a: number) => a * 2;\n",
    );
    return id;
  }

  /** A session: its messages as they come, requests answered by id, its close. */
  function connect(id: string, { secret = SECRET, branch = "main" } = {}) {
    const socket = new WebSocket(
      `ws://127.0.0.1:${port}/v1/projects/${id}/lsp?branch=${encodeURIComponent(branch)}`,
      { headers: { authorization: `Bearer ${secret}` } },
    );
    type Message = { id?: number; method?: string; result?: unknown; error?: unknown };
    const received: Message[] = [];
    const waiting = new Map<number, (message: Message) => void>();
    socket.on("message", (data) => {
      const message = JSON.parse(textOf(data)) as Message;
      received.push(message);
      if (message.id !== undefined && message.method === undefined)
        waiting.get(message.id)?.(message);
      // What the server asks of the editor: nothing, as the editor answers.
      if (message.id !== undefined && message.method !== undefined) {
        socket.send(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: null }));
      }
    });
    const closed = new Promise<{ code: number; reason: string }>((done) =>
      socket.once("close", (code, reason) => done({ code, reason: reason.toString() })),
    );
    let next = 0;
    const call = (method: string, params: unknown) => {
      next += 1;
      const current = next;
      socket.send(JSON.stringify({ jsonrpc: "2.0", id: current, method, params }));
      return new Promise<Message>((done) => waiting.set(current, done));
    };
    const notify = (method: string, params: unknown) =>
      socket.send(JSON.stringify({ jsonrpc: "2.0", method, params }));
    const opened = new Promise<void>((done) => socket.once("open", () => done()));
    return { socket, received, closed, call, notify, opened };
  }

  it("answers the editor with the project's TypeScript 7, under the names of the editor", async () => {
    const id = await installed();
    const session = connect(id);
    await session.opened;
    // Sent at once, while the server starts: it waits for it.
    const init = await session.call("initialize", {
      processId: null,
      rootUri: VIRTUAL_ROOT,
      workspaceFolders: [{ uri: VIRTUAL_ROOT, name: "projet" }],
      capabilities: { textDocument: { diagnostic: {}, completion: {}, hover: {} } },
    });
    expect(init.result).toMatchObject({ capabilities: { completionProvider: expect.any(Object) } });
    session.notify("initialized", {});
    const uri = `${VIRTUAL_ROOT}src/main.ts`;
    session.notify("textDocument/didOpen", {
      textDocument: {
        uri,
        languageId: "typescript",
        version: 1,
        text: 'import { total } from "./total";\nconst n: number = "deux";\ntotal(n);\n',
      },
    });
    const diagnostics = await session.call("textDocument/diagnostic", { textDocument: { uri } });
    expect(JSON.stringify(diagnostics.result)).toContain(
      "Type 'string' is not assignable to type 'number'.",
    );
    // A file of the branch, by the name of the editor: never the folder of this machine.
    const definition = await session.call("textDocument/definition", {
      textDocument: { uri },
      position: { line: 2, character: 1 },
    });
    expect(JSON.stringify(definition.result)).toContain(`${VIRTUAL_ROOT}src/total.ts`);
    expect(JSON.stringify(session.received)).not.toContain(root.replaceAll("\\", "/"));
    session.socket.close();
    await session.closed;
  });

  it("refuses a wrong secret, a branch not installed, a project that is not there, and more than three at once", async () => {
    const id = await installed();
    expect((await connect(id, { secret: "x".repeat(64) }).closed).code).toBe(CLOSE.unauthorized);
    expect(await connect(id, { branch: "dev" }).closed).toEqual({
      code: CLOSE.notInstalled,
      reason: "not_installed",
    });
    expect((await connect(id, { branch: "../main" }).closed).code).toBe(CLOSE.invalid);
    expect((await connect(randomUUID()).closed).code).toBe(CLOSE.notFound);
    expect((await connect("not-a-uuid").closed).code).toBe(CLOSE.invalid);

    const three = [connect(id), connect(id), connect(id)];
    await Promise.all(three.map((session) => session.opened));
    await Promise.all(three.map((session) => session.call("initialize", { capabilities: {} })));
    expect(await connect(id).closed).toEqual({ code: CLOSE.busy, reason: "busy" });
    // One leaves: its place is free again.
    three[0]!.socket.close();
    await three[0]!.closed;
    await new Promise((done) => setTimeout(done, 500));
    const again = connect(id);
    await again.opened;
    // An answer of its own TypeScript.
    expect(await again.call("initialize", { capabilities: {} })).toHaveProperty("id", 1);
    for (const session of [...three.slice(1), again]) {
      session.socket.close();
      await session.closed;
    }
  });
});
