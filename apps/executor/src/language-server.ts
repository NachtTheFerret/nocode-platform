import type { ChildProcess } from "node:child_process";
import { pathToFileURL } from "node:url";

/**
 * The root the editor names the files of a branch by (`file:///projet/apps/api/src/main.ts`):
 * never a path of this machine. The executor turns it into the folder of the branch on the way
 * in, and back on the way out.
 */
export const VIRTUAL_ROOT = "file:///projet/";

/** The most sessions a project has at once: each one is a TypeScript of its own. */
export const SESSIONS_PER_PROJECT = 3;

/** A session that says nothing for that long is closed. */
export const IDLE_MS = 30 * 60_000;

/** The closes the editor tells apart, as WebSocket close codes. */
export const CLOSE = {
  invalid: 4400,
  unauthorized: 4401,
  notFound: 4404,
  idle: 4408,
  notInstalled: 4409,
  busy: 4429,
  failed: 4500,
} as const;

/**
 * The messages of the language server protocol on a stream: each one after a header
 * `Content-Length: <bytes>` and an empty line.
 */
export class Framing {
  private buffer = Buffer.alloc(0);

  /** What the chunk completes: whole messages, as text. */
  push(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const messages: string[] = [];
    for (;;) {
      const end = this.buffer.indexOf("\r\n\r\n");
      if (end < 0) break;
      const length = Number(
        /content-length:\s*(\d+)/i.exec(this.buffer.subarray(0, end).toString())?.[1],
      );
      if (!Number.isInteger(length)) {
        // A header without a length: nothing after it can be read as a message.
        this.buffer = Buffer.alloc(0);
        break;
      }
      if (this.buffer.length < end + 4 + length) break;
      messages.push(this.buffer.subarray(end + 4, end + 4 + length).toString("utf8"));
      this.buffer = this.buffer.subarray(end + 4 + length);
    }
    return messages;
  }

  static frame(text: string) {
    return Buffer.from(`Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
  }
}

/**
 * The names of the folder of a branch, as the editor and the server write them. A server on
 * Windows may write a drive in lower case, its colon encoded.
 */
export function rewriter(folder: string) {
  const real = `${pathToFileURL(folder).href.replace(/\/$/, "")}/`;
  const forms = new Set([real]);
  const drive = /^file:\/\/\/([A-Za-z]):\//.exec(real);
  if (drive) {
    const rest = real.slice("file:///C:/".length);
    for (const letter of [drive[1]!.toLowerCase(), drive[1]!.toUpperCase()]) {
      forms.add(`file:///${letter}:/${rest}`);
      forms.add(`file:///${letter}%3A/${rest}`);
      forms.add(`file:///${letter}%3a/${rest}`);
    }
  }
  return {
    real,
    toServer: (text: string) => text.replaceAll(VIRTUAL_ROOT, real),
    toClient: (text: string) => {
      let out = text;
      for (const form of forms) out = out.replaceAll(form, VIRTUAL_ROOT);
      return out;
    },
  };
}

/** Why a session cannot start: its close code, and the reason the editor reads. */
export class LanguageServerRefusal extends Error {
  constructor(
    readonly code: number,
    readonly reason: string,
  ) {
    super(reason);
  }
}

/** Something that carries the messages of the editor: a WebSocket, in the executor. */
export interface Channel {
  send(text: string): void;
  close(code: number, reason: string): void;
  onMessage(listener: (text: string) => void): void;
  onClose(listener: () => void): void;
}

/**
 * A language server in the folder of a branch, linked to an editor: its messages go to the
 * server's standard input and come back from its output, the names of files turned on the way.
 * It stops with the channel, and the channel closes when it stops or says nothing for IDLE_MS.
 */
export function link(server: ChildProcess, channel: Channel, folder: string, idleMs = IDLE_MS) {
  const names = rewriter(folder);
  const framing = new Framing();
  let open = true;
  let idle: NodeJS.Timeout;
  const touch = () => {
    clearTimeout(idle);
    idle = setTimeout(() => close(CLOSE.idle, "idle"), idleMs);
  };
  const close = (code: number, reason: string) => {
    if (!open) return;
    open = false;
    clearTimeout(idle);
    channel.close(code, reason);
    server.kill();
  };
  touch();
  channel.onMessage((text) => {
    touch();
    server.stdin?.write(Framing.frame(names.toServer(text)));
  });
  channel.onClose(() => {
    open = false;
    clearTimeout(idle);
    server.kill();
  });
  server.stdout?.on("data", (chunk: Buffer) => {
    touch();
    for (const message of framing.push(chunk)) channel.send(names.toClient(message));
  });
  // What it says on its error output is its own business: never sent to the editor.
  server.stderr?.resume();
  server.stdin?.on("error", () => {});
  server.once("error", () => close(CLOSE.failed, "failed"));
  server.once("exit", () => close(CLOSE.failed, "exited"));
}
