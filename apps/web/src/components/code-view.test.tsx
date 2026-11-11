// A value of the journal in CodeMirror: in the colours of the console, the same box while the
// editor loads, its actions in sight or in a menu by the width of its block, and quiet on a phone.
import "../styles.css";
import { describe, expect, it, onTestFinished } from "vitest";
import { render } from "vitest-browser-react";
import { page as browser, userEvent } from "vitest/browser";

import { CodeFallback, CodeView } from "#src/components/code-view";
import { applyPreferences, DEFAULT_PREFERENCES } from "#src/lib/preferences";

const value = {
  url: "https://carrier.example/labels",
  body: { order_id: "0198f0b2-0000-7000-8000-000000000004", lines: [1, 2, 3] },
};
const text = JSON.stringify(value, null, 2);

/** The page in a theme, and back to the default once the test ends. */
function themed(theme: "dark" | "light") {
  applyPreferences({ ...DEFAULT_PREFERENCES, theme });
  onTestFinished(() => applyPreferences(DEFAULT_PREFERENCES));
}

/** A block of `width` pixels, its editor loaded. */
async function block(width = 800) {
  const screen = await render(
    <div style={{ width }}>
      <CodeView value={value} title="Valeur" filename="valeur" />
    </div>,
  );
  await expect.poll(() => document.querySelector(".cm-content")).toBeTruthy();
  return screen;
}

const color = (element: Element, property: string) =>
  getComputedStyle(element).getPropertyValue(property);

describe("a value in its editor", () => {
  it("draws its search field, its buttons and its caret in the colours of a dark console", async () => {
    themed("dark");
    const screen = await block();
    await screen.getByRole("button", { name: "Chercher dans la valeur" }).click();
    await expect.poll(() => document.querySelector(".cm-textfield")).toBeTruthy();
    const background = color(document.body, "background-color");

    // Not the white field and the light grey buttons of CodeMirror's light defaults.
    expect(color(document.querySelector(".cm-textfield")!, "background-color")).toBe(background);
    expect(color(document.querySelector(".cm-button")!, "background-image")).toBe("none");
    expect(color(document.querySelector(".cm-content")!, "caret-color")).toBe(
      color(document.body, "color"),
    );
  });

  it("marks the line of the caret only once the value has the focus", async () => {
    themed("dark");
    await block();
    const line = () => color(document.querySelector(".cm-activeLine")!, "background-color");

    expect(line()).toBe("rgba(0, 0, 0, 0)");
    document.querySelector<HTMLElement>(".cm-content")!.focus();
    await expect.poll(line).not.toBe("rgba(0, 0, 0, 0)");
  });

  it("never opens the keyboard of a touch screen: it is read only", async () => {
    await block();

    expect(document.querySelector(".cm-content")!.getAttribute("inputmode")).toBe("none");
  });

  it("stands where the editor will be while it loads, to the pixel", async () => {
    await block();
    const fallback = await render(
      <div style={{ width: 800 }} className="[--code-max-h:min(32rem,60svh)]">
        <CodeFallback text={text} lines={text.split("\n").length} wrap={false} />
      </div>,
    );
    const pre = fallback.container.querySelector("pre")!;
    const editor = document.querySelector<HTMLElement>(".cm-editor")!;
    /** Where the text of a box starts, from the left of the box. */
    const start = (box: Element, node: Node) => {
      const range = document.createRange();
      range.setStart(node, 0);
      range.setEnd(node, 1);
      return range.getBoundingClientRect().left - box.getBoundingClientRect().left;
    };
    const firstText = (root: Element) =>
      document.createTreeWalker(root, NodeFilter.SHOW_TEXT).nextNode()!;

    expect(
      Math.abs(pre.getBoundingClientRect().height - editor.getBoundingClientRect().height),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(
        start(pre, firstText(pre)) - start(editor, firstText(editor.querySelector(".cm-line")!)),
      ),
    ).toBeLessThanOrEqual(1);
  });

  it("shows the path under the caret only once the reader has placed it", async () => {
    const screen = await block();
    expect(screen.getByRole("button", { name: "Copier le chemin" }).query()).toBeNull();

    // On the key `url`, at the start of its second line (its middle is past the end of the text).
    await userEvent.click(document.querySelectorAll(".cm-line")[1]!, { position: { x: 24, y: 6 } });

    await expect.element(screen.getByTitle("Le chemin sous le curseur")).toHaveTextContent("$.url");
    await expect.element(screen.getByRole("button", { name: "Copier le chemin" })).toBeVisible();
  });
});

describe("the actions of a value", () => {
  it("are in sight in a wide block, their downloads and minified copy in its menu", async () => {
    const screen = await block(800);

    await expect.element(screen.getByRole("button", { name: "Tout replier" })).toBeVisible();
    await screen.getByRole("button", { name: "Plus d'actions sur la valeur" }).click();
    const items = screen.getByRole("menuitem");
    await expect.element(items.first()).toBeVisible();

    expect(items.elements().map((item) => item.textContent?.trim())).toEqual([
      "Télécharger en JSON",
      "Copier sans espaces",
    ]);
  });

  it("are in its menu in a narrow block, but its copy, which stays in sight", async () => {
    const screen = await block(320);

    await expect.element(screen.getByRole("button", { name: "Copier la valeur" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Tout replier" }).query()).toBeNull();
    await screen.getByRole("button", { name: "Plus d'actions sur la valeur" }).click();
    await screen.getByRole("menuitemcheckbox", { name: "Retour à la ligne" }).click();

    await expect.poll(() => document.querySelector(".cm-lineWrapping")).toBeTruthy();
    // The title and the size of the value, on two lines rather than cut.
    const title = screen.getByRole("heading", { name: "Valeur" }).element();
    expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
  });
});

describe("a value on a phone", () => {
  it("wraps its long lines from the start", async () => {
    await browser.viewport(390, 844);
    onTestFinished(() => browser.viewport(1280, 800));
    await block(358);

    expect(document.querySelector(".cm-content")!.classList).toContain("cm-lineWrapping");
    const scroller = document.querySelector(".cm-scroller")!;
    expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth);
  });
});
