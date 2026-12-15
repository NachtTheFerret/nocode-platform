import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Service } from "#src/config";
import { listening, run, runOrFail, waitFor } from "#src/run";
import { nextDelay, stopInOrder, Supervised, type Timing } from "#src/supervise";

const quick: Timing = { first: 20, max: 80, stable: 5_000 };

/**
 * The end of a script whose signal handlers are in place: it says so in the file `ready`, then keeps
 * running. Node may take a second to start on a busy machine, and a signal that comes before stops it.
 */
const keepRunning = (ready: string) =>
  `require("fs").writeFileSync(${JSON.stringify(ready)}, ""); setInterval(() => {}, 1000);`;
const isReady = (ready: string) => vi.waitFor(() => access(ready), { timeout: 10_000 });

/** A service that is Node running `script`. */
function node(name: string, script: string): Service {
  return {
    name,
    command: process.execPath,
    args: ["-e", script],
    cwd: process.cwd(),
    env: { PATH: process.env.PATH ?? "" },
  };
}

describe("nextDelay", () => {
  it("doubles the wait of each stop in a row, up to the longest", () => {
    const timing = { first: 1_000, max: 30_000, stable: 60_000 };
    let delay = 0;
    const waits = [];
    for (let stop = 0; stop < 7; stop += 1) {
      delay = nextDelay(delay, 100, timing);
      waits.push(delay);
    }
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
  });

  it("waits the first time again after a service ran long enough", () => {
    expect(nextDelay(30_000, 60_000)).toBe(1_000);
  });
});

describe("Supervised", () => {
  let dir: string;
  const logs: string[] = [];
  const log = (message: string) => logs.push(message);
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "supervisor-"));
    logs.length = 0;
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("starts again a service that stops", async () => {
    const service = new Supervised(node("crash", "process.exit(3)"), log, quick);
    service.start();
    await vi.waitFor(() => expect(service.starts).toBeGreaterThanOrEqual(3), { timeout: 5_000 });
    await service.stop(1_000);
    expect(logs[0]).toBe("crash stopped (exit code 3): starting again in 0.02 s");
  });

  it("starts again a service that cannot start, without stopping the others", async () => {
    const missing = new Supervised(
      { ...node("missing", ""), command: join(dir, "not-a-program") },
      log,
      quick,
    );
    missing.start();
    await vi.waitFor(() => expect(missing.starts).toBeGreaterThanOrEqual(2), { timeout: 5_000 });
    await missing.stop(1_000);
    expect(logs.some((line) => line.startsWith("missing stopped ("))).toBe(true);
  });

  it("stops a service for good: no start after its stop", async () => {
    const marker = join(dir, "stopped");
    const ready = join(dir, "ready");
    const service = new Supervised(
      node(
        "server",
        `process.on("SIGTERM", () => { require("fs").writeFileSync(${JSON.stringify(marker)}, "yes"); process.exit(0); }); ${keepRunning(ready)}`,
      ),
      log,
      quick,
    );
    service.start();
    await isReady(ready);
    expect(service.running).toBe(true);
    await service.stop(5_000);
    expect(service.running).toBe(false);
    if (process.platform !== "win32") expect(await readFile(marker, "utf8")).toBe("yes");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(service.starts).toBe(1);
    expect(logs).toContain("server stopped");
  }, 15_000);

  it.skipIf(process.platform === "win32")(
    "kills a service that does not stop in time",
    async () => {
      const ready = join(dir, "ready");
      const service = new Supervised(
        node("stubborn", `process.on("SIGTERM", () => {}); ${keepRunning(ready)}`),
        log,
        quick,
      );
      service.start();
      await isReady(ready);
      await service.stop(200);
      expect(service.running).toBe(false);
      expect(logs).toContain("stubborn did not stop within 0.2 s: killed");
    },
    15_000,
  );

  it("stops the groups one after the other", async () => {
    const order: string[] = [];
    const fake = (name: string) =>
      ({
        stop: async () => {
          order.push(`${name}:start`);
          await new Promise((resolve) => setTimeout(resolve, 20));
          order.push(`${name}:end`);
        },
      }) as unknown as Supervised;
    await stopInOrder([[fake("caddy"), fake("api")], [fake("postgres")]], 1_000);
    expect(order.indexOf("postgres:start")).toBeGreaterThan(order.indexOf("caddy:end"));
    expect(order.indexOf("postgres:start")).toBeGreaterThan(order.indexOf("api:end"));
    // Side by side within a group.
    expect(order.indexOf("api:start")).toBeLessThan(order.indexOf("caddy:end"));
  });
});

describe("run", () => {
  it("gives a command its input, and keeps what it wrote", async () => {
    const script = `process.stdin.on("data", (d) => process.stdout.write(String(d).toUpperCase()))`;
    const result = await run(process.execPath, ["-e", script], {
      cwd: process.cwd(),
      env: { PATH: process.env.PATH ?? "" },
      input: "secret on stdin",
    });
    expect(result).toEqual({ code: 0, output: "SECRET ON STDIN" });
  });

  it("fails with what the command wrote when it does not end with 0", async () => {
    await expect(
      runOrFail(process.execPath, ["-e", `console.error("no role"); process.exit(2)`], {
        cwd: process.cwd(),
        env: {},
      }),
    ).rejects.toThrow(/failed \(2\):\nno role/);
  });

  it("tells a port that listens from one that does not, and waits for it", async () => {
    const { createServer } = await import("node:net");
    const server = createServer().listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as { port: number };
    expect(await listening(port)).toBe(true);
    await new Promise((resolve) => server.close(resolve));
    expect(await listening(port)).toBe(false);
    await expect(
      waitFor("Nothing", async () => false, { timeoutMs: 50, intervalMs: 10 }),
    ).rejects.toThrow("Nothing is not ready after 0.05 s");
  });
});
