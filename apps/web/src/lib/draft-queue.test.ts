import { describe, expect, it, vi } from "vitest";

import { draftQueue } from "#src/lib/draft-queue";

describe("draftQueue", () => {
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
});
