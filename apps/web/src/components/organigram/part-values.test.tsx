import "../../styles.css";
import type { Value } from "@repo/element-index";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";

import { ValueEditor } from "#src/components/organigram/part-values";

const fixed = (text: string): Value => ({ kind: "fixed", fixed: text, code: JSON.stringify(text) });

/** Writes a value: gives why it was refused, or nothing. */
type Commit = () => Promise<string | undefined>;

const editor = (value: Value, onCommit: Commit) => (
  <ValueEditor
    label="Raison"
    value={value}
    names={[]}
    inputFields={[]}
    disabled={false}
    onCommit={onCommit}
  />
);

describe("a value of the drawer", () => {
  it("leaves the focus where it is when the code changes after an Entrée that wrote nothing", async () => {
    const onCommit = vi.fn(async () => undefined);
    const screen = await render(editor(fixed("late"), onCommit));
    const field = screen.getByRole("textbox");
    await field.click();
    // As the code says: nothing to write.
    await userEvent.keyboard("{Enter}");
    expect(onCommit).not.toHaveBeenCalled();
    field.element().blur();
    expect(document.activeElement).toBe(document.body);

    // Changed elsewhere (the Code view, an undo): the focus is not taken into the field.
    await screen.rerender(editor(fixed("early"), onCommit));
    await expect.element(field).toHaveValue("early");
    expect(document.activeElement).toBe(document.body);
  });

  it("leaves the focus where it is when the code changes after a write it refused", async () => {
    const onCommit = vi.fn(async () => "Refusé.");
    const screen = await render(editor(fixed("late"), onCommit));
    const field = screen.getByRole("textbox");
    await field.fill("soon");
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText("Refusé.")).toBeVisible();
    field.element().blur();

    await screen.rerender(editor(fixed("early"), onCommit));
    await expect.element(field).toHaveValue("early");
    expect(document.activeElement).toBe(document.body);
  });
});
