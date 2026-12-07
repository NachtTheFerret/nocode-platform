import { afterEach, describe, expect, it, vi } from "vitest";

import { draftQueue, forgetDraftQueues } from "#src/lib/draft-queue";

/** The execution server down: the API answers 503 `executor_unavailable`. */
const unanswered = () =>
  Object.assign(new Error("Down"), { status: 503, info: { problem: "executor_unavailable" } });
/** A refusal: trying it again would only repeat it. */
const refused = () =>
  Object.assign(new Error("Moved"), { status: 409, info: { problem: "branch_moved" } });

describe("draftQueue", () => {
  afterEach(() => {
    vi.useRealTimers();
    forgetDraftQueues();
  });

  it("refuses a merge after the save on its way fails: the server would merge a draft without it", async () => {
    const queue = draftQueue("boutique", "main", "refused-merge.ts");
    const unsubscribe = queue.subscribe(() => {});
    let fail = (_error: Error) => {};
    queue.save(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    );
    const job = vi.fn(async () => {});
    const merged = queue.merge(job);
    fail(new Error("Down"));
    await expect(merged).rejects.toThrow("Down");
    expect(job).not.toHaveBeenCalled();
    expect(queue.read()).toMatchObject({ state: "failed" });

    // A save that lands after it carries the whole text: the merge runs again.
    queue.save(async () => {});
    await expect(queue.merge(job)).resolves.toBe(true);
    expect(job).toHaveBeenCalledOnce();
    unsubscribe();
  });

  it("tells when no write is on its way nor waits, a failed one included (V3-nouvel-element)", async () => {
    const queue = draftQueue("boutique", "main", "idle.ts");
    await expect(queue.idle()).resolves.toBeUndefined();

    const order: string[] = [];
    let end = () => {};
    queue.save(
      () =>
        new Promise<void>((resolve) => {
          end = resolve;
        }),
    );
    // A save that waits behind the one on its way: idle only once it ran too, and failed.
    queue.save(async () => {
      order.push("second");
      throw new Error("Down");
    });
    const idle = queue.idle().then(() => order.push("idle"));
    await Promise.resolve();
    expect(order).toEqual([]);
    end();
    await idle;
    expect(order).toEqual(["second", "idle"]);
  });

  it("tries a save the tool did not answer again at 2, 5 and 10 s, then every 30 s, until it lands (F-editeur-etats)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const queue = draftQueue("boutique", "main", "retried.ts");
    const unsubscribe = queue.subscribe(() => {});
    const start = Date.now();
    const tries: number[] = [];
    let failing = 6;
    queue.save(async () => {
      tries.push(Date.now() - start);
      if (failing-- > 0) throw unanswered();
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(queue.read()).toMatchObject({ state: "failed", retryAt: start + 2000 });
    expect(queue.unsaved()).toBe(true);

    await vi.advanceTimersByTimeAsync(107_000);
    expect(tries).toEqual([0, 2000, 7000, 17_000, 47_000, 77_000, 107_000]);
    expect(queue.read()).toEqual({ state: "saved" });
    expect(queue.unsaved()).toBe(false);

    // Landed, the next failure waits 2 s again.
    failing = 1;
    queue.save(async () => {
      tries.push(Date.now() - start);
      if (failing-- > 0) throw unanswered();
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(queue.read()).toMatchObject({ retryAt: Date.now() + 2000 });
    unsubscribe();
  });

  it("says a save refused, and does not try it again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const queue = draftQueue("boutique", "main", "refused.ts");
    const unsubscribe = queue.subscribe(() => {});
    const job = vi.fn(async () => {
      throw refused();
    });
    queue.save(job);
    await vi.advanceTimersByTimeAsync(0);
    expect(queue.read()).toMatchObject({ state: "failed" });
    expect(queue.read()).not.toHaveProperty("retryAt");
    expect(queue.unsaved()).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(job).toHaveBeenCalledOnce();
    unsubscribe();
  });

  it("drops the save to try again for a later one, which carries the whole text, or for a discard", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const queue = draftQueue("boutique", "main", "superseded.ts");
    const unsubscribe = queue.subscribe(() => {});
    const first = vi.fn(async () => {
      throw unanswered();
    });
    queue.save(first);
    await vi.advanceTimersByTimeAsync(0);
    const later = vi.fn(async () => {});
    queue.save(later);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(first).toHaveBeenCalledOnce();
    expect(later).toHaveBeenCalledOnce();
    expect(queue.read()).toEqual({ state: "saved" });

    const again = vi.fn(async () => {
      throw unanswered();
    });
    queue.save(again);
    await vi.advanceTimersByTimeAsync(0);
    await expect(queue.giveUp(async () => {})).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(again).toHaveBeenCalledOnce();
    expect(queue.read()).toEqual({ state: "idle" });
    expect(queue.unsaved()).toBe(false);
    unsubscribe();
  });

  it("makes the save to try again before a merge: the server merges a draft that holds its text", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const queue = draftQueue("boutique", "main", "merged.ts");
    const unsubscribe = queue.subscribe(() => {});
    const order: string[] = [];
    let down = true;
    queue.save(async () => {
      order.push("save");
      if (down) throw unanswered();
    });
    await vi.advanceTimersByTimeAsync(0);
    down = false;
    await expect(queue.merge(async () => order.push("merge"))).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(order).toEqual(["save", "save", "merge"]);

    // Still unanswered: the merge is refused, and the save tried again later.
    down = true;
    queue.save(async () => {
      order.push("save");
      if (down) throw unanswered();
    });
    await vi.advanceTimersByTimeAsync(0);
    await expect(queue.merge(async () => order.push("merge"))).rejects.toThrow("Down");
    expect(order).toEqual(["save", "save", "merge", "save", "save"]);
    expect(queue.read()).toMatchObject({ state: "failed", retryAt: Date.now() + 5000 });
    unsubscribe();
  });

  it("goes on trying with no pane on the file, and says it to the pane that opens it again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const queue = draftQueue("boutique", "main", "left.ts");
    const unsubscribe = queue.subscribe(() => {});
    let failing = 2;
    const job = vi.fn(async () => {
      if (failing-- > 0) throw unanswered();
    });
    queue.save(job);
    await vi.advanceTimersByTimeAsync(0);
    unsubscribe();
    await vi.advanceTimersByTimeAsync(2000);
    expect(job).toHaveBeenCalledTimes(2);
    expect(queue.read()).toMatchObject({ state: "failed", retryAt: Date.now() + 5000 });

    const again = queue.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(5000);
    expect(job).toHaveBeenCalledTimes(3);
    expect(queue.read()).toEqual({ state: "saved" });
    again();
  });
});
