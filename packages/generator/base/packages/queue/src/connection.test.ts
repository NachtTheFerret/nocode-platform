import { describe, expect, it } from "vitest";

import { closeConnection, createConnection, pingConnection } from "./connection";
import { queueEnv } from "./env";

// The bot cannot start without Discord in tests: its health check and shutdown rely on these.
describe("a connection to a Valkey that does not answer", () => {
  it("fails a health ping at once and closes without waiting", async () => {
    const connection = createConnection("redis://127.0.0.1:1");
    await expect(pingConnection(connection)).rejects.toThrow(/Valkey connection/);
    await closeConnection(connection);
  }, 1000);
});

describe("a connection to a Valkey that answers", () => {
  it("pings, then quits once the commands sent have their answer", async () => {
    const connection = createConnection(queueEnv().VALKEY_URL);
    await new Promise((resolve) => connection.once("ready", resolve));
    await pingConnection(connection);
    const pending = connection.ping();
    const ended = new Promise((resolve) => connection.once("end", resolve));
    await closeConnection(connection);
    // Dropping the connection instead would fail it.
    await expect(pending).resolves.toBe("PONG");
    await ended;
  });
});
