// The edge of a drawer: dragged or moved with the arrows, it sizes the drawer within its bounds;
// the drawer keeps that width from one visit to the next, and a double click gives it its own back.
import "../../styles.css";
import { beforeEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";

import { DRAWER_MIN, DrawerEdge, useDrawerWidth } from "#src/components/ui/drawer-edge";
import { getPreferences, PREFERENCES_KEY } from "#src/lib/preferences";
import { resetTestPreferences } from "#src/test-language";

/** A drawer of 400 px against the right of a box of 1000 px. */
function Drawer() {
  const size = useDrawerWidth("test");
  return (
    <div style={{ position: "relative", width: 1000, height: 300 }}>
      <aside
        aria-label="Détail"
        style={{ position: "absolute", top: 0, right: 0, bottom: 0, width: size.width ?? 400 }}
      >
        <DrawerEdge label="Largeur du détail" size={size} />
      </aside>
    </div>
  );
}

const shown = async () => {
  const screen = await render(<Drawer />);
  const edge = screen.getByRole("separator", { name: "Largeur du détail" });
  await expect.element(edge).toHaveAttribute("aria-valuenow", "400");
  return {
    screen,
    edge,
    width: () => screen.getByRole("complementary").element().getBoundingClientRect().width,
  };
};

/** The mouse pressed on `element`, moved by `by` pixels, then let go. */
function drag(element: Element, by: number) {
  const box = element.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  const at = (type: string, clientX: number) =>
    element.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX,
        clientY: y,
      }),
    );
  at("pointerdown", x);
  at("pointermove", x + by / 2);
  at("pointermove", x + by);
  at("pointerup", x + by);
}

beforeEach(() => {
  resetTestPreferences();
});

describe("the edge of a drawer", () => {
  it("widens the drawer as it is dragged away from it, and keeps that width", async () => {
    const { edge, width } = await shown();

    drag(edge.element(), -120);

    await expect.poll(width).toBe(520);
    await expect.element(edge).toHaveAttribute("aria-valuenow", "520");
    expect(getPreferences().drawers.test).toBe(520);
    expect(JSON.parse(localStorage.getItem(PREFERENCES_KEY)!).drawers).toEqual({ test: 520 });
  });

  it("keeps its width for the next drawer of its kind", async () => {
    const first = await shown();
    drag(first.edge.element(), 80);
    await expect.poll(first.width).toBe(320);
    await first.screen.unmount();

    const screen = await render(<Drawer />);

    await expect
      .element(screen.getByRole("separator", { name: "Largeur du détail" }))
      .toHaveAttribute("aria-valuenow", "320");
  });

  it("never gets narrower than its least, nor so wide that it leaves less than 320 px beside it", async () => {
    const { edge, width } = await shown();

    drag(edge.element(), 500);
    await expect.poll(width).toBe(DRAWER_MIN);
    drag(edge.element(), -2000);
    await expect.poll(width).toBe(1000 - 320);
    await expect.element(edge).toHaveAttribute("aria-valuemax", String(1000 - 320));
  });

  it("moves 16 px with each arrow, the left one widening it", async () => {
    const { edge, width } = await shown();
    edge.element().focus();

    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    await expect.poll(width).toBe(432);
    await userEvent.keyboard("{ArrowRight}");
    await expect.poll(width).toBe(416);
    expect(getPreferences().drawers.test).toBe(416);
  });

  it("gives the drawer its own width back with a double click, and forgets the one it had", async () => {
    const { edge, width } = await shown();
    drag(edge.element(), -100);
    await expect.poll(width).toBe(500);

    await edge.dblClick();

    await expect.poll(width).toBe(400);
    expect(getPreferences().drawers).toEqual({});
  });

  it("keeps the drawer's own width when it is only clicked", async () => {
    const { edge, width } = await shown();

    await edge.click();

    expect(width()).toBe(400);
    expect(getPreferences().drawers).toEqual({});
  });
});
