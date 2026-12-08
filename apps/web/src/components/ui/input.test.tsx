// A field drawn inline, in a row of a table whose column names it: at rest, only its underline, in
// the colour of a field's border, and no fill; under the mouse, the border and the fill a field
// has at rest; with the focus, its border and its ring; the red border while it is wrong. A list
// inline keeps its chevron. In both themes.
import "../../styles.css";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";

import { Input } from "#src/components/ui/input";
import { Select } from "#src/components/ui/select";
import { applyPreferences, DEFAULT_PREFERENCES } from "#src/lib/preferences";

const NONE = "rgba(0, 0, 0, 0)";
const border = (element: Element) => getComputedStyle(element).borderTopColor;
const underline = (element: Element) => getComputedStyle(element).borderBottomColor;
const fill = (element: Element) => getComputedStyle(element).backgroundColor;
const ring = (element: Element) => getComputedStyle(element).boxShadow;

/** Once the colours of the fields are no longer on their way. */
const settled = () =>
  expect
    .poll(() => document.getAnimations().filter((animation) => animation instanceof CSSTransition))
    .toEqual([]);

function Fields() {
  return (
    <div className="flex flex-col gap-2 bg-card p-2">
      <Input aria-label="drawn" defaultValue="amount" />
      <Input aria-label="drawn wrong" defaultValue="amount" aria-invalid />
      <Input aria-label="inline" variant="inline" defaultValue="amount" />
      <Input aria-label="inline wrong" variant="inline" defaultValue="amount" aria-invalid />
      <Select aria-label="list drawn">
        <option>texte</option>
      </Select>
      <Select aria-label="list inline" variant="inline">
        <option>texte</option>
      </Select>
      <p>away</p>
    </div>
  );
}

describe("a field drawn inline", () => {
  for (const theme of ["dark", "light"] as const) {
    it(`is underlined at rest, and has its border under the mouse, with the focus, or while it is wrong (${theme})`, async () => {
      applyPreferences({ ...DEFAULT_PREFERENCES, theme });
      const screen = await render(<Fields />);
      // The colours of the theme just chosen are on their way until then.
      await settled();
      const field = (name: string) => screen.getByRole("textbox", { name, exact: true });
      const list = (name: string) => screen.getByRole("combobox", { name, exact: true });
      const drawn = field("drawn").element();
      const inline = field("inline").element();

      // At rest: its underline only, in the colour of a field's border, and no fill.
      expect(border(inline)).toBe(NONE);
      expect(underline(inline)).toBe(border(drawn));
      expect(fill(inline)).toBe(NONE);
      expect(border(drawn)).not.toBe(NONE);
      expect(border(field("inline wrong").element())).toBe(border(field("drawn wrong").element()));

      // Under the mouse: the border and the fill of a field at rest.
      await userEvent.hover(field("inline"));
      await expect.poll(() => border(inline) === border(drawn)).toBe(true);
      await expect.poll(() => fill(inline) === fill(drawn)).toBe(true);
      await userEvent.hover(screen.getByText("away"));
      await expect.poll(() => border(inline)).toBe(NONE);

      // With the focus: the border and the ring of a field that has it.
      drawn.focus();
      await settled();
      const focused = { border: border(drawn), ring: ring(drawn) };
      inline.focus();
      await expect.poll(() => border(inline)).toBe(focused.border);
      expect(ring(inline)).toBe(focused.ring);

      // A list: its underline at rest, the border of a list under the mouse, its chevron all along.
      const listed = list("list inline").element();
      expect(border(listed)).toBe(NONE);
      expect(underline(listed)).toBe(border(list("list drawn").element()));
      await expect.element(listed.parentElement!.querySelector("svg")).toBeVisible();
      await userEvent.hover(list("list inline"));
      const other = list("list drawn").element();
      await expect.poll(() => border(listed) === border(other)).toBe(true);

      await screen.unmount();
    });
  }
});
