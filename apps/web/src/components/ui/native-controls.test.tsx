// What the browser draws by itself, unless the console says otherwise: the list of a choice, the
// triangle of what opens, the cross of a search.
import "../../styles.css";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";

import { Summary } from "#src/components/ui/disclosure";
import { Input } from "#src/components/ui/input";
import { Select } from "#src/components/ui/select";

describe("the list of a choice", () => {
  it("is drawn by the console, and chosen from with the mouse or the keyboard", async () => {
    const screen = await render(
      <Select aria-label="Fruit" defaultValue="apple">
        <option value="apple">Apple</option>
        <option value="pear">Pear</option>
        <option value="plum">Plum</option>
      </Select>,
    );
    const fruit = screen.getByRole("combobox", { name: "Fruit" });
    await expect.element(fruit).toHaveValue("apple");
    expect(getComputedStyle(fruit.element()).appearance).toBe("base-select");

    // The list of the system is not in the page: only the console's can be clicked there.
    await fruit.click();
    await screen.getByRole("option", { name: "Pear" }).click();
    await expect.element(fruit).toHaveValue("pear");

    await fruit.click();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect.element(fruit).toHaveValue("plum");
  });

  it("goes to the next choice with an arrow while it is closed, past one that cannot be taken", async () => {
    const onChange = vi.fn<(value: string) => void>();
    const screen = await render(
      <Select
        aria-label="Fruit"
        defaultValue="apple"
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="apple">Apple</option>
        <option value="pear" disabled>
          Pear
        </option>
        <option value="plum">Plum</option>
      </Select>,
    );
    const fruit = screen.getByRole("combobox", { name: "Fruit" });
    (fruit.element() as HTMLElement).focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(fruit).toHaveValue("plum");
    // The last one: it stays.
    await userEvent.keyboard("{ArrowDown}");
    expect(fruit.element().matches(":open")).toBe(false);
    await userEvent.keyboard("{ArrowUp}");
    await expect.element(fruit).toHaveValue("apple");
    expect(onChange.mock.calls).toEqual([["plum"], ["apple"]]);
  });

  it("keeps the width of its longest choice, whichever is taken", async () => {
    const screen = await render(
      <Select aria-label="Fruit" defaultValue="fig">
        <option value="fig">Fig</option>
        <option value="passion">A passion fruit from far away</option>
      </Select>,
    );
    const fruit = screen.getByRole("combobox", { name: "Fruit" });
    const width = () => fruit.element().getBoundingClientRect().width;
    const before = width();
    expect(before).toBeGreaterThan(150);
    await fruit.selectOptions("passion");
    expect(width()).toBe(before);
  });
});

describe("what opens a part of a page", () => {
  it("has the chevron of the console, which turns, and no triangle", async () => {
    const screen = await render(
      <details className="group">
        <Summary>More</Summary>
        <p>Details</p>
      </details>,
    );
    const summary = screen.getByText("More").element() as HTMLElement;
    expect(getComputedStyle(summary).display).toBe("flex");
    const chevron = summary.querySelector("svg")!;
    const turn = () => getComputedStyle(chevron).rotate;
    expect(turn()).toBe("none");

    await screen.getByText("More").click();
    await expect.element(screen.getByText("Details")).toBeVisible();
    await expect.poll(turn).toBe("90deg");
  });
});

describe("a search", () => {
  it("is emptied by the cross at its end", async () => {
    const screen = await render(<Input type="search" aria-label="Search" defaultValue="blog" />);
    const search = screen.getByRole("searchbox", { name: "Search" });
    const { width, height } = search.element().getBoundingClientRect();
    // Its cross ends where its padding starts, 10 px from its border.
    await search.click({ position: { x: width - 18, y: height / 2 } });
    await expect.element(search).toHaveValue("");
  });
});
