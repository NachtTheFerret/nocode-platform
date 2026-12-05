import type { ChildProcess } from "node:child_process";
import { win32 } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * The root the editor names the files of a branch by (`file:///projet/apps/api/src/main.ts`):
 * never a path of this machine. The executor turns it into the folder of the branch on the way
 * in, and back on the way out. The console writes it as is (ROOT in
 * apps/web/src/lib/language-server.ts): a test pins it.
 */
export const VIRTUAL_ROOT = "file:///projet/";

/** The most sessions a project has at once: each one is a TypeScript of its own. */
export const SESSIONS_PER_PROJECT = 3;

/** A session that says nothing for that long is closed. */
export const IDLE_MS = 30 * 60_000;

/**
 * The closes the editor tells apart, as WebSocket close codes. The console reads these numbers
 * as they are (statusOfClose in apps/web/src/lib/language-server.ts): a test pins them.
 */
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
 * The largest message, either way: a frame of the editor, the Content-Length of a message of
 * the server. A file of the editor is 2 MB at most.
 */
export const MAX_MESSAGE = 16 * 1024 * 1024;

/** The longest header of a message of the server, its empty line included. */
export const MAX_HEADER = 8 * 1024;

/**
 * The messages of the language server protocol on a stream: each one after a header
 * `Content-Length: <bytes>` and an empty line. A header without a length, one longer than
 * MAX_HEADER or one that announces more than MAX_MESSAGE throws: nothing after it can be read.
 */
export class Framing {
  /** What came and is not a message yet, as it came: joined once a message is whole. */
  private chunks: Buffer[] = [];
  private size = 0;
  /** The length of the message whose header is read, that header no longer in the chunks. */
  private length: number | undefined;

  /** What the chunk completes: whole messages, as text. */
  push(chunk: Buffer) {
    this.chunks.push(chunk);
    this.size += chunk.length;
    const messages: string[] = [];
    for (;;) {
      if (this.length === undefined) {
        // A header is short: what may hold it is joined as it comes.
        const buffer = this.joined();
        const end = buffer.subarray(0, MAX_HEADER).indexOf("\r\n\r\n");
        if (end < 0) {
          if (this.size >= MAX_HEADER) throw new Error(`No header within ${MAX_HEADER} bytes`);
          break;
        }
        const length = Number(
          /content-length:\s*(\d+)/i.exec(buffer.subarray(0, end).toString())?.[1],
        );
        if (!Number.isInteger(length)) throw new Error("A header without Content-Length");
        if (length > MAX_MESSAGE) {
          throw new Error(`A message of ${length} bytes, above ${MAX_MESSAGE}`);
        }
        this.length = length;
        this.chunks = [buffer.subarray(end + 4)];
        this.size -= end + 4;
      }
      if (this.size < this.length) break;
      const buffer = this.joined();
      messages.push(buffer.subarray(0, this.length).toString("utf8"));
      this.chunks = [buffer.subarray(this.length)];
      this.size -= this.length;
      this.length = undefined;
    }
    return messages;
  }

  /** The chunks as one buffer, which becomes their only chunk. */
  private joined() {
    const buffer =
      this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks, this.size);
    this.chunks = [buffer];
    return buffer;
  }

  static frame(text: string) {
    return Buffer.from(`Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
  }
}

/** The root of the editor, without its last slash: as an address, and as a path (`/projet`). */
const ROOT = {
  address: VIRTUAL_ROOT.slice(0, -1),
  path: new URL(VIRTUAL_ROOT).pathname.slice(0, -1),
};

/** A text as a regular expression that matches it alone. */
const literal = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/**
 * The names of the folder of a branch, as the editor and the server write them. The server
 * names it by its address, and by its bare path in some texts (`File '/…/src/a.ts' is not a
 * module.`): either one becomes the root of the editor, as an address (`file:///projet`) or as a
 * path (`/projet`). A path that only starts like it (`…/work/main-2` beside `…/work/main`)
 * becomes `/projet-2`: a wrong name, but never a path of this machine.
 *
 * A folder that names a drive is one of Windows wherever this runs, so that the forms of both
 * systems are computed, and tested, on any machine. A server on Windows may write a drive in
 * lower case, its colon encoded, and a path with either separator and in any case: its file
 * system ignores case.
 */
export function rewriter(folder: string) {
  const windows = !folder.startsWith("/") && win32.isAbsolute(folder);
  const address = pathToFileURL(folder, { windows }).href.replace(/\/$/, "");
  const real = `${address}/`;
  // Both as the text of a JSON string, which is what the rewriter reads.
  const inJson = (text: string) => literal(JSON.stringify(text).slice(1, -1));
  const forms = windows
    ? {
        address: inJson(address).replace(/^(file:\/\/\/[A-Za-z]):/, "$1(?::|%3A)"),
        path: folder
          .split(/[\\/]/)
          .map(inJson)
          .join(String.raw`(?:/|\\\\)`),
      }
    : { address: inJson(address), path: inJson(folder) };
  // The address first: on Linux, the path is a part of it.
  const names = new RegExp(`(${forms.address})|${forms.path}`, windows ? "gi" : "g");
  return {
    real,
    toServer: (text: string) => text.replaceAll(VIRTUAL_ROOT, real),
    toClient: (text: string) =>
      text.replace(names, (_, byAddress?: string) => (byAddress ? ROOT.address : ROOT.path)),
  };
}

/**
 * What the server logs is its own business, as its error output is: the editor reads none of
 * it. TypeScript on Linux logs every folder from the branch's up to `/`, the workspace and the
 * project's id among them, which no renaming of the branch's folder would hide.
 */
const LOGS = ["window/logMessage", "$/logTrace"];

function isLog(message: string) {
  // Only a message that names a log is read: an answer may be megabytes long.
  if (!LOGS.some((method) => message.includes(`"${method}"`))) return false;
  try {
    const method = (JSON.parse(message) as { method?: unknown } | null)?.method;
    return typeof method === "string" && LOGS.includes(method);
  } catch {
    return false;
  }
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
 * server's standard input and come back from its output, the names of files turned on the way
 * and its logs kept. It stops with the channel, and the channel closes when it stops, says
 * nothing for IDLE_MS or writes what Framing cannot read.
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
    if (!open) return;
    touch();
    let messages: string[];
    try {
      messages = framing.push(chunk);
    } catch {
      // An output it cannot read: nothing after it can be read either.
      close(CLOSE.failed, "unreadable");
      return;
    }
    for (const message of messages) {
      if (!isLog(message)) channel.send(names.toClient(message));
    }
  });
  // What it says on its error output is its own business: never sent to the editor.
  server.stderr?.resume();
  server.stdin?.on("error", () => {});
  server.once("error", () => close(CLOSE.failed, "failed"));
  server.once("exit", () => close(CLOSE.failed, "exited"));
}
