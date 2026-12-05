import { afterAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createConnection } from "./connection";
import { queueEnv } from "./env";
import { defineJob } from "./jobs";

const connection = createConnection(queueEnv().VALKEY_URL);

const greetSchema = z.object({ name: z.string().trim().min(1) });
type Greet = z.output<typeof greetSchema>;
// A queue of its own: another run of the tests, at the same time, has another.
const name = `tests-greet-${crypto.randomUUID()}`;
const greet = defineJob(name, greetSchema);
const greets = greet.createQueue(connection);

afterAll(async () => {
  await greets.queue.obliterate({ force: true });
  await greets.queue.close();
  connection.disconnect();
});

describe("a job", () => {
  it("rejects data that does not match its schema", async () => {
    await expect(greets.add({ name: "   " })).rejects.toThrow(z.ZodError);
  });

  it("checks the data as Valkey keeps it: a schema that JSON cannot carry is refused at once", async () => {
    const at = defineJob(`tests-at-${crypto.randomUUID()}`, z.object({ at: z.date() }));
    const ats = at.createQueue(connection);
    try {
      // The Date comes back from JSON as a string, which z.date() refuses.
      await expect(ats.add({ at: new Date() })).rejects.toThrow(
        expect.objectContaining({
          name: "ZodError",
          issues: [expect.objectContaining({ path: ["at"], expected: "date" })],
        }),
      );
    } finally {
      await ats.queue.obliterate({ force: true });
      await ats.queue.close();
    }
  });

  // The worker parses what Valkey keeps: it would fail, or count the cents of cents.
  it.each([
    // Parsed again, 42 is no string: its own schema refuses it.
    ["to another type", z.string().transform(Number), "42", z.ZodError],
    [
      "of the value",
      z.number().transform((euros) => Math.round(euros * 100)),
      12.5,
      "changes its own output: the worker would too",
    ],
  ])("refuses at once a transform %s", async (_kind, schema, data, refusal) => {
    const job = defineJob(`tests-transform-${crypto.randomUUID()}`, schema as z.ZodType);
    const jobs = job.createQueue(connection);
    try {
      await expect(jobs.add(data)).rejects.toThrow(refusal);
    } finally {
      await jobs.queue.obliterate({ force: true });
      await jobs.queue.close();
    }
  });

  it("keeps the data as the schema made it: unknown keys out, defaults the same at each attempt", async () => {
    const invite = defineJob(
      `tests-invite-${crypto.randomUUID()}`,
      z.object({ email: z.email(), id: z.uuid().default(() => crypto.randomUUID()) }),
    );
    const invites = invite.createQueue(connection);
    try {
      const user = { email: "ada@example.com", password: "hunter2" };
      const job = await invites.add(user);
      expect(Object.keys(job.data)).toEqual(["email", "id"]);
    } finally {
      await invites.queue.obliterate({ force: true });
      await invites.queue.close();
    }
  });

  it("delivers the parsed data to the worker, whoever added it", async () => {
    const received = Promise.withResolvers<Greet>();
    const worker = greet.createWorker(connection, async (data) => received.resolve(data));
    try {
      // Added as by another process, unchecked.
      await greets.queue.add(name, { name: "  Ada  " });
      await expect(received.promise).resolves.toEqual({ name: "Ada" });
    } finally {
      await worker.close();
    }
  });
});

describe("a job, when it fails or ends", () => {
  it("fails at once when the worker cannot read its data: no attempt would", async () => {
    const worker = greet.createWorker(connection, async () => {});
    try {
      const failed = new Promise((resolve) => worker.once("failed", resolve));
      // Added as by a producer with another schema, unchecked.
      const job = await greets.queue.add(name, { name: "   " });
      await failed;
      expect(await job.getState()).toBe("failed");
    } finally {
      await worker.close();
    }
  });

  it("is tried again after a passing failure", async () => {
    const received = Promise.withResolvers<Greet>();
    let attempts = 0;
    const worker = greet.createWorker(connection, async (data) => {
      attempts++;
      if (attempts === 1) {
        throw new Error("database restarting");
      }
      received.resolve(data);
    });
    try {
      await greets.add({ name: "retried" });
      await expect(received.promise).resolves.toEqual({ name: "retried" });
      expect(attempts).toBe(2);
    } finally {
      await worker.close();
    }
  }, 5000);

  it("is forgotten once done, so that Valkey does not fill up", async () => {
    const worker = greet.createWorker(connection, async () => {});
    try {
      const completed = new Promise((resolve) => worker.once("completed", resolve));
      const job = await greets.add({ name: "done" });
      await completed;
      expect(await greets.queue.getJob(job.id!)).toBeUndefined();
    } finally {
      await worker.close();
    }
  });
});

describe("a job, while Valkey does not answer", () => {
  it("is refused at once, where it would wait for Valkey", async () => {
    const down = createConnection("redis://127.0.0.1:1");
    const downGreets = greet.createQueue(down);
    downGreets.queue.on("error", () => {});
    await expect(downGreets.add({ name: "Ada" })).rejects.toThrow(/Valkey connection/);
    await downGreets.queue.close();
    down.disconnect();
  }, 1000);
});

describe("the prefix of the keys", () => {
  it("puts every key of a queue under VALKEY_PREFIX, so that an ACL keeps a project to its own", async () => {
    const prefix = `tests-${crypto.randomUUID().slice(0, 8)}`;
    vi.stubEnv("VALKEY_PREFIX", prefix);
    const job = defineJob(`tests-prefixed-${crypto.randomUUID()}`, greetSchema);
    const jobs = job.createQueue(connection);
    try {
      await jobs.add({ name: "Ada" });
      const keys = await connection.keys(`*${jobs.queue.name}*`);
      expect(keys.length).toBeGreaterThan(0);
      expect(keys.every((key) => key.startsWith(`${prefix}:`))).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      await jobs.queue.obliterate({ force: true });
      await jobs.queue.close();
    }
  });

  it("refuses a prefix that is not a plain name", async () => {
    vi.stubEnv("VALKEY_PREFIX", "a b:*");
    try {
      expect(() => defineJob("tests-bad-prefix", greetSchema).createQueue(connection)).toThrow(
        "Invalid environment variables",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
