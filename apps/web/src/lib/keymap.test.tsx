import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { KEYMAP, useShortcut } from "#src/lib/keymap";

function Older({ onOlder }: { onOlder: () => void }) {
  useShortcut(KEYMAP.older, onOlder);
  return null;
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
});
