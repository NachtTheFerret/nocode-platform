import { Logger } from "@nestjs/common";
import { HealthIndicatorService } from "@nestjs/terminus";
import { type Client, Collection, Status } from "discord.js";
import { describe, expect, it, vi } from "vitest";

import { HealthController, isConnected } from "#src/health.controller";

function client(...statuses: Status[]) {
  const shards = new Collection(statuses.map((status, id) => [id, { status }]));
  return { ws: { shards }, isReady: () => true } as unknown as Client;
}

describe("the Discord health check", () => {
  // isReady() stays true once the first connection was made.
  it("follows the shards of the gateway, not the first connection", () => {
    expect(isConnected(client(Status.Ready))).toBe(true);
    expect(isConnected(client(Status.Ready, Status.Reconnecting))).toBe(false);
    expect(isConnected(client(Status.Disconnected))).toBe(false);
    expect(isConnected(client())).toBe(false);
  });

  // Terminus logs nothing, and the access log leaves /health out.
  it("logs a gateway down, which /health only names", async () => {
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    const health = {
      check: (checks: (() => unknown)[]) => Promise.all(checks.map((check) => check())),
    };
    // Postgres and Valkey up.
    const up = { execute: async () => {}, status: "ready", ping: async () => "PONG" };
    const controller = new HealthController(
      health as never,
      new HealthIndicatorService(),
      client(Status.Disconnected),
      up as never,
      up as never,
    );
    await controller.checkHealth();
    expect(error).toHaveBeenCalledExactlyOnceWith(expect.anything(), "discord is down");
  });
});
