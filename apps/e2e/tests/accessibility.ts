import { AxeBuilder } from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

// The automatic checks of axe-core, over a page as it is drawn: the rules of WCAG 2.0, 2.1 and
// 2.2, levels A and AA. What axe cannot decide (`incomplete`) is attached, not failed: the
// layout checks and the contrast of contrast.ts measure what it leaves.

export const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** A rule axe gets wrong on some elements of the console. */
export interface Exclusion {
  /** The id of the rule, as axe names it. */
  rule: string;
  /** The elements it is wrong about: only those, and only for this rule. */
  selector: string;
  /** Why it is wrong there: a false positive, shown as such. */
  why: string;
}

/** The proven false positives: none today. Each one says why next to it. */
export const EXCLUSIONS: Exclusion[] = [];

type Results = Awaited<ReturnType<AxeBuilder["analyze"]>>;
type Violation = Results["violations"][number];

/** The nodes of `violation` that no exclusion of its rule matches. */
async function kept(page: Page, violation: Violation) {
  const exclusions = EXCLUSIONS.filter((exclusion) => exclusion.rule === violation.id);
  if (exclusions.length === 0) {
    return violation.nodes;
  }
  const selector = exclusions.map((exclusion) => exclusion.selector).join(", ");
  const matched = await page.evaluate(
    ({ targets, selector }) =>
      targets.map((target) => {
        // A node of the page itself (no frame, no shadow root): the console has neither.
        const element = typeof target === "string" ? document.querySelector(target) : null;
        return element?.matches(selector) ?? false;
      }),
    { targets: violation.nodes.map((node) => node.target.at(-1) as unknown), selector },
  );
  return violation.nodes.filter((_, index) => !matched[index]);
}

/**
 * Runs axe over the page as it is now and expects no violation, softly: each one reported with
 * its rule, its impact and the elements it found. The results are attached to the test, as
 * `<what>.axe.json`.
 */
export async function expectAccessible(page: Page, what: string) {
  const results = await new AxeBuilder({ page })
    .withTags(WCAG_TAGS)
    // axe merges what it found in each frame in a blank page it opens and closes at once. Firefox
    // may close a window its session store has not registered yet (Playwright 1.64): the close
    // throws in `_maybeDontRestoreTabs` and never ends, and the test waits until its timeout (5
    // of 18 tests, the first time, under the load of the suite). The legacy mode runs in the page
    // itself, and only misses frames of another origin, which the console has none of.
    .setLegacyMode(page.context().browser()?.browserType().name() === "firefox")
    .analyze();
  await test.info().attach(`${what}.axe.json`, {
    body: JSON.stringify(
      { violations: results.violations, incomplete: results.incomplete },
      null,
      2,
    ),
    contentType: "application/json",
  });
  const found: string[] = [];
  for (const violation of results.violations) {
    for (const node of await kept(page, violation)) {
      found.push(
        `${violation.id} (${violation.impact ?? "?"}): ${violation.help}; ${node.target.join(" ")} ${node.html.slice(0, 160)}\n    ${(node.failureSummary ?? "").replace(/\n/g, "\n    ")}`,
      );
    }
  }
  expect.soft(found, what).toEqual([]);
}
