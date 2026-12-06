// The page of a run at the widths it is read at: a phone, where nothing may be wider than the
// screen, and a laptop, where nothing is cut that the reader needs.
import "./styles.css";
import { describe, expect, it, onTestFinished } from "vitest";
import { page as browser } from "vitest/browser";

import {
  getListProjectsMockHandler,
  getReadEnvironmentRunMockHandler,
  getReadEnvironmentStepMockHandler,
} from "#src/api/generated/api.msw";
import type { AdminRun } from "#src/api/generated/api.schemas";
import { setPreferences } from "#src/lib/preferences";
import { project, RUN, run, step } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

/** A run whose values are longer than a phone is wide: an address, a key, an id, a message. */
const wide: AdminRun = {
  ...run,
  idempotencyKey: `fulfill-order:${"o".repeat(80)}`,
  input: { order_id: "o-1", note: "a value much longer than the width of a phone, on one line" },
  error: {
    ...(run.error as object),
    message: `POST https://carrier.example/labels/${"x".repeat(60)} answered 500`,
  },
};

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getReadEnvironmentRunMockHandler(wide),
  getReadEnvironmentStepMockHandler(step),
);

const page = `/projects/boutique/environments/local/runs/${RUN}`;
const iso = (time: number) => new Date(time).toISOString();

/** The screen of the test, `width` by `height`, until the test ends. */
async function screenOf(width: number, height: number) {
  await browser.viewport(width, height);
  onTestFinished(() => browser.viewport(1280, 800));
}

/** A run of `count` steps of 100 ms, one after the other. */
function stepsOf(count: number): AdminRun {
  const start = Date.parse("2026-11-10T10:00:00.000Z");
  return {
    ...run,
    status: "completed",
    error: null,
    createdAt: iso(start),
    finishedAt: iso(start + count * 100),
    steps: Array.from({ length: count }, (_, index) => ({
      ...run.steps[0]!,
      key: `item.${index}`,
      startedAt: iso(start + index * 100),
      finishedAt: iso(start + index * 100 + 100),
    })),
  };
}

const timelineOf = (screen: Awaited<ReturnType<typeof renderApp>>) =>
  screen.getByRole("table", { name: "Étapes du run" });
/** The value of a fact, by its label. */
const factOf = (label: string) =>
  [...document.querySelectorAll("dt")].find((term) => term.textContent === label)!
    .nextElementSibling as HTMLElement;

describe("the page of a run on a phone", () => {
  it.each([360, 390])(
    "is no wider than a screen of %i px, whatever the length of its values",
    async (width) => {
      await screenOf(width, 800);
      const screen = await renderApp(page);
      await expect.element(timelineOf(screen).getByRole("row").nth(2)).toBeVisible();
      await expect.poll(() => document.querySelectorAll(".cm-content").length).toBe(2);

      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
      // Nor does a box of it scroll sideways: the steps of the timeline, the lines of a value.
      for (const box of document.querySelectorAll(".overflow-y-auto, .cm-scroller")) {
        expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth);
      }
      // Still a table of rows for a screen reader, on two lines each.
      expect(timelineOf(screen).getByRole("row").elements()).toHaveLength(4);
    },
  );

  it("lays each fact on a row: its label on the left, its value on the right", async () => {
    await screenOf(390, 844);
    const screen = await renderApp(page);
    await expect.element(screen.getByText("Clé d'idempotence")).toBeVisible();
    const value = factOf("Durée totale");
    const label = value.previousElementSibling!;

    expect(value.getBoundingClientRect().top).toBeCloseTo(label.getBoundingClientRect().top, 0);
    expect(value.getBoundingClientRect().left).toBeGreaterThan(label.getBoundingClientRect().right);
  });

  it("keeps a long key on one line, cut with « … », whole in its tooltip and its copy", async () => {
    await screenOf(390, 844);
    const screen = await renderApp(page);
    await expect.element(screen.getByText("Clé d'idempotence")).toBeVisible();
    const value = factOf("Clé d'idempotence");
    const code = value.querySelector("code")!;

    expect(code.getAttribute("title")).toBe(wide.idempotencyKey);
    expect(getComputedStyle(code).textOverflow).toBe("ellipsis");
    expect(code.scrollWidth).toBeGreaterThan(code.clientWidth);
    // One line: no taller than its button.
    const button = screen.getByRole("button", { name: "Copier la clé d'idempotence" });
    await expect.element(button).toBeVisible();
    expect(value.getBoundingClientRect().height).toBeLessThanOrEqual(
      button.element().getBoundingClientRect().height + 1,
    );
  });

  it("lays each step on two lines, its bar alone across the second", async () => {
    await screenOf(390, 844);
    const screen = await renderApp(page);
    const row = timelineOf(screen).getByRole("row").nth(1);
    await expect.element(row).toBeVisible();
    const [key, , , bar] = row.getByRole("cell").elements();

    expect(bar!.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      key!.getBoundingClientRect().bottom,
    );
    // The whole width of the row but its padding.
    expect(bar!.getBoundingClientRect().width).toBeGreaterThan(
      row.element().getBoundingClientRect().width - 30,
    );
  });

  it("keeps the steps of a long run in a box of their own, the detail of a step within a screen", async () => {
    worker.use(getReadEnvironmentRunMockHandler(stepsOf(40)));
    await screenOf(390, 844);
    const screen = await renderApp(page);
    await expect.element(timelineOf(screen).getByRole("row").nth(2)).toBeVisible();
    const box = timelineOf(screen).element().querySelector<HTMLElement>(".overflow-y-auto")!;

    expect(box.getBoundingClientRect().height).toBeLessThanOrEqual(844 * 0.6 + 1);
    expect(box.scrollHeight).toBeGreaterThan(box.clientHeight);
  });
});

describe("the page of a run on a laptop", () => {
  it("shows its dates whole, the hour under the day rather than cut", async () => {
    const screen = await renderApp(page);
    await expect.element(screen.getByText("Démarré")).toBeVisible();
    const started = factOf("Démarré");

    expect(started.textContent).toMatch(/\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}\.\d{3}/);
    expect(started.scrollWidth).toBeLessThanOrEqual(started.clientWidth);
    expect(getComputedStyle(started).textOverflow).not.toBe("ellipsis");
  });

  it("keeps a long run in a box of its own, its header in sight as its steps scroll", async () => {
    worker.use(getReadEnvironmentRunMockHandler(stepsOf(100)));
    const screen = await renderApp(page);
    const timeline = timelineOf(screen);
    await expect.element(timeline.getByRole("row").nth(2)).toBeVisible();
    const box = timeline.element().querySelector<HTMLElement>(".overflow-y-auto")!;
    const header = timeline.getByRole("row").first().element();

    // At most 36rem, and 70 % of the screen.
    expect(box.getBoundingClientRect().height).toBeLessThanOrEqual(800 * 0.7 + 1);
    box.scrollTop = 1000;
    await expect.poll(() => box.scrollTop).toBeGreaterThan(0);

    expect(header.getBoundingClientRect().top).toBeCloseTo(box.getBoundingClientRect().top, 0);
  });

  it("makes its steps as tall as the rows of the runs, by the density chosen", async () => {
    const screen = await renderApp(page);
    setPreferences({ density: "comfort" });
    const row = timelineOf(screen).getByRole("row").nth(1);
    await expect.element(row).toBeVisible();
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);

    await expect
      .poll(() => row.element().getBoundingClientRect().height)
      .toBeCloseTo(2.75 * rem, 0);
  });

  it("gives a lone input the whole width, not half of it", async () => {
    worker.use(
      getReadEnvironmentRunMockHandler({
        ...run,
        status: "waiting",
        finishedAt: null,
        error: null,
        wakeAt: "2026-11-17T10:00:00.000Z",
      }),
    );
    const screen = await renderApp(page);
    const values = screen.getByRole("region", { name: "Valeurs du run" });
    const input = values.getByRole("heading", { name: "Entrée" });
    await expect.element(input).toBeVisible();

    expect(input.element().closest("section")!.getBoundingClientRect().width).toBeCloseTo(
      values.element().getBoundingClientRect().width,
      0,
    );
  });
});
