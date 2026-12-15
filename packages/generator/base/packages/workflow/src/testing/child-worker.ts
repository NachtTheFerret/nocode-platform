import { createConnection } from "@repo/queue";
import { drizzle } from "drizzle-orm/node-postgres";

import { createEngine } from "../engine";
import { FaultPlan, type FaultPoint } from "../faults";
import { childWorkflows, TEST_CLOCK, TIMINGS } from "./fixtures";

// A launch that is killed never kills its workers: they would take the runs of the next one.
process.once("disconnect", () => process.exit(1));

/** What the test that spawns this worker asks of it. */
export interface ChildWorkerConfig {
  workerId: string;
  /** Where the worker stops and stays, until the test kills it. */
  hang?: { point: FaultPoint; stepKey?: string };
}

export type ChildWorkerMessage = { type: "ready" } | { type: "hanging" };

function send(message: ChildWorkerMessage) {
  process.send?.(message);
}

const config = JSON.parse(process.env.WF_ROBUSTNESS_WORKER ?? "{}") as ChildWorkerConfig;

const faults = new FaultPlan();
if (config.hang) {
  faults.arm({
    ...config.hang,
    action: () => {
      send({ type: "hanging" });
      return new Promise(() => {});
    },
  });
}

const engine = createEngine({
  ...TIMINGS,
  db: drizzle({
    connection: { connectionString: process.env.DATABASE_URL ?? "", options: TEST_CLOCK },
  }),
  connection: createConnection(process.env.VALKEY_URL ?? ""),
  workflows: childWorkflows,
  workerId: config.workerId,
  faults,
});
await engine.sync();
await engine.start();
send({ type: "ready" });
