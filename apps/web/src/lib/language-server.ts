import { env } from "#src/env";
import { OpenFiles } from "#src/lib/open-files";

/**
 * The root the editor names the files of a branch by: the executor turns it into the folder of
 * the branch, and back. `file:///projet/apps/api/src/main.ts` is apps/api/src/main.ts. The
 * executor's VIRTUAL_ROOT, in apps/executor/src/language-server.ts, whose test pins it.
 */
export const ROOT = "file:///projet/";

/** Where the language server of a branch is: a WebSocket of the API (ADR 0019). */
export function languageServerUrl(projectId: string, branch: string) {
  const base = new URL(env.VITE_API_URL.replace(/\/*$/, "/"), window.location.href);
  base.protocol = base.protocol === "https:" ? "wss:" : "ws:";
  const url = new URL(`projects/${projectId}/repository/lsp`, base);
  url.searchParams.set("branch", branch);
  return url.toString();
}

/**
 * What the console says of the language server: starting, ready, or why it is not there. The
 * closes of the executor (4400 to 4500) and of the API (4404, 4503) are told apart.
 */
export type LanguageServerStatus =
  | "connecting"
  | "ready"
  | "not-installed"
  | "busy"
  | "unavailable"
  | "closed";

/**
 * The closes of the executor the console tells apart: those of its CLOSE, in
 * apps/executor/src/language-server.ts, whose test pins the numbers.
 */
const EXECUTOR_CLOSE = { idle: 4408, notInstalled: 4409, busy: 4429 } as const;

export function statusOfClose(code: number): LanguageServerStatus {
  switch (code) {
    case EXECUTOR_CLOSE.notInstalled:
      return "not-installed";
    case EXECUTOR_CLOSE.busy:
      return "busy";
    case 1000:
    case EXECUTOR_CLOSE.idle:
      return "closed";
    default:
      return "unavailable";
  }
}

/** The longest an answer may take: a completion that comes later is no longer wanted. */
const TIMEOUT_MS = 15_000;

type Message = {
  jsonrpc: "2.0";
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
};

/**
 * A client of the language server protocol over a WebSocket: requests answered by id, the
 * requests of the server answered as an editor without workspace settings does. It initializes
 * itself, and says its status to whoever listens.
 */
export class LanguageServerClient {
  private readonly socket: WebSocket;
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: number }
  >();
  private readonly listeners = new Set<(status: LanguageServerStatus) => void>();
  private next = 0;
  status: LanguageServerStatus = "connecting";
  /** Resolved once `initialize` is answered; rejected when the server is not there. */
  readonly ready: Promise<void>;
  /** What it reads as the console has it: the file shown, and the drafts of the others. */
  readonly files = new OpenFiles((method, params) => this.notify(method, params));

  constructor(url: string, createSocket: (url: string) => WebSocket = (to) => new WebSocket(to)) {
    this.socket = createSocket(url);
    this.ready = new Promise((resolve, reject) => {
      this.socket.addEventListener("open", () => {
        this.request("initialize", {
          processId: null,
          rootUri: ROOT,
          workspaceFolders: [{ uri: ROOT, name: "projet" }],
          clientInfo: { name: "Outil no-code" },
          capabilities: {
            general: { positionEncodings: ["utf-16"] },
            textDocument: {
              synchronization: { didSave: false },
              completion: {
                completionItem: { snippetSupport: false, documentationFormat: ["plaintext"] },
              },
              hover: { contentFormat: ["markdown", "plaintext"] },
              // Tagged unused (1) or deprecated (2), the editor greys or strikes the code through.
              // TypeScript 7 sends the tags only to a client that declares them here.
              diagnostic: { dynamicRegistration: false, tagSupport: { valueSet: [1, 2] } },
            },
            workspace: { configuration: true, workspaceFolders: true },
          },
        }).then(
          () => {
            this.notify("initialized", {});
            this.files.start();
            this.setStatus("ready");
            resolve();
          },
          (error: Error) => reject(error),
        );
      });
      this.socket.addEventListener("close", (event) => {
        this.setStatus(statusOfClose(event.code));
        reject(new Error(`The language server closed (${event.code})`));
        for (const [, call] of this.pending) {
          window.clearTimeout(call.timer);
          call.reject(new Error("The language server closed"));
        }
        this.pending.clear();
      });
    });
    // Nobody may wait for it: a closed server is said by the status.
    this.ready.catch(() => {});
    this.socket.addEventListener("message", (event) => {
      if (typeof event.data === "string") this.receive(JSON.parse(event.data) as Message);
    });
  }

  private setStatus(status: LanguageServerStatus) {
    if (this.status === status) return;
    // A server that never got ready, then closed, was not there: its first reason stays.
    if (this.status !== "connecting" && this.status !== "ready" && status === "closed") return;
    this.status = status;
    for (const listener of this.listeners) listener(status);
  }

  /** Listens to its status; the function returned stops listening. */
  subscribe(listener: (status: LanguageServerStatus) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private send(message: Message) {
    if (this.socket.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  /**
   * Asks the server. An abort of `signal` gives the question up: rejected at once with the
   * signal's reason, and the server told to stop working on it.
   */
  request<T>(method: string, params: unknown, signal?: AbortSignal): Promise<T> {
    // Given up before it was asked: the server never hears of it.
    if (signal?.aborted) return Promise.reject(signal.reason);
    this.next += 1;
    const id = this.next;
    return new Promise<T>((resolve, reject) => {
      if (!this.send({ jsonrpc: "2.0", id, method, params })) {
        reject(new Error("The language server is not connected"));
        return;
      }
      const onAbort = () => {
        // Already answered, timed out or closed: nothing left to give up.
        if (!this.pending.delete(id)) return;
        window.clearTimeout(timer);
        // Its late answer, a -32800 or a result that crossed this, finds nothing pending.
        this.notify("$/cancelRequest", { id });
        reject(signal?.reason);
      };
      // However the question ends (answered, timed out, closed), its signal no longer reaches it.
      const call = {
        resolve: (value: unknown) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(value as T);
        },
        reject: (error: Error) => {
          signal?.removeEventListener("abort", onAbort);
          reject(error);
        },
      };
      const timer = window.setTimeout(() => {
        this.pending.delete(id);
        call.reject(new Error(`No answer to ${method}`));
      }, TIMEOUT_MS);
      this.pending.set(id, { ...call, timer });
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  notify(method: string, params: unknown) {
    this.send({ jsonrpc: "2.0", method, params });
  }

  private receive(message: Message) {
    if (message.method === undefined && typeof message.id === "number") {
      const call = this.pending.get(message.id);
      if (!call) return;
      this.pending.delete(message.id);
      window.clearTimeout(call.timer);
      if (message.error) call.reject(new Error(message.error.message));
      else call.resolve(message.result);
      return;
    }
    if (message.method !== undefined && message.id !== undefined) {
      // What the server asks of the editor: no settings of its own, nothing else to give.
      const items = (message.params as { items?: unknown[] } | undefined)?.items;
      this.send({
        jsonrpc: "2.0",
        id: message.id,
        result: message.method === "workspace/configuration" ? (items ?? []).map(() => null) : null,
      });
    }
  }

  close() {
    if (this.socket.readyState === WebSocket.OPEN) {
      this.request("shutdown", null)
        .catch(() => {})
        .finally(() => {
          this.notify("exit", null);
          this.socket.close(1000);
        });
    } else {
      this.socket.close(1000);
    }
  }
}
