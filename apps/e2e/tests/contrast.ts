import { type Page } from "@playwright/test";

// The contrast of what a page shows, measured in the page as it is drawn: each text against what
// is under it (4.5:1, 3:1 for large text, WCAG 1.4.3), the border of each field against its surroundings (3:1,
// 1.4.11), or its underline when that is what draws it. The same measure as `unreadable()` of apps/web/src/app.test.tsx, over a whole built
// page.

/** Runs in the page: self-contained, as Playwright sends its source. */
function unreadable(): string[] {
  const pixel = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  /** The colour that layers of CSS colours make, painted one over the other: sRGB, 0 to 255. */
  const paint = (...layers: string[]) => {
    pixel.clearRect(0, 0, 1, 1);
    for (const layer of layers) {
      pixel.fillStyle = layer;
      pixel.fillRect(0, 0, 1, 1);
    }
    return [...pixel.getImageData(0, 0, 1, 1).data];
  };
  /** The backgrounds under an element, from the first opaque one up to its own. */
  const backgrounds = (element: Element | null) => {
    const layers: string[] = [];
    for (let node = element; node; node = node.parentElement) {
      const color = getComputedStyle(node).backgroundColor;
      const alpha = paint(color)[3]!;
      if (alpha > 0) {
        layers.unshift(color);
      }
      if (alpha === 255) {
        break;
      }
    }
    // The canvas of the page, under everything.
    if (layers.length === 0 || paint(...layers)[3] !== 255) {
      layers.unshift(getComputedStyle(document.documentElement).backgroundColor || "white");
    }
    return layers;
  };
  const luminance = ([r, g, b]: number[]) =>
    [r!, g!, b!]
      .map((channel) => channel / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, index) => sum + c * [0.2126, 0.7152, 0.0722][index]!, 0);
  const contrast = (a: number[], b: number[]) => {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (light! + 0.05) / (dark! + 0.05);
  };
  const shown = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return (
      rect.width > 1 &&
      rect.height > 1 &&
      element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    );
  };
  const found: string[] = [];
  for (const element of document.body.querySelectorAll("*:not(svg *)")) {
    const text = [...element.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent)
      .join("")
      .trim();
    if (
      !text ||
      !shown(element) ||
      element.closest(
        ".sr-only, [aria-hidden='true'], .cm-editor, :disabled, [aria-disabled='true']",
      )
    ) {
      continue;
    }
    const style = getComputedStyle(element);
    // An element drawn with opacity is a placeholder or a state on its way: measured as drawn.
    let opacity = 1;
    for (let node: Element | null = element; node; node = node.parentElement) {
      opacity *= Number(getComputedStyle(node).opacity);
    }
    if (opacity < 0.99) {
      continue;
    }
    const under = backgrounds(element);
    const ratio = contrast(paint(...under, style.color), paint(...under));
    // Large text (18 pt, or 14 pt bold) reads at 3:1.
    const size = Number.parseFloat(style.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5)) {
      found.push(`« ${text.slice(0, 40)} » ${ratio.toFixed(2)}:1`);
    }
  }
  for (const field of document.body.querySelectorAll(
    "input:not([type=checkbox]):not([type=hidden])",
  )) {
    if (!shown(field)) {
      continue;
    }
    // The input of a query bar has no border: the box of the bar, around its chips, draws it.
    const box = field.closest("[data-slot=query-field]") ?? field;
    const around = backgrounds(box.parentElement);
    const fill = [...around, getComputedStyle(box).backgroundColor];
    // A field inline, in a table, is drawn by its underline at rest: measured by it.
    const style = getComputedStyle(box);
    const line =
      paint(style.borderTopColor)[3] === 0 ? style.borderBottomColor : style.borderTopColor;
    const border = paint(...fill, line);
    const ratio = Math.min(contrast(border, paint(...around)), contrast(border, paint(...fill)));
    if (ratio < 3) {
      found.push(
        `the border of ${field.getAttribute("aria-label") ?? field.getAttribute("name") ?? "a field"} ${ratio.toFixed(2)}:1`,
      );
    }
  }
  return [...new Set(found)];
}

/** What of the page reads below 4.5:1, or whose field borders are below 3:1. */
export function measureContrast(page: Page) {
  return page.evaluate(unreadable);
}
