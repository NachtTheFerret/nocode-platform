import { type Job, Queue, UnrecoverableError, Worker } from "bullmq";
import type { Redis } from "ioredis";
import type { z } from "zod";

import { assertConnected } from "./connection";
import { valkeyPrefix } from "./env";

/**
 * A passing failure (the database restarting) does not lose a job: five attempts over about
 * fifteen seconds. A done job is forgotten; a failed one stays a week, for inspection.
 */
/** The prefix of VALKEY_PREFIX for the queues and workers, BullMQ's own (`bull`) without it. */
function prefixed() {
  const prefix = valkeyPrefix();
  return prefix ? { prefix } : {};
}

const JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: "exponential", delay: 1000 },
  removeOnComplete: true,
  removeOnFail: { age: 7 * 24 * 60 * 60 },
} as const;

/**
 * A kind of job: its name, which is that of its queue too, as a worker takes every job of its
 * queue, and the schema of its data. The data is checked when the job is added, and again when
 * a worker takes it, as it comes from outside the process.
 */
export function defineJob<Schema extends z.ZodType>(name: string, schema: Schema) {
  // What a producer gives: the input of the schema; what the worker gets: its output.
  type Payload = z.input<Schema>;
  type Data = z.output<Schema>;
  // As a Job type, so that BullMQ can tell the names of the jobs from a data type yet unknown.
  type DataJob = Job<Payload, void, string>;

  return {
    /** The queue of this kind of job, and how to add one to it. */
    createQueue(connection: Redis) {
      const queue = new Queue<DataJob>(name, {
        connection,
        ...prefixed(),
        defaultJobOptions: JOB_OPTIONS,
      });
      return {
        queue,
        /** Fails at once while Valkey is unreachable, so that the caller can tell. */
        async add(data: Payload) {
          // Valkey keeps the data as the schema made it, in JSON: unknown keys out, defaults
          // set once for every attempt. The worker parses it again, so the schema must give it
          // back as it is: a z.date(), whose Date becomes a string, or a transform that changes
          // the value again (cents of cents) fails here.
          const payload = JSON.stringify(schema.parse(data));
          if (JSON.stringify(schema.parse(JSON.parse(payload))) !== payload) {
            throw new Error(`The schema of ${name} changes its own output: the worker would too`);
          }
          assertConnected(connection);
          return queue.add(name, JSON.parse(payload) as Payload);
        },
      };
    },

    createWorker(
      connection: Redis,
      handle: (data: Data) => Promise<unknown>,
      options: { concurrency?: number } = {},
    ) {
      return new Worker<Payload>(
        name,
        async (job) => {
          const parsed = schema.safeParse(job.data);
          if (!parsed.success) {
            // No attempt would read it better.
            throw new UnrecoverableError(parsed.error.message);
          }
          await handle(parsed.data);
        },
        { connection, ...prefixed(), ...options },
      );
    },
  };
}
