import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { deferred, whenIdle } from "#src/lib/deferred";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("whenIdle", () => {
  it("runs once the browser is idle, and a second after where it cannot say so (Safari)", () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestIdleCallback", undefined);
    const ran = vi.fn();
    const cancelled = vi.fn();

    whenIdle(ran);
    const cancel = whenIdle(cancelled);
    cancel();

    vi.advanceTimersByTime(999);
    expect(ran).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(ran).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(5000);
    expect(cancelled).not.toHaveBeenCalled();
  });
});

const NOT_THERE = () => new TypeError("Failed to fetch dynamically imported module");

describe("a component whose code comes later", () => {
  it("renders nothing and says so when its code does not come, without trying again on its own, and tries again once mounted anew", async () => {
    const load = vi
      .fn<() => Promise<() => ReactNode>>()
      .mockRejectedValueOnce(NOT_THERE())
      .mockResolvedValue(() => <p>La palette</p>);
    const { preload, Deferred } = deferred(load);
    const onFailure = vi.fn();

    const first = await render(<Deferred onFailure={onFailure} />);
    await vi.waitFor(() => expect(onFailure).toHaveBeenCalledOnce());
    expect(first.container.textContent).toBe("");
    // A while after: nothing asked again, nothing shown.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(load).toHaveBeenCalledOnce();
    expect(first.container.textContent).toBe("");
    await first.unmount();

    const second = await render(<Deferred onFailure={onFailure} />);
    await expect.element(second.getByText("La palette")).toBeVisible();
    expect(load).toHaveBeenCalledTimes(2);
    expect(onFailure).toHaveBeenCalledOnce();
    // Loaded, it is not asked for again.
    await preload();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("asks again for code whose preload failed, once rendered", async () => {
    const load = vi
      .fn<() => Promise<() => ReactNode>>()
      .mockRejectedValueOnce(NOT_THERE())
      .mockResolvedValue(() => <p>Les raccourcis</p>);
    const { preload, Deferred } = deferred(load);
    const onFailure = vi.fn();

    await expect(preload()).rejects.toThrow(TypeError);
    const screen = await render(<Deferred onFailure={onFailure} />);

    await expect.element(screen.getByText("Les raccourcis")).toBeVisible();
    expect(load).toHaveBeenCalledTimes(2);
    expect(onFailure).not.toHaveBeenCalled();
  });
});
