import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { ariaKeyShortcuts, KEYMAP, keyLabel, useShortcut } from "#src/lib/keymap";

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

/** A key with Ctrl and Maj, beside the same key with Ctrl alone. */
const WITH_SHIFT = { keys: "mod+shift+f", label: "Chercher dans les fichiers" };

/** Ctrl F and Ctrl Maj F bound side by side, as an editor binds them, and Ctrl K. */
function Editor({
  onFind,
  onSearchFiles,
  onPalette,
}: {
  onFind: () => void;
  onSearchFiles: () => void;
  onPalette: () => void;
}) {
  useShortcut(KEYMAP.find, onFind);
  useShortcut(WITH_SHIFT, onSearchFiles);
  useShortcut(KEYMAP.palette, onPalette);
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

  it("tells Ctrl Maj F from Ctrl F, and gives Ctrl Maj K to Ctrl K, which has no Maj of its own", async () => {
    const find = vi.fn();
    const searchFiles = vi.fn();
    const palette = vi.fn();
    await render(<Editor onFind={find} onSearchFiles={searchFiles} onPalette={palette} />);

    // With Maj, the browser says the capital letter.
    press({ key: "F", ctrlKey: true, shiftKey: true });
    expect(searchFiles).toHaveBeenCalledOnce();
    expect(find).not.toHaveBeenCalled();
    press({ key: "f", ctrlKey: true });
    expect(find).toHaveBeenCalledOnce();
    expect(searchFiles).toHaveBeenCalledOnce();

    press({ key: "K", ctrlKey: true, shiftKey: true });
    expect(palette).toHaveBeenCalledOnce();
  });

  it("lets a keydown with no key go by, as Chrome sends one when it fills a field in", async () => {
    const older = vi.fn();
    await render(<Older onOlder={older} />);
    const errors: unknown[] = [];
    const record = (event: ErrorEvent) => {
      errors.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", record);
    try {
      // Not a KeyboardEvent: an Event of its own, with no `key`.
      document.body.dispatchEvent(new Event("keydown", { bubbles: true }));
    } finally {
      window.removeEventListener("error", record);
    }

    expect(errors).toEqual([]);
    expect(older).not.toHaveBeenCalled();
  });
});

describe("the name of a key", () => {
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);

  it("reads as this machine writes it, a sequence with « puis »", () => {
    expect(keyLabel(KEYMAP.palette.keys)).toBe(mac ? "⌘ K" : "Ctrl K");
    expect(keyLabel(KEYMAP.runs.keys)).toBe("G puis R");
    expect(keyLabel(KEYMAP.open.keys)).toBe("Entrée");
    expect(keyLabel(KEYMAP.close.keys)).toBe("Échap");
    expect(keyLabel(KEYMAP.shortcuts.keys)).toBe("?");
    expect(keyLabel("space")).toBe("space");
  });

  it("is written for `aria-keyshortcuts`, and not at all for a sequence", () => {
    expect(ariaKeyShortcuts(KEYMAP.palette.keys)).toBe(mac ? "Meta+K" : "Control+K");
    expect(ariaKeyShortcuts(KEYMAP.refresh.keys)).toBe("R");
    expect(ariaKeyShortcuts(KEYMAP.open.keys)).toBe("Enter");
    expect(ariaKeyShortcuts(KEYMAP.close.keys)).toBe("Escape");
    expect(ariaKeyShortcuts(KEYMAP.older.keys)).toBe("]");
    expect(ariaKeyShortcuts(KEYMAP.runs.keys)).toBeUndefined();
  });
});
