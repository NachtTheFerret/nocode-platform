import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import { type RawData, type WebSocket, WebSocketServer } from "ws";

import { type AppEnv, ENV } from "#src/env";
import {
  type Channel,
  CLOSE,
  LanguageServerRefusal,
  link,
  MAX_MESSAGE,
} from "#src/language-server";
import { hasSecret } from "#src/secret";
import { WorkspacesService } from "#src/workspaces.service";

/** The path of the language server of a branch: `/v1/projects/<id>/lsp?branch=<name>`. */
const PATH = /^\/v1\/projects\/([^/]+)\/lsp$/;

/** A message of a WebSocket as text: one buffer, a list of them, or an ArrayBuffer. */
export function textOf(data: RawData) {
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  return Array.isArray(data)
    ? Buffer.concat(data).toString("utf8")
    : Buffer.from(data).toString("utf8");
}

/**
 * A WebSocket as a channel. The messages that arrive while the server starts wait for it: the
 * editor sends `initialize` as soon as it is connected.
 */
function channelOf(socket: WebSocket): Channel {
  const waiting: string[] = [];
  let listener: ((text: string) => void) | undefined;
  socket.on("message", (data, binary) => {
    if (binary) return;
    const text = textOf(data);
    if (listener) listener(text);
    else waiting.push(text);
  });
  return {
    send: (text) => {
      if (socket.readyState === socket.OPEN) socket.send(text);
    },
    close: (code, reason) => {
      if (socket.readyState === socket.OPEN) socket.close(code, reason);
    },
    onMessage: (next) => {
      listener = next;
      for (const text of waiting.splice(0)) next(text);
    },
    onClose: (next) => {
      socket.once("close", next);
    },
  };
}

/**
 * The language server of the editor over a WebSocket, which only the API opens, with the secret
 * as a bearer token. Each connection is a TypeScript of its own, in the folder of its branch.
 */
@Injectable()
export class LanguageServerGateway implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(LanguageServerGateway.name);
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });

  constructor(
    @Inject(HttpAdapterHost) private readonly adapter: HttpAdapterHost,
    @Inject(ENV) private readonly env: AppEnv,
    @Inject(WorkspacesService) private readonly workspaces: WorkspacesService,
  ) {}

  onApplicationBootstrap() {
    const server = this.adapter.httpAdapter.getHttpServer() as {
      on(
        event: "upgrade",
        listener: (request: IncomingMessage, socket: Duplex, head: Buffer) => void,
      ): void;
    };
    server.on("upgrade", (request, socket, head) => {
      const url = new URL(request.url ?? "/", "http://executor");
      const match = PATH.exec(url.pathname);
      if (!match) {
        socket.destroy();
        return;
      }
      this.sockets.handleUpgrade(request, socket, head, (ws) => {
        // A frame ws refuses (bad UTF-8, too large) is an error event: ws closes the socket
        // itself, and without a listener the error would stop the executor. The upgrade
        // completes before the secret is checked, so anyone who reaches the port may send one.
        ws.on("error", () => {});
        const channel = channelOf(ws);
        void this.serve(ws, channel, request, match[1]!, url.searchParams.get("branch") ?? "");
      });
    });
  }

  private async serve(
    ws: WebSocket,
    channel: Channel,
    request: IncomingMessage,
    projectId: string,
    branch: string,
  ) {
    if (!hasSecret(request.headers.authorization, this.env.EXECUTOR_SECRET)) {
      ws.close(CLOSE.unauthorized, "unauthorized");
      return;
    }
    try {
      const { server, folder } = await this.workspaces.startLanguageServer(projectId, branch);
      if (ws.readyState !== ws.OPEN) {
        server.kill();
        return;
      }
      link(server, channel, folder);
    } catch (error) {
      if (error instanceof LanguageServerRefusal) {
        ws.close(error.code, error.reason);
        return;
      }
      this.logger.error(error);
      ws.close(CLOSE.failed, "failed");
    }
  }

  onApplicationShutdown() {
    for (const client of this.sockets.clients) client.terminate();
    this.sockets.close();
  }
}
