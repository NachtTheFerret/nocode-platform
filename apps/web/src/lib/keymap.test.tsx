import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { KEYMAP, useShortcut } from "#src/lib/keymap";

function Older({ onOlder }: { onOlder: () => void }) {
  useShortcut(KEYMAP.older, onOlder);
  return null;
}

/** « g r » bound first, as the root layout does; « r » bound later, as a page mounted after it. */
function Later({ onRuns, onRefresh }: { onRuns: () => void; onRefresh: () => void }) {
  const [mounted, setMounted] = useState(false);
  useShortcut(KEYMAP.runs, onRuns);
  return (
    <>
      <button type="button" onClick={() => setMounted(true)}>
        Monter
      </button>
      {mounted && <Refresh onRefresh={onRefresh} />}
    </>
  );
}

function Refresh({ onRefresh }: { onRefresh: () => void }) {
  useShortcut(KEYMAP.refresh, onRefresh);
  return <p>Monté</p>;
}

const press = (init: KeyboardEventInit) =>
  document.body.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the keymap", () => {
  it("takes `]` typed with Option on a Mac, as on a French keyboard, for the key it types", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const older = vi.fn();
    await render(<Older onOlder={older} />);

    press({ key: "]", altKey: true, shiftKey: true });

    expect(older).toHaveBeenCalledOnce();
  });

  it("leaves a key with Alt to the browser elsewhere: Alt and a key is its own shortcut", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    const older = vi.fn();
    await render(<Older onOlder={older} />);

    press({ key: "]", altKey: true });
    expect(older).not.toHaveBeenCalled();
    // AltGr, Ctrl and Alt on Windows, types the key.
    press({ key: "]", altKey: true, ctrlKey: true });
    expect(older).toHaveBeenCalledOnce();
  });

  it("gives « g r » to its sequence, though « r » alone was bound after it", async () => {
    const runs = vi.fn();
    const refresh = vi.fn();
    const screen = await render(<Later onRuns={runs} onRefresh={refresh} />);
    await screen.getByRole("button", { name: "Monter" }).click();
    await expect.element(screen.getByText("Monté")).toBeVisible();

    press({ key: "g" });
    press({ key: "r" });
    expect(runs).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();

    press({ key: "r" });
    expect(refresh).toHaveBeenCalledOnce();
    expect(runs).toHaveBeenCalledOnce();
  });
});
