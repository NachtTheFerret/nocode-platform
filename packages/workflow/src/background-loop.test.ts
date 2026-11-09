import { describe, expect, it, vi } from "vitest";

import { BackgroundLoop } from "./background-loop";

/** Takes a loop through these passes, `true` for one that succeeds, and stops it after the last. */
async function throughPasses(outcomes: readonly boolean[]) {
  const onError = vi.fn();
  const onRecovered = vi.fn();
  let finish = () => {};
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let pass = 0;
  const loop = new BackgroundLoop(
    1,
    async () => {
      const succeeds = outcomes[pass];
      pass += 1;
      if (pass === outcomes.length) {
        finish();
      }
      if (!succeeds) {
        throw new Error(`Pass ${pass} failed`);
      }
    },
    onError,
    onRecovered,
  );

  loop.start();
  await finished;
  await loop.stop();

  return { onError, onRecovered };
}

describe("BackgroundLoop", () => {
  it("reports an outage once, with its first error, however many passes it lasts", async () => {
    const { onError, onRecovered } = await throughPasses([false, false, false]);

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(new Error("Pass 1 failed"));
    expect(onRecovered).not.toHaveBeenCalled();
  });

  it("reports the recovery once, after the first pass that succeeds", async () => {
    const { onError, onRecovered } = await throughPasses([false, false, true, true]);

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onRecovered).toHaveBeenCalledTimes(1);
  });

  it("reports a new outage after a recovery", async () => {
    const { onError, onRecovered } = await throughPasses([false, true, false]);

    expect(onError).toHaveBeenCalledTimes(2);
    expect(onRecovered).toHaveBeenCalledTimes(1);
  });

  it("reports nothing while the passes succeed", async () => {
    const { onError, onRecovered } = await throughPasses([true, true]);

    expect(onError).not.toHaveBeenCalled();
    expect(onRecovered).not.toHaveBeenCalled();
  });
});
