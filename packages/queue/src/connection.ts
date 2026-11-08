import { Redis } from "ioredis";

/** Where a connection reports Valkey going and coming back; Nest's Logger is one. */
export interface ConnectionLogger {
  warn(context: object, message: string): void;
  log(message: string): void;
}

/** BullMQ workers block on their connection, so commands must not be retried. */
export function createConnection(url: string, logger?: ConnectionLogger) {
  const connection = new Redis(url, { maxRetriesPerRequest: null });
  // Without a listener, ioredis writes each failed reconnection to stderr, out of the logs. One
  // line when Valkey goes, one when it is back: not one every 5 s in between.
  let down = false;
  connection.on("error", (error) => {
    if (!down) {
      down = true;
      logger?.warn({ err: error }, "Valkey cannot be reached");
    }
  });
  connection.on("ready", () => {
    if (down) {
      down = false;
      logger?.log("Valkey is back");
    }
  });
  return connection;
}

// Without retries, a command sent while Valkey is unreachable waits for a reconnection that
// may never come. Health checks, job producers and shutdown must not wait like that: they
// treat a connection that is not ready as down, the first one at startup included.

function isConnected(connection: Redis) {
  return connection.status === "ready";
}

/** Fails at once while Valkey is unreachable, where a command would wait. */
export function assertConnected(connection: Redis) {
  if (!isConnected(connection)) {
    throw new Error(`Valkey connection ${connection.status}`);
  }
}

/** For health checks. */
export async function pingConnection(connection: Redis) {
  assertConnected(connection);
  await connection.ping();
}

/** Quits cleanly when Valkey answers; otherwise drops the connection, so the process can stop. */
export async function closeConnection(connection: Redis) {
  if (isConnected(connection)) {
    await connection.quit();
  } else {
    connection.disconnect();
  }
}
