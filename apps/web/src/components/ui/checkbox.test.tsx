// A box to check is drawn by the console, never by the browser, in both themes, and stays an input.
import "../../styles.css";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";

import { Checkbox } from "#src/components/ui/checkbox";
import { applyPreferences, DEFAULT_PREFERENCES } from "#src/lib/preferences";

const settled = () => expect.poll(() => document.getAnimations()).toEqual([]);
const marks = (input: Element) =>
  [...input.parentElement!.querySelectorAll("svg")].map((mark) => getComputedStyle(mark).opacity);

function Rows() {
  const [picked, setPicked] = useState<string[]>([]);
  const rows = ["a", "b"];
  return (
    <fieldset>
      <label>
        <Checkbox
          checked={picked.length === rows.length}
          indeterminate={picked.length > 0 && picked.length < rows.length}
          onChange={(event) => setPicked(event.target.checked ? rows : [])}
        />
        all
      </label>
      {rows.map((row) => (
        <label key={row}>
          <Checkbox
            checked={picked.includes(row)}
            onChange={(event) =>
              setPicked(event.target.checked ? [...picked, row] : picked.filter((r) => r !== row))
            }
          />
          {row}
        </label>
      ))}
    </fieldset>
  );
}

describe.each(["light", "dark"] as const)("a checkbox, %s", (theme) => {
  it("shows whether it is checked, not, or in between", async () => {
    applyPreferences({ ...DEFAULT_PREFERENCES, theme });
    const screen = await render(<Rows />);
    const all = screen.getByLabelText("all");
    const first = screen.getByLabelText("a", { exact: true });
    expect(getComputedStyle(all.element()).appearance).toBe("none");
    expect(marks(all.element())).toEqual(["0", "0"]);
    const empty = getComputedStyle(all.element()).backgroundColor;

    await userEvent.click(first);
    await settled();
    await expect.element(first).toBeChecked();
    expect(marks(first.element())).toEqual(["1", "0"]);
    expect(marks(all.element())).toEqual(["0", "1"]);
    expect(getComputedStyle(all.element()).backgroundColor).not.toBe(empty);

    await userEvent.click(all);
    await settled();
    expect(marks(all.element())).toEqual(["1", "0"]);
    await expect.element(screen.getByLabelText("b", { exact: true })).toBeChecked();
  });

  it("is checked by the space bar", async () => {
    applyPreferences({ ...DEFAULT_PREFERENCES, theme });
    const screen = await render(<Rows />);
    screen.getByLabelText("a", { exact: true }).element().focus();
    await userEvent.keyboard(" ");
    await expect.element(screen.getByLabelText("a", { exact: true })).toBeChecked();
  });
});
