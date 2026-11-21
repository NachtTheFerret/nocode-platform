import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import { type RawData, WebSocket, WebSocketServer } from "ws";

import { type ApiEnv, ENV } from "#src/env";
import { isAllowedHost } from "#src/host-check";
import { RepositoryService } from "#src/projects/repository.service";

/** The path of the language server of a branch: `/projects/<id>/repository/lsp?branch=<name>`. */
const PATH = /^\/projects\/([0-9a-f-]{36})\/repository\/lsp$/;

/** The largest message of the editor: a file of the editor is 2 MB at most. */
const MAX_MESSAGE = 16 * 1024 * 1024;

/** The closes the editor reads, besides those of the executor (4400 to 4500). */
const RELAY_CLOSE = { noRepository: 4404, unavailable: 4503 } as const;

function textOf(data: RawData) {
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  return Array.isArray(data)
    ? Buffer.concat(data).toString("utf8")
    : Buffer.from(data).toString("utf8");
}

/**
 * Whether a page of this site opened the connection: a browser always says the origin of the
 * page, which a page of another site cannot hide. Its host must be the one asked.
 */
function sameOrigin(request: IncomingMessage) {
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host.toLowerCase() === (request.headers.host ?? "").toLowerCase();
  } catch {
    return false;
  }
}

function refuse(socket: Duplex, status: number, title: string) {
  socket.end(`HTTP/1.1 ${status} ${title}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/**
 * The language server of the editor (ADR 0019): a WebSocket the console opens, relayed to the
 * executor with the secret, which the console never sees. The executor runs the project's own
 * TypeScript in the folder of the branch; its closes reach the console as they are.
 */
@Injectable()
export class LanguageServerRelay implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });

  constructor(
    @Inject(HttpAdapterHost) private readonly adapter: HttpAdapterHost,
    @Inject(ENV) private readonly env: ApiEnv,
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
  ) {}

  onApplicationBootstrap() {
    const server = this.adapter.httpAdapter.getHttpServer() as {
      on(
        event: "upgrade",
        listener: (request: IncomingMessage, socket: Duplex, head: Buffer) => void,
      ): void;
    };
    server.on("upgrade", (request, socket, head) => {
      const url = new URL(request.url ?? "/", "http://api");
      const match = PATH.exec(url.pathname);
      if (!match) {
        refuse(socket, 404, "Not Found");
        return;
      }
      // As every request: under a name of this API (DNS rebinding), from a page of this site.
      if (!isAllowedHost(request.headers.host, this.env.ALLOWED_HOSTS) || !sameOrigin(request)) {
        refuse(socket, 403, "Forbidden");
        return;
      }
      this.sockets.handleUpgrade(request, socket, head, (ws) =>
        this.relay(ws, match[1]!, url.searchParams.get("branch") ?? ""),
      );
    });
  }

  private relay(client: WebSocket, projectId: string, branch: string) {
    // What the console sends while the executor is being reached waits for it.
    const waiting: string[] = [];
    let upstream: WebSocket | undefined;
    const close = (code: number, reason: string) => {
      if (client.readyState === client.OPEN) client.close(code, reason);
    };
    client.on("message", (data, binary) => {
      if (binary) return;
      if (upstream && upstream.readyState === WebSocket.OPEN) upstream.send(textOf(data));
      else waiting.push(textOf(data));
    });
    client.once("close", () => upstream?.terminate());
    // A frame ws refuses (too large, text that is not UTF-8, against the protocol): ws has sent
    // its close (1009, 1007, 1002) already. Without a listener, its error would bring the API down.
    client.on("error", () => upstream?.terminate());

    void (async () => {
      try {
        await this.repositories.existing(projectId);
      } catch {
        close(RELAY_CLOSE.noRepository, "no_repository");
        return;
      }
      if (this.env.EXECUTOR_SECRET === undefined || client.readyState !== client.OPEN) {
        close(RELAY_CLOSE.unavailable, "executor_unavailable");
        return;
      }
      const base = new URL(this.env.EXECUTOR_URL);
      base.protocol = base.protocol === "https:" ? "wss:" : "ws:";
      const target = new URL(`v1/projects/${projectId}/lsp`, `${base.href.replace(/\/*$/, "")}/`);
      target.searchParams.set("branch", branch);
      const executor = new WebSocket(target, {
        headers: { authorization: `Bearer ${this.env.EXECUTOR_SECRET}` },
        maxPayload: MAX_MESSAGE,
      });
      upstream = executor;
      executor.on("open", () => {
        for (const text of waiting.splice(0)) executor.send(text);
      });
      executor.on("message", (data) => {
        if (client.readyState === client.OPEN) client.send(textOf(data));
      });
      executor.on("error", () => close(RELAY_CLOSE.unavailable, "executor_unavailable"));
      executor.on("close", (code, reason) => {
        // A close of the executor's own (4400 to 4999) reaches the console as it is.
        if (code >= 4000 && code <= 4999) close(code, reason.toString());
        else close(RELAY_CLOSE.unavailable, "executor_unavailable");
      });
    })();
  }

  onApplicationShutdown() {
    for (const client of this.sockets.clients) client.terminate();
    this.sockets.close();
  }
}
