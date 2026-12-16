import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { type AddressInfo, connect as connectSocket } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";

import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";

import { AppModule } from "#src/app.module";
import { configureApp } from "#src/app.setup";
import { appEnv, ENV } from "#src/env";
import {
  type Channel,
  CLOSE,
  Framing,
  link,
  MAX_HEADER,
  MAX_MESSAGE,
  rewriter,
  VIRTUAL_ROOT,
} from "#src/language-server";
import { textOf } from "#src/language-server.gateway";
import { hasSecret } from "#src/secret";

const SECRET = "ef".repeat(32);

describe("the closes and the root of the editor", () => {
  it("keep their values: the console has them as numbers and text of its own", () => {
    expect(CLOSE).toEqual({
      invalid: 4400,
      unauthorized: 4401,
      notFound: 4404,
      idle: 4408,
      notInstalled: 4409,
      busy: 4429,
      failed: 4500,
    });
    expect(VIRTUAL_ROOT).toBe("file:///projet/");
  });
});

describe("hasSecret", () => {
  it("takes the secret alone or as a bearer token, and nothing without a secret", () => {
    expect(hasSecret(`Bearer ${SECRET}`, SECRET)).toBe(true);
    expect(hasSecret(SECRET, SECRET)).toBe(true);
    expect(hasSecret(`Bearer ${"x".repeat(64)}`, SECRET)).toBe(false);
    expect(hasSecret(undefined, SECRET)).toBe(false);
    expect(hasSecret("Bearer ", undefined)).toBe(false);
    expect(hasSecret("", "")).toBe(false);
  });
});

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

  it("frames a message after its length in bytes and an empty line", () => {
    expect(Framing.frame('{"text":"é"}').toString("utf8")).toBe(
      'Content-Length: 13\r\n\r\n{"text":"é"}',
    );
  });

  it("gives a message of 5 MB pushed in chunks of 64 KiB whole", () => {
    // Its two-byte characters fall across the chunks.
    const big = JSON.stringify({ id: 3, result: "aé".repeat(1_750_000) });
    expect(Buffer.byteLength(big)).toBeGreaterThan(5_000_000);
    const stream = Buffer.concat([Framing.frame(big), Framing.frame('{"id":4}')]);
    const framing = new Framing();
    const messages: string[] = [];
    for (let start = 0; start < stream.length; start += 64 * 1024) {
      messages.push(...framing.push(stream.subarray(start, start + 64 * 1024)));
    }
    expect(messages).toHaveLength(2);
    expect(messages[0] === big).toBe(true);
    expect(messages[1]).toBe('{"id":4}');
  });

  it("refuses a Content-Length above MAX_MESSAGE before its body comes", () => {
    expect(new Framing().push(Buffer.from(`Content-Length: ${MAX_MESSAGE}\r\n\r\n`))).toEqual([]);
    expect(() =>
      new Framing().push(Buffer.from(`Content-Length: ${MAX_MESSAGE + 1}\r\n\r\n`)),
    ).toThrow(`A message of ${MAX_MESSAGE + 1} bytes, above ${MAX_MESSAGE}`);
  });

  it("refuses a header that does not end within MAX_HEADER bytes", () => {
    const start = "Content-Length: 2\r\nX-Pad: ";
    const header = `${start}${"a".repeat(MAX_HEADER - start.length - 4)}\r\n\r\n`;
    expect(Buffer.byteLength(header)).toBe(MAX_HEADER);
    expect(new Framing().push(Buffer.from(`${header}{}`))).toEqual(["{}"]);

    const framing = new Framing();
    expect(framing.push(Buffer.from(start))).toEqual([]);
    expect(() => framing.push(Buffer.alloc(MAX_HEADER - start.length, "a"))).toThrow(
      `No header within ${MAX_HEADER} bytes`,
    );
  });

  it("refuses a header without Content-Length", () => {
    expect(() => new Framing().push(Buffer.from('Content-Type: x\r\n\r\n{"id":1}'))).toThrow(
      "A header without Content-Length",
    );
  });
});

describe("link", () => {
  /** A language server as link() sees it: its three streams, its events, and kill(). */
  function fakeServer() {
    const server = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      killed: false,
      kill() {
        server.killed = true;
        return true;
      },
    });
    return server;
  }

  it("closes the channel as failed, and stops the server, on an output it cannot read", async () => {
    const server = fakeServer();
    const sent: string[] = [];
    const closes: { code: number; reason: string }[] = [];
    const channel: Channel = {
      send: (text) => sent.push(text),
      close: (code, reason) => closes.push({ code, reason }),
      onMessage: () => {},
      onClose: () => {},
    };
    // The idle timer is counted; setImmediate stays real, for flushed().
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      link(server as unknown as ChildProcess, channel, resolve("/data/workspaces/p/work/main"));
      const flushed = () => new Promise((done) => setImmediate(done));

      server.stdout.write(Framing.frame('{"id":1}'));
      await flushed();
      expect(sent).toEqual(['{"id":1}']);
      expect(closes).toEqual([]);

      server.stdout.write(Buffer.from('Content-Type: x\r\n\r\n{"id":2}'));
      await flushed();
      expect(closes).toEqual([{ code: CLOSE.failed, reason: "unreadable" }]);
      expect(server.killed).toBe(true);
      // What comes after is not read, and arms no idle timer that would keep the process alive.
      server.stdout.write(Framing.frame('{"id":3}'));
      await flushed();
      expect(sent).toEqual(['{"id":1}']);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends the editor nothing the server logs, where TypeScript on Linux names every folder up to /", async () => {
    const server = fakeServer();
    const sent: string[] = [];
    const channel: Channel = {
      send: (text) => sent.push(text),
      close: () => {},
      onMessage: () => {},
      onClose: () => {},
    };
    link(server as unknown as ChildProcess, channel, resolve("/data/workspaces/p/work/main"));
    const logs = [
      { method: "window/logMessage", params: { type: 3, message: "Added directory: /data" } },
      { method: "$/logTrace", params: { message: "Added directory: /data/workspaces" } },
    ].map((log) => JSON.stringify({ jsonrpc: "2.0", ...log }));
    // An answer that only mentions a log, as a text of the project may, is sent.
    const answer = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: { label: "window/logMessage" },
    });
    server.stdout.write(Buffer.concat([...logs, answer].map((text) => Framing.frame(text))));
    await new Promise((done) => setImmediate(done));
    expect(sent).toEqual([answer]);
    // Its idle timer stops with it.
    server.emit("exit", 0);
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

  /** An error of TypeScript 7, as the text of an answer. */
  const error = (message: string) => JSON.stringify({ items: [{ code: 2306, message }] });

  it("names the folder by the root of the editor in a bare path too, as an error of TypeScript does", () => {
    const names = rewriter("/data/workspaces/p/work/main");
    expect(
      names.toClient(error("File '/data/workspaces/p/work/main/src/script.ts' is not a module.")),
    ).toBe(error("File '/projet/src/script.ts' is not a module."));
    // The folder itself, with nothing after it: as a path and as an address.
    expect(names.toClient('{"path":"/data/workspaces/p/work/main"}')).toBe('{"path":"/projet"}');
    expect(names.toClient('{"uri":"file:///data/workspaces/p/work/main"}')).toBe(
      '{"uri":"file:///projet"}',
    );
    // A folder whose name only starts like it: a wrong name, never a path of this machine.
    expect(names.toClient('{"path":"/data/workspaces/p/work/main-2/a.ts"}')).toBe(
      '{"path":"/projet-2/a.ts"}',
    );
  });

  it("takes a path on Windows by either separator and in any case, as its file system does", () => {
    const names = rewriter("C:\\Work\\Main");
    // As TypeScript 7 on Windows writes it: the drive in lower case, the rest as it is.
    expect(names.toClient(error("File 'c:/Work/Main/src/script.ts' is not a module."))).toBe(
      error("File '/projet/src/script.ts' is not a module."),
    );
    expect(names.toClient(error("File 'C:\\WORK\\main\\src\\script.ts' is not a module."))).toBe(
      error("File '/projet\\src\\script.ts' is not a module."),
    );
    expect(names.toClient('{"uri":"file:///c%3a/WORK/main/src/a.ts"}')).toBe(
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
    // An error that names a file by its bare path, on any system: an import of a script.
    session.notify("textDocument/didOpen", {
      textDocument: {
        uri: `${VIRTUAL_ROOT}src/script.ts`,
        languageId: "typescript",
        version: 1,
        text: "const hidden = 1;\n",
      },
    });
    session.notify("textDocument/didChange", {
      textDocument: { uri, version: 2 },
      contentChanges: [
        {
          range: { start: { line: 3, character: 0 }, end: { line: 3, character: 0 } },
          text: 'import { hidden } from "./script";\n',
        },
      ],
    });
    const errors = await session.call("textDocument/diagnostic", { textDocument: { uri } });
    expect(JSON.stringify(errors.result)).toContain(
      "File '/projet/src/script.ts' is not a module.",
    );
    // Nothing of this machine, however a server writes it (separators, case, an encoded colon),
    // in its results or what it logs: neither the folder of the workspaces, nor the project's id.
    const sent = JSON.stringify(session.received).toLowerCase();
    expect(sent).not.toContain(basename(root).toLowerCase());
    expect(sent).not.toContain(id);
    session.socket.close();
    await session.closed;
  });

  // What the rename of a column rests on in the console (follow-rename.ts): a TypeScript that
  // answers otherwise would leave the code that reads the column behind, and say nothing.
  it("renames a name in the projects of the files open, and says at the old name what it left (L3)", async () => {
    const id = await installed();
    const folder = join(root, "workspaces", id, "work", "main");
    const table = "packages/db/src/stock.ts";
    const reader = "apps/api/src/sale.ts";
    const files = {
      [table]: "export const stock = { left: 1 };\n",
      [reader]:
        'import { stock } from "../../../packages/db/src/stock";\nexport const a = stock.left;\nexport const b: Pick<typeof stock, keyof typeof stock> = { left: 2 };\nexport const c = (row: { [K in keyof typeof stock as `${K}`]: number }) => row.left;\n',
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(folder, path)), { recursive: true });
      await writeFile(join(folder, path), text);
      await writeFile(
        join(folder, path.split("/").slice(0, 2).join("/"), "tsconfig.json"),
        JSON.stringify({ extends: "../../tsconfig.json", include: ["src"] }),
      );
    }
    const session = connect(id);
    await session.opened;
    await session.call("initialize", { processId: null, rootUri: VIRTUAL_ROOT, capabilities: {} });
    session.notify("initialized", {});
    const open = (path: keyof typeof files, text = files[path]!) =>
      session.notify("textDocument/didOpen", {
        textDocument: { uri: `${VIRTUAL_ROOT}${path}`, languageId: "typescript", version: 1, text },
      });
    const renamed = async () => {
      const { result } = await session.call("textDocument/rename", {
        textDocument: { uri: `${VIRTUAL_ROOT}${table}` },
        position: { line: 0, character: 23 },
        newName: "rest",
      });
      const { changes } = result as { changes: Record<string, { range: unknown }[]> };
      return Object.fromEntries(
        Object.entries(changes).map(([uri, edits]) => [
          uri.slice(VIRTUAL_ROOT.length),
          edits.length,
        ]),
      );
    };
    open(table);
    expect(await renamed()).toEqual({ [table]: 1 });
    open(reader);
    expect(await renamed()).toMatchObject({ [table]: 1, [reader]: expect.any(Number) });

    session.notify("textDocument/didChange", {
      textDocument: { uri: `${VIRTUAL_ROOT}${table}`, version: 2 },
      contentChanges: [{ text: files[table]!.replace("left", "rest") }],
    });
    const { result } = await session.call("textDocument/diagnostic", {
      textDocument: { uri: `${VIRTUAL_ROOT}${reader}` },
    });
    const { items } = result as {
      items: { code: number; range: { start: { line: number; character: number } } }[];
    };
    const lines = files[reader]!.split("\n");
    expect(
      items.map(({ code, range }) => [
        code,
        range.start.line,
        lines[range.start.line]!.slice(range.start.character, range.start.character + 4),
      ]),
    ).toEqual([
      [2339, 1, "left"],
      [2353, 2, "left"],
      [2339, 3, "left"],
    ]);
    session.socket.close();
    await session.closed;
  });

  it("finds a draft the editor opened, its file and its folder not in the branch yet (K16)", async () => {
    const id = await installed();
    await writeFile(
      join(root, "workspaces", id, "work", "main", "package.json"),
      JSON.stringify({ type: "module", imports: { "#src/*": "./src/*.ts" } }),
    );
    const session = connect(id);
    await session.opened;
    await session.call("initialize", {
      processId: null,
      rootUri: VIRTUAL_ROOT,
      workspaceFolders: [{ uri: VIRTUAL_ROOT, name: "projet" }],
      capabilities: { textDocument: { diagnostic: {} } },
    });
    session.notify("initialized", {});
    const open = (path: string, text: string) =>
      session.notify("textDocument/didOpen", {
        textDocument: { uri: `${VIRTUAL_ROOT}${path}`, languageId: "typescript", version: 1, text },
      });
    const errorsOf = async (path: string) =>
      JSON.stringify(
        (
          await session.call("textDocument/diagnostic", {
            textDocument: { uri: `${VIRTUAL_ROOT}${path}` },
          })
        ).result,
      );

    open(
      "src/pay.ts",
      'import { paidEvent } from "#src/events/paid.event";\nexport const name: string = paidEvent.name;\n',
    );
    expect(await errorsOf("src/pay.ts")).toContain("Cannot find module '#src/events/paid.event'");

    // The draft it imports, opened after it: nothing is asked of the file that is open already.
    open("src/events/paid.event.ts", 'export const paidEvent = { name: "order.paid" };\n');
    expect(await errorsOf("src/pay.ts")).not.toContain("Cannot find module");

    // Discarded: the branch does not have it any more.
    session.notify("textDocument/didClose", {
      textDocument: { uri: `${VIRTUAL_ROOT}src/events/paid.event.ts` },
    });
    expect(await errorsOf("src/pay.ts")).toContain("Cannot find module '#src/events/paid.event'");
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

  /**
   * A raw client: the upgrade without the secret and, in the same write, a frame. The upgrade
   * completes before the secret is checked, so the frame is read. Resolves once it is closed.
   */
  async function rawFrame(frame: Buffer) {
    const raw = connectSocket(port, "127.0.0.1");
    raw.on("error", () => {});
    raw.on("data", () => {});
    const closed = new Promise<void>((done) => raw.once("close", () => done()));
    await new Promise<void>((done) => raw.once("connect", () => done()));
    raw.write(
      Buffer.concat([
        Buffer.from(
          [
            `GET /v1/projects/${randomUUID()}/lsp?branch=main HTTP/1.1`,
            `Host: 127.0.0.1:${port}`,
            "Upgrade: websocket",
            "Connection: Upgrade",
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
            "Sec-WebSocket-Version: 13",
            "",
            "",
          ].join("\r\n"),
        ),
        frame,
      ]),
    );
    await closed;
  }

  it("closes a socket that sends bad UTF-8 or too large a frame before its secret is checked, and keeps answering", async () => {
    // FIN and text, masked, two bytes, a mask of zeros, then 0xff 0xfe: no UTF-8.
    await rawFrame(Buffer.from([0x81, 0x82, 0, 0, 0, 0, 0xff, 0xfe]));
    // FIN and binary, masked, a length of 64 bits above MAX_MESSAGE, a mask, and no body.
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(MAX_MESSAGE + 1));
    await rawFrame(Buffer.concat([Buffer.from([0x82, 0xff]), length, Buffer.alloc(4)]));
    await request(app.getHttpServer()).get("/health").expect(200);
  });
});
