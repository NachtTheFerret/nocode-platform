import { expect, type Page, test } from "@playwright/test";

// The layout checks of the console, measured in the page as it is drawn: one module for every
// spec that looks at a page at a given width. Widths are compared with the viewport the test set,
// never with innerWidth: under mobile emulation, Chromium zooms out to fit a page that is too
// wide, and innerWidth grows with it.

/**
 * What may scroll on its own. `[data-scroll]` is how the console declares a scroller; the others
 * are what it draws today.
 */
export const SCROLLERS = [
  "[data-scroll]",
  // The wrapper of a table, which scrolls sideways.
  ":has(> table)",
  ".cm-scroller",
  // The rows of the timeline, virtual past a hundred steps.
  '[role="table"] > :not([role="row"])',
  // A value shown as code.
  "pre",
  // The sidebar and the drawer, as tall as the screen.
  'nav[aria-label="Navigation"]',
  // The content of the run pane.
  "aside > *",
];

/**
 * Where a word may break between two letters: code, and what the console marks as an id, a key
 * or an address (`data-wrap="anywhere"` here, or `overflow-wrap: anywhere` or `break-all` in
 * its style).
 */
export const BREAK_ANYWHERE = [
  "code",
  "pre",
  "kbd",
  "samp",
  ".cm-editor",
  '[data-wrap="anywhere"]',
];

export const CHECKS = [
  "overflow",
  "brokenWords",
  "scrollers",
  "smallTargets",
  "cutText",
  "outsideCards",
] as const;
export type Check = (typeof CHECKS)[number];

/** What a page shows of each check: the default of `expectLayout`. All of them. */
export const DEFAULT_CHECKS: readonly Check[] = CHECKS;

export interface LayoutOptions {
  /** Selectors of more elements that may scroll. */
  scrollers?: string[];
  /** Selectors of more elements whose words may break anywhere. */
  breakAnywhere?: string[];
  /** Selectors of controls exempt from the target size: say why where it is used. */
  smallTargets?: string[];
}

export interface LayoutReport {
  /** The width the test set. */
  width: number;
  /** `(pointer: coarse)` matches: targets must be 44 px rather than 24. */
  coarse: boolean;
  /** The page is wider than the screen, or zoomed out to fit, or something sticks out of it. */
  overflow: { scrollWidth: number; scale: number; culprits: string[] } | null;
  /** Words split over two lines between two letters or digits. */
  brokenWords: { word: string; element: string }[];
  /** Elements that scroll without being declared, or inside another on the same axis. */
  scrollers: { element: string; axis: "x" | "y" | "x+y"; problem: string }[];
  /** Controls under 24×24, or 44×44 under a coarse pointer. */
  smallTargets: { element: string; size: [number, number]; minimum: number }[];
  /** Text cut (an ellipsis, or clipped) whose whole value is in no title or aria-label. */
  cutText: { element: string; text: string }[];
  /** Elements drawn outside the bordered card they are in, with no scroller or clip between. */
  outsideCards: { element: string; card: string; by: number }[];
}

interface AuditInput {
  width: number;
  scrollers: string;
  breakAnywhere: string;
  exempt: string;
  /** At most this many entries per list. */
  limit: number;
}

/** Runs in the page: self-contained, as Playwright sends its source. */
function audit({ width, scrollers, breakAnywhere, exempt, limit }: AuditInput): LayoutReport {
  const root = document.documentElement;
  const styles = new Map<Element, CSSStyleDeclaration>();
  const styleOf = (element: Element) => {
    let style = styles.get(element);
    if (!style) {
      style = getComputedStyle(element);
      styles.set(element, style);
    }
    return style;
  };
  const rects = new Map<Element, DOMRect>();
  const rectOf = (element: Element) => {
    let rect = rects.get(element);
    if (!rect) {
      rect = element.getBoundingClientRect();
      rects.set(element, rect);
    }
    return rect;
  };
  /**
   * Where an absolutely positioned pseudo-element of `element` is drawn: from the padding box of
   * its containing block, by its `left`, `top` and `translate` (a percentage of its own size).
   */
  const pseudoBox = (element: Element, box: CSSStyleDeclaration) => {
    let containing: Element = root;
    for (let parent: Element | null = element; parent; parent = parent.parentElement) {
      const style = styleOf(parent);
      if (style.position !== "static" || style.transform !== "none" || style.translate !== "none") {
        containing = parent;
        break;
      }
    }
    const edges = rectOf(containing);
    const [width, height] = [Number.parseFloat(box.width) || 0, Number.parseFloat(box.height) || 0];
    const [shiftX = "0px", shiftY = "0px"] =
      box.translate === "none" ? [] : box.translate.split(" ");
    const shift = (value: string, size: number) =>
      value.endsWith("%") ? (Number.parseFloat(value) / 100) * size : Number.parseFloat(value) || 0;
    const left =
      edges.left +
      (Number.parseFloat(styleOf(containing).borderLeftWidth) || 0) +
      (Number.parseFloat(box.left) || 0) +
      shift(shiftX, width);
    const top =
      edges.top +
      (Number.parseFloat(styleOf(containing).borderTopWidth) || 0) +
      (Number.parseFloat(box.top) || 0) +
      shift(shiftY, height);
    return { left, right: left + width, top, bottom: top + height };
  };
  const shownCache = new Map<Element, boolean>();
  const shown = (element: Element) => {
    let value = shownCache.get(element);
    if (value === undefined) {
      const rect = rectOf(element);
      // Empty, or one pixel and clipped: the sr-only of a screen reader.
      value =
        rect.width > 0 &&
        rect.height > 0 &&
        !(rect.width <= 1 && rect.height <= 1) &&
        element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      shownCache.set(element, value);
    }
    return value;
  };
  const describe = (element: Element) => {
    const tag = element.tagName.toLowerCase();
    const id = element.id ? `#${element.id}` : "";
    const className = typeof element.className === "string" ? element.className.trim() : "";
    const classes = className ? `.${className.split(/\s+/).slice(0, 4).join(".")}` : "";
    const label = element.getAttribute("aria-label") ?? element.getAttribute("title");
    const text = (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
    return `${tag}${id}${classes}${label ? ` [${label}]` : ""}${text ? ` "${text}"` : ""}`;
  };
  /** The elements of `found` that hold none of the others: where a problem starts. */
  const deepest = (found: Element[]) => {
    const set = new Set(found);
    const holders = new Set<Element>();
    for (const element of found) {
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        if (set.has(parent)) {
          holders.add(parent);
        }
      }
    }
    return found.filter((element) => !holders.has(element));
  };
  // The inside of an icon is the icon: its paths would only repeat it.
  const all = [...document.body.querySelectorAll("*:not(svg *)")];

  // Wider than the screen: the document, or an element that sticks out of it unclipped.
  const clippedInside = (element: Element) => {
    for (
      let parent = element.parentElement;
      parent && parent !== document.body && parent !== root;
      parent = parent.parentElement
    ) {
      if (styleOf(parent).overflowX !== "visible" && rectOf(parent).right <= width + 1) {
        return true;
      }
    }
    return false;
  };
  const beyond = all.filter(
    (element) => rectOf(element).right > width + 1 && shown(element) && !clippedInside(element),
  );
  const scale = window.visualViewport?.scale ?? 1;
  const culprits = deepest(beyond);
  const overflow =
    root.scrollWidth > width + 1 || scale < 0.99 || culprits.length > 0
      ? { scrollWidth: root.scrollWidth, scale, culprits: culprits.slice(0, limit).map(describe) }
      : null;

  // Words broken between two letters or digits; a break at - / . or a space is a line break.
  const brokenWords: LayoutReport["brokenWords"] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (
      !parent ||
      parent.closest(`script, style, template, ${breakAnywhere}`) ||
      !shown(parent) ||
      // `wrap-anywhere` (or `break-all`) is how the console draws an id, a key or an address.
      styleOf(parent).wordBreak === "break-all" ||
      styleOf(parent).overflowWrap === "anywhere"
    ) {
      continue;
    }
    for (const match of (node.textContent ?? "").matchAll(/[\p{L}\p{N}]{2,}/gu)) {
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      const lines = new Set(
        [...range.getClientRects()]
          .filter((rect) => rect.width > 0 && rect.height > 0)
          .map((rect) => Math.round(rect.top)),
      );
      if (lines.size > 1 && brokenWords.length < limit) {
        brokenWords.push({ word: match[0], element: describe(parent) });
      }
    }
  }

  // Scrollers: declared ones only, and never one inside another on the same axis.
  const scrolling = new Map<Element, { x: boolean; y: boolean }>();
  for (const element of all) {
    const style = styleOf(element);
    const x = /auto|scroll/.test(style.overflowX) && element.scrollWidth > element.clientWidth + 1;
    const y =
      /auto|scroll/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 1;
    if ((x || y) && shown(element)) {
      scrolling.set(element, { x, y });
    }
  }
  const scrollerProblems: LayoutReport["scrollers"] = [];
  for (const [element, { x, y }] of scrolling) {
    const axis = x && y ? "x+y" : x ? "x" : "y";
    if (!element.matches(scrollers)) {
      scrollerProblems.push({ element: describe(element), axis, problem: "not declared" });
      continue;
    }
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const outer = scrolling.get(parent);
      if (outer && ((x && outer.x) || (y && outer.y))) {
        scrollerProblems.push({
          element: describe(element),
          axis,
          problem: `inside ${describe(parent)}, which scrolls the same way`,
        });
        break;
      }
    }
  }

  // Targets: 24×24 at least (WCAG 2.5.8), 44×44 under a coarse pointer (2.5.5).
  const coarse = matchMedia("(pointer: coarse)").matches;
  const minimum = coarse ? 44 : 24;
  const smallTargets: LayoutReport["smallTargets"] = [];
  const controls = document.querySelectorAll(
    [
      "a[href]",
      "button",
      'input:not([type="hidden"])',
      "select",
      "textarea",
      "summary",
      ...[
        "button",
        "link",
        "menuitem",
        "menuitemcheckbox",
        "menuitemradio",
        "option",
        "checkbox",
        "radio",
        "switch",
        "tab",
      ].map((role) => `[role="${role}"]`),
      '[role="separator"][tabindex]',
    ].join(","),
  );
  for (const element of controls) {
    if (
      !shown(element) ||
      element.matches(':disabled, [aria-disabled="true"]') ||
      (exempt && element.closest(exempt))
    ) {
      continue;
    }
    const style = styleOf(element);
    // Not a target: it lets the pointer through.
    if (style.pointerEvents === "none") {
      continue;
    }
    // The separator that sizes a column, under a fine pointer: the keyboard sizes it too.
    if (!coarse && element.getAttribute("role") === "separator") {
      continue;
    }
    // A link inside a sentence: WCAG's inline exception.
    if (
      style.display === "inline" &&
      [...(element.parentElement?.childNodes ?? [])].some(
        (node) => node !== element && node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
      )
    ) {
      continue;
    }
    const rect = rectOf(element);
    let targetWidth = rect.width;
    let targetHeight = rect.height;
    // A hit area drawn by a pseudo-element around a small control (the `hit-area` utility, or a
    // link stretched over its card): what a finger reaches of it, which a box that hides what
    // overflows cuts, the control itself included (a name cut with an ellipsis). A scroller cuts
    // for good only what lies before its start, above it or to its left, which no scroll brings
    // into sight (a control pinned there by a sticky header); what is past its end comes into
    // sight as it scrolls.
    for (const pseudo of ["::before", "::after"]) {
      const box = getComputedStyle(element, pseudo);
      if (box.content === "none" || box.position !== "absolute" || box.pointerEvents === "none") {
        continue;
      }
      const area = pseudoBox(element, box);
      for (
        let clip: Element | null = element;
        clip && clip !== document.body && clip !== root;
        clip = clip.parentElement
      ) {
        const style = styleOf(clip);
        const edges = rectOf(clip);
        if (/hidden|clip/.test(style.overflowX)) {
          area.left = Math.max(area.left, edges.left);
          area.right = Math.min(area.right, edges.right);
        } else if (/auto|scroll/.test(style.overflowX)) {
          area.left = Math.max(area.left, edges.left);
        }
        if (/hidden|clip/.test(style.overflowY)) {
          area.top = Math.max(area.top, edges.top);
          area.bottom = Math.min(area.bottom, edges.bottom);
        } else if (/auto|scroll/.test(style.overflowY)) {
          area.top = Math.max(area.top, edges.top);
        }
      }
      targetWidth = Math.max(targetWidth, area.right - area.left);
      targetHeight = Math.max(targetHeight, area.bottom - area.top);
    }
    // A checkbox or a field: its label is part of its target.
    for (const label of (element as HTMLInputElement).labels ?? []) {
      const box = label.getBoundingClientRect();
      targetWidth = Math.max(targetWidth, box.width);
      targetHeight = Math.max(targetHeight, box.height);
    }
    if (
      (targetWidth < minimum - 0.01 || targetHeight < minimum - 0.01) &&
      smallTargets.length < limit
    ) {
      smallTargets.push({
        element: describe(element),
        size: [Math.round(targetWidth * 10) / 10, Math.round(targetHeight * 10) / 10],
        minimum,
      });
    }
  }

  // Text cut without its whole value at hand.
  const cutText: LayoutReport["cutText"] = [];
  for (const element of all) {
    if (cutText.length >= limit || !shown(element) || element.closest(".cm-editor")) {
      continue;
    }
    const ownText = [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
    );
    if (
      !ownText ||
      !/hidden|clip/.test(styleOf(element).overflowX) ||
      element.scrollWidth <= element.clientWidth + 1
    ) {
      continue;
    }
    const full = (element.textContent ?? "").replace(/\s+/g, " ").trim();
    // Held when a title or a label of it or of a parent says every word of it, in any form.
    const words = full.match(/[\p{L}\p{N}]+/gu) ?? [];
    let held = false;
    for (let holder: Element | null = element; holder && !held; holder = holder.parentElement) {
      const values = `${holder.getAttribute("title") ?? ""} ${holder.getAttribute("aria-label") ?? ""}`;
      held = words.every((word) => values.includes(word));
    }
    if (!held) {
      cutText.push({ element: describe(element), text: full.slice(0, 80) });
    }
  }

  // Cards: what is in a bordered, rounded box stays in it, or in a scroller or a clip inside it.
  const outsideCards: LayoutReport["outsideCards"] = [];
  const isCard = (element: Element) => {
    const style = styleOf(element);
    return (
      style.overflowX === "visible" &&
      style.overflowY === "visible" &&
      Number.parseFloat(style.borderTopLeftRadius) > 0 &&
      ["top", "right", "bottom", "left"].every(
        (side) => Number.parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0,
      )
    );
  };
  for (const card of all) {
    if (outsideCards.length >= limit || !shown(card) || !isCard(card)) {
      continue;
    }
    const box = rectOf(card);
    const out = new Map<Element, number>();
    for (const element of card.querySelectorAll("*")) {
      if (!shown(element) || styleOf(element).position === "fixed") {
        continue;
      }
      let contained = false;
      for (
        let parent = element.parentElement;
        parent && parent !== card;
        parent = parent.parentElement
      ) {
        const style = styleOf(parent);
        if (
          style.overflowX !== "visible" ||
          style.overflowY !== "visible" ||
          style.position === "fixed"
        ) {
          contained = true;
          break;
        }
      }
      const rect = rectOf(element);
      const by = Math.max(
        box.left - rect.left,
        rect.right - box.right,
        box.top - rect.top,
        rect.bottom - box.bottom,
      );
      if (!contained && by > 1) {
        out.set(element, by);
      }
    }
    for (const element of deepest([...out.keys()]).slice(0, 5)) {
      outsideCards.push({
        element: describe(element),
        card: describe(card),
        by: Math.round(out.get(element)!),
      });
    }
  }

  return {
    width,
    coarse,
    overflow,
    brokenWords,
    scrollers: scrollerProblems.slice(0, limit),
    smallTargets,
    cutText,
    outsideCards: outsideCards.slice(0, limit),
  };
}

/** Measures the page as it is drawn now, at the width of the viewport the test set. */
export async function measureLayout(page: Page, options: LayoutOptions = {}) {
  const viewport = page.viewportSize();
  if (!viewport) {
    throw new Error("The layout checks need a viewport of a set size");
  }
  return page.evaluate(audit, {
    width: viewport.width,
    scrollers: [...SCROLLERS, ...(options.scrollers ?? [])].join(", "),
    breakAnywhere: [...BREAK_ANYWHERE, ...(options.breakAnywhere ?? [])].join(", "),
    exempt: (options.smallTargets ?? []).join(", "),
    limit: 30,
  });
}

const MESSAGES: Record<Check, string> = {
  overflow: "is wider than the screen",
  brokenWords: "breaks words between two letters",
  scrollers: "scrolls where no scroller is declared",
  smallTargets: "has targets too small to hit",
  cutText: "cuts text without its whole value at hand",
  outsideCards: "draws content outside its cards",
};

/**
 * Measures the page and expects each of `checks` to find nothing, softly: one failure per check,
 * all of them reported. The whole measure is attached to the test, as layout.json.
 */
export async function expectLayout(
  page: Page,
  { checks = DEFAULT_CHECKS, ...options }: LayoutOptions & { checks?: readonly Check[] } = {},
) {
  const report = await measureLayout(page, options);
  await test.info().attach("layout.json", {
    body: JSON.stringify(report, null, 2),
    contentType: "application/json",
  });
  const { width, coarse } = report;
  const at = `at ${width} px${coarse ? ", touch" : ""}`;
  for (const check of checks) {
    const found = report[check];
    expect
      .soft(
        Array.isArray(found) ? found : found === null ? [] : [found],
        `${MESSAGES[check]} ${at}`,
      )
      .toEqual([]);
  }
  return report;
}
