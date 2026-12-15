import v8 from "node:v8";
import vm from "node:vm";

import { describe, expect, it } from "vitest";

import { testWorkflow } from "../testing/fixtures";
import { useHarness } from "../testing/harness";

// ADR 0023: at a pause, the code of the workflow is left waiting forever on a promise that never
// settles, and the runner goes on without it. Nothing must refer to that waiting code any more,
// or each pause would keep what its run held, and a worker would run out of memory after enough
// of them.

const t = useHarness();

/** The collector of V8, called by hand: Node gives it only to a process started with a flag. */
function collector(): () => void {
  v8.setFlagsFromString("--expose-gc");
  return vm.runInNewContext("gc") as () => void;
}

const RUNS = 20;
const PAUSES_PER_RUN = 50;

describe("the memory of a worker", () => {
  it(`keeps nothing of the code left waiting at ${RUNS * PAUSES_PER_RUN} pauses`, async () => {
    const gc = collector();
    // What the code of each execution holds across its pause, as a variable read after it.
    const held: WeakRef<Uint8Array>[] = [];
    const workflow = testWorkflow("pauser", async (ctx) => {
      let total = 0;
      for (let n = 0; n < PAUSES_PER_RUN; n++) {
        const buffer = new Uint8Array(64 * 1024);
        held.push(new WeakRef(buffer));
        await ctx.sleep(`nap-${n}`, "0s");
        total += buffer.length;
      }
      return total;
    });
    const engine = await t.engine({ workflows: [workflow], roles: false });

    let pauses = 0;
    for (let run = 0; run < RUNS; run++) {
      const runId = await engine.trigger("pauser", {});
      for (;;) {
        const outcome = await engine.execute(runId);
        if (outcome === "completed") break;
        if (outcome === "suspended") {
          pauses++;
          continue;
        }
        // Tried again: the clock of Postgres may say a sleep of nothing is not due yet, and a
        // busy machine may miss a renewal of the short lease of the tests.
        expect(["not-claimed", "lease-lost"]).toContain(outcome);
        if (outcome === "lease-lost") await t.waitUntilLeaseExpires(runId);
      }
      expect((await t.runOf(runId)).output).toBe(PAUSES_PER_RUN * 64 * 1024);
    }
    expect(pauses).toBeGreaterThanOrEqual(RUNS * PAUSES_PER_RUN);

    // Collected over a few turns: a finalised promise may wait for the next one.
    for (let turn = 0; turn < 5; turn++) {
      gc();
      await new Promise((resolve) => setImmediate(resolve));
    }
    const alive = held.filter((ref) => ref.deref() !== undefined).length;
    expect(alive).toBe(0);
  }, 300_000);
});
