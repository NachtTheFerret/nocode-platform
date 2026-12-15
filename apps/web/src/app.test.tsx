// The styles of the app: some tests check what a viewer sees of the focus, and the contrast.
import "./styles.css";
import { Tabs } from "@base-ui/react/tabs";
import { focusManager } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { render } from "vitest-browser-react";
import { cdp, userEvent } from "vitest/browser";

import { getListProjectsQueryKey } from "#src/api/generated/api";
import {
  getReadEnvironmentHealthMockHandler,
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentEngineMockHandler,
  getReadEnvironmentRunMockHandler,
  getReadEnvironmentStepMockHandler,
} from "#src/api/generated/api.msw";
import { JsonPreview } from "#src/components/json-preview";
import { Markdown } from "#src/components/markdown";
import { RunTimeline } from "#src/components/run-timeline";
import { RunStatusLabel, RunStatusPill } from "#src/components/status";
import { Button } from "#src/components/ui/button";
import { Input } from "#src/components/ui/input";
import { TabList } from "#src/components/ui/page-tabs";
import { Segmented } from "#src/components/ui/segmented";
import { Switch } from "#src/components/ui/switch";
import { i18n } from "#src/i18n/i18n";
import { KEYMAP_GROUPS } from "#src/lib/keymap";
import {
  applyPreferences,
  DEFAULT_PREFERENCES,
  getPreferences,
  PREFERENCES_KEY,
  setPreferences,
} from "#src/lib/preferences";
import {
  engine,
  health,
  healthFrom,
  LOCAL,
  project,
  run,
  runs,
  step,
  up,
  workflows,
} from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

// The whole SPA, routes included, against MSW.

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  // The cards of the home page read the health: Local answers, Production does not.
  getReadEnvironmentHealthMockHandler(({ params }) =>
    params.environmentId === LOCAL
      ? healthFrom(up)
      : healthFrom({
          state: "unreachable",
          message: "api.boutique.example did not answer within 5 s",
        }),
  ),
);

afterEach(() => {
  focusManager.setFocused(undefined);
});

/** What the pages of an environment read: its workflows, its engine, its runs. */
const environmentPages = () => [
  http.get("*/projects/:projectId/environments/:environmentId/workflows", () =>
    HttpResponse.json(workflows),
  ),
  http.get("*/projects/:projectId/environments/:environmentId/engine", () =>
    HttpResponse.json(engine),
  ),
  http.get("*/projects/:projectId/environments/:environmentId/runs", () => HttpResponse.json(runs)),
];

const ctrlK = (target: EventTarget = document.body) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));

/** Emulates a feature of the media until the test ends. */
const emulate = async (name: string, value: string) => {
  await cdp().send("Emulation.setEmulatedMedia", { features: [{ name, value }] });
  onTestFinished(async () => {
    await cdp().send("Emulation.setEmulatedMedia", { features: [] });
  });
};

/** Two tabs, the second chosen. */
const PARTS = (
  <Tabs.Root defaultValue="settings">
    <TabList
      label="Parties"
      tabs={[
        { value: "steps", label: "Étapes" },
        { value: "settings", label: "Réglages" },
      ]}
    />
  </Tabs.Root>
);

const pixel = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;

/** The colour that layers of CSS colours make, painted one over the other: sRGB, 0 to 255. */
function paint(...layers: string[]) {
  pixel.clearRect(0, 0, 1, 1);
  for (const layer of layers) {
    pixel.fillStyle = layer;
    pixel.fillRect(0, 0, 1, 1);
  }
  return [...pixel.getImageData(0, 0, 1, 1).data];
}

/** The backgrounds under an element, from the first opaque one up to its own. */
function backgrounds(element: Element | null) {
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
  return layers;
}

/** WCAG 2 contrast of two sRGB colours. */
function contrast(a: number[], b: number[]) {
  const luminance = ([r, g, b]: number[]) =>
    [r!, g!, b!]
      .map((channel) => channel / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, index) => sum + c * [0.2126, 0.7152, 0.0722][index]!, 0);
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

/** Each text of `root` below 4.5:1 against what is under it, and each field border below 3:1. */
function unreadable(root: Element) {
  const found: string[] = [];
  for (const element of root.querySelectorAll("*")) {
    const text = [...element.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent)
      .join("")
      .trim();
    if (!text || element.closest(".sr-only")) {
      continue;
    }
    const under = backgrounds(element);
    const ratio = contrast(paint(...under, getComputedStyle(element).color), paint(...under));
    if (ratio < 4.5) {
      found.push(`« ${text} » ${ratio.toFixed(2)}:1`);
    }
  }
  for (const field of root.querySelectorAll("input:not([type=checkbox])")) {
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
        `the border of ${field.getAttribute("aria-label") ?? "a field"} ${ratio.toFixed(2)}:1`,
      );
    }
  }
  return found;
}

/** Once the colours of a theme are no longer on their way. */
const settled = () =>
  expect
    .poll(() => document.getAnimations().filter((animation) => animation instanceof CSSTransition))
    .toEqual([]);

const STATUSES = [
  "pending",
  "running",
  "sleeping",
  "waiting",
  "paused",
  "completed",
  "failed",
  "cancelled",
];

/** What the pages of a run put on their surfaces, and the chosen row of the runs. */
function Swatches() {
  return (
    <div>
      {["bg-background", "bg-card"].map((surface) => (
        <div key={surface} className={`${surface} p-2`}>
          {STATUSES.map((status) => (
            <RunStatusPill key={status} status={status} />
          ))}
          <span className="text-muted-foreground">v1</span>
          <JsonPreview value={{ order: [1, "o-1", true, null] }} />
          {/* An element of the project a documentation names, beside code. */}
          <Markdown source="Voir [order.paid](event:order.paid) et `order_id`." />
          <Input aria-label={`a field on ${surface}`} />
          <Button variant="destructive">Retirer Production</Button>
        </div>
      ))}
      <div className="bg-accent p-2">
        {STATUSES.map((status) => (
          <RunStatusLabel key={status} status={status} />
        ))}
        <span className="text-muted-foreground">0198f0b2</span>
      </div>
    </div>
  );
}

describe("an address that names no page", () => {
  it("says so, with the way home", async () => {
    const screen = await renderApp("/an/old/link");
    await expect.element(screen.getByRole("heading", { name: "Page introuvable" })).toBeVisible();
    await expect.element(screen.getByRole("link", { name: "Revenir à l'accueil" })).toBeVisible();
  });

  // The crumb « Projets » names the list, which lives at /: an address typed, or an old link, to
  // /projects fell on « Page introuvable » (test of 2026-12-13, J8).
  it("leads /projects to the list of projects (J8)", async () => {
    for (const path of ["/projects", "/projects/"]) {
      const screen = await renderApp(path);
      await expect.poll(() => screen.router.state.location.pathname).toBe("/");
      await expect
        .element(screen.getByRole("heading", { name: "Projets", level: 1 }))
        .toBeVisible();
      await screen.unmount();
    }
  });
});

describe("the shell", () => {
  it("is dark unless the viewer chose otherwise", async () => {
    await renderApp("/");

    expect(document.documentElement.classList.contains("dark")).toBe(true);
    setPreferences({ theme: "light" });
    await expect.poll(() => document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe("light");
  });

  it("takes the theme chosen in another tab", async () => {
    await renderApp("/");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ theme: "light" }));
    window.dispatchEvent(
      new StorageEvent("storage", { key: PREFERENCES_KEY, storageArea: localStorage }),
    );

    await expect.poll(() => document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("reads in both themes: its text at 4.5:1 at least, the borders of its fields at 3:1", async () => {
    for (const theme of ["dark", "light"] as const) {
      applyPreferences({ ...DEFAULT_PREFERENCES, theme });
      const screen = await render(<Swatches />);
      expect(unreadable(screen.container), theme).toEqual([]);
      await screen.unmount();
    }

    const screen = await renderApp("/");
    // The sidebar with the applications in their state, and the badge of their failures.
    await expect
      .element(screen.getByRole("navigation", { name: "Navigation" }).getByText("API principale"))
      .toBeVisible();
    // The cards with the states of their environments.
    await expect
      .element(screen.getByRole("link", { name: /^Local : 3 échoués en 24 h/ }))
      .toBeVisible();
    for (const theme of ["dark", "light"] as const) {
      setPreferences({ theme });
      await expect
        .poll(() => document.documentElement.classList.contains("dark"))
        .toBe(theme === "dark");
      await settled();
      expect(unreadable(document.body), theme).toEqual([]);
    }
  });

  it("draws a switch that is off at 3:1 against its surface, in both themes", async () => {
    for (const theme of ["dark", "light"] as const) {
      applyPreferences({ ...DEFAULT_PREFERENCES, theme });
      const screen = await render(
        <div>
          {["bg-background", "bg-card"].map((surface) => (
            <div key={surface} className={`${surface} p-2`}>
              <Switch aria-label={`off on ${surface}`} checked={false} />
            </div>
          ))}
        </div>,
      );
      for (const track of screen.container.querySelectorAll("[role=switch]")) {
        const around = backgrounds(track.parentElement);
        const off = paint(...around, getComputedStyle(track).backgroundColor);
        expect(
          contrast(off, paint(...around)),
          `${theme}, ${track.getAttribute("aria-label")}`,
        ).toBeGreaterThanOrEqual(3);
      }
      await screen.unmount();
    }
  });

  it("tells a switch on from off, the chosen tab and the chosen option, in forced colours", async () => {
    // Windows High Contrast: every background is painted as the page, its alpha kept.
    await emulate("forced-colors", "active");
    expect(matchMedia("(forced-colors: active)").matches).toBe(true);
    for (const theme of ["dark", "light"] as const) {
      applyPreferences({ ...DEFAULT_PREFERENCES, theme });
      const switches = await render(
        <div className="bg-background p-2">
          <Switch aria-label="Éteint" checked={false} />
          <Switch aria-label="Allumé" checked />
        </div>,
      );
      // As painted over the page: a track of 34 % of white is the white page there.
      const drawn = (name: string) => {
        const track = switches.getByRole("switch", { name }).element();
        const under = [
          ...backgrounds(track.parentElement),
          getComputedStyle(track).backgroundColor,
        ];
        const thumb = getComputedStyle(track.firstElementChild!).backgroundColor;
        return { track: paint(...under).join(), thumb: paint(...under, thumb).join() };
      };
      const off = drawn("Éteint");
      const on = drawn("Allumé");
      // The thumb shows on its track, and a track on is not one off.
      expect(off.thumb, theme).not.toBe(off.track);
      expect(on.thumb, theme).not.toBe(on.track);
      expect(on.track, theme).not.toBe(off.track);
      await switches.unmount();
    }
    applyPreferences(DEFAULT_PREFERENCES);
    const screen = await render(
      <div className="bg-background p-2">
        <Switch aria-label="Éteint" checked={false} />
        <Switch aria-label="Allumé" checked />
        {PARTS}
        <Segmented
          label="Vue"
          value="pile"
          options={[
            { value: "organigram", label: "Organigramme" },
            { value: "pile", label: "Pile" },
          ]}
          onChange={() => {}}
        />
      </div>,
    );
    const page = getComputedStyle(screen.container.firstElementChild!).backgroundColor;
    // The keyboard on a switch on: its ring, in Highlight as its track is, is drawn outside it.
    (screen.getByRole("switch", { name: "Éteint" }).element() as HTMLElement).focus();
    await userEvent.keyboard("{Tab}");
    const focused = screen.getByRole("switch", { name: "Allumé" }).element();
    expect(document.activeElement).toBe(focused);
    const ring = getComputedStyle(focused);
    expect(ring.outlineStyle).toBe("solid");
    expect(ring.outlineColor).toBe(ring.backgroundColor);
    expect(parseFloat(ring.outlineOffset)).toBeGreaterThan(0);
    // The line under the chosen tab shows on the page.
    const line = screen.getByRole("tablist", { name: "Parties" }).element().lastElementChild!;
    expect(line.getAttribute("role")).not.toBe("tab");
    expect(getComputedStyle(line).backgroundColor).not.toBe(page);
    // The chosen option of a choice in a row (Organigramme / Pile / Code) is framed: its surface
    // and its shadow are the page's there.
    await expect
      .poll(() => screen.container.querySelector("[data-slot=segmented-thumb]"))
      .not.toBeNull();
    const thumb = getComputedStyle(screen.container.querySelector("[data-slot=segmented-thumb]")!);
    expect(parseFloat(thumb.borderTopWidth)).toBeGreaterThanOrEqual(2);
    expect(thumb.borderTopStyle).toBe("solid");
    expect(paint(page, thumb.borderTopColor).join()).not.toBe(paint(page).join());
    // The keyboard on it: its ring, in Highlight, is not the frame's colour.
    const chosen = screen.getByRole("button", { name: "Pile" }).element() as HTMLElement;
    chosen.focus();
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}{Tab}");
    expect(document.activeElement).toBe(chosen);
    expect(getComputedStyle(chosen).outlineStyle).toBe("solid");
    expect(getComputedStyle(chosen).outlineColor).not.toBe(thumb.borderTopColor);
    await screen.unmount();
  });

  it("moves the line under the chosen tab at once when the viewer asks for less motion", async () => {
    const lineOf = async () => {
      const screen = await render(PARTS);
      const line = screen.getByRole("tablist", { name: "Parties" }).element().lastElementChild!;
      const moves = getComputedStyle(line).transitionProperty;
      await screen.unmount();
      return moves;
    };
    // It slides to the tab chosen.
    expect(await lineOf()).toContain("translate");
    await emulate("prefers-reduced-motion", "reduce");
    expect(matchMedia("(prefers-reduced-motion: reduce)").matches).toBe(true);
    expect(await lineOf()).toBe("none");
  });

  it("moves the thumb of a choice in a row and of a switch at once when the viewer asks for less motion", async () => {
    /** How the thumb of a segmented control and that of a switch move, once each slides. */
    const thumbsOf = async () => {
      const screen = await render(
        <div>
          <Segmented
            label="Vue"
            value="pile"
            options={[
              { value: "organigram", label: "Organigramme" },
              { value: "pile", label: "Pile" },
            ]}
            onChange={() => {}}
          />
          <Switch aria-label="Défaire" checked={false} />
        </div>,
      );
      // The first place of the thumb is drawn as it is: it slides from the frame after.
      await expect
        .poll(() => screen.container.querySelector("[data-slot=segmented-thumb]")?.className)
        .toContain("transition-");
      const thumb = screen.container.querySelector("[data-slot=segmented-thumb]")!;
      const moves = {
        segmented: getComputedStyle(thumb).transitionProperty,
        switch: getComputedStyle(screen.getByRole("switch").element().firstElementChild!)
          .transitionProperty,
      };
      await screen.unmount();
      return moves;
    };
    const sliding = await thumbsOf();
    expect(sliding.segmented).toContain("translate");
    expect(sliding.switch).toContain("translate");
    await emulate("prefers-reduced-motion", "reduce");
    expect(await thumbsOf()).toEqual({ segmented: "none", switch: "none" });
  });

  it("rings a switch the keyboard is on at 3:1 against its card, in both themes", async () => {
    // The shadows of a `box-shadow`, and the colour each starts with.
    const colours = (shadow: string) =>
      shadow
        .split(/,(?![^(]*\))/)
        .map((one) => /^\s*([a-z-]+\([^)]*\)|#[0-9a-f]+)/i.exec(one)?.[1])
        .filter((colour): colour is string => colour !== undefined);
    for (const theme of ["dark", "light"] as const) {
      applyPreferences({ ...DEFAULT_PREFERENCES, theme });
      const screen = await render(
        <div className="bg-card p-2">
          <Button>Avant</Button>
          <Switch aria-label="Défaire" checked={false} />
        </div>,
      );
      const track = screen.getByRole("switch").element() as HTMLElement;
      const idle = getComputedStyle(track).boxShadow;
      (screen.getByRole("button", { name: "Avant" }).element() as HTMLElement).focus();
      await userEvent.keyboard("{Tab}");
      expect(document.activeElement, theme).toBe(track);
      expect(track.matches(":focus-visible"), theme).toBe(true);
      const ring = getComputedStyle(track).boxShadow;
      expect(ring, theme).not.toBe(idle);
      const around = backgrounds(track.parentElement);
      const seen = colours(ring).filter((colour) => paint(colour)[3]! > 0);
      expect(seen.length, theme).toBeGreaterThan(0);
      for (const colour of seen) {
        expect(
          contrast(paint(...around, colour), paint(...around)),
          `${theme}: ${colour}`,
        ).toBeGreaterThanOrEqual(3);
      }
      await screen.unmount();
    }
  });

  it("shows by more than a shade where the keyboard is: the item of the palette, a step of a run", async () => {
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();
    const lit = (element: Element) => getComputedStyle(element).boxShadow;

    ctrlK();
    const options = screen.getByRole("option");
    await expect.element(options.first()).toHaveAttribute("data-highlighted");
    expect(lit(options.first().element())).not.toBe(lit(options.nth(1).element()));
    await userEvent.keyboard("{Escape}");
    await screen.unmount();

    await render(
      <RunTimeline
        run={run}
        now={Date.parse("2026-11-10T12:00:00.000Z")}
        selected="label"
        onSelect={() => {}}
      />,
    );
    const row = (key: string) =>
      [...document.querySelectorAll<HTMLElement>('[role="row"][tabindex]')].find((candidate) =>
        candidate.textContent?.startsWith(key),
      )!;
    // The chosen step, and another.
    for (const key of ["label", "reserve"]) {
      const idle = lit(row(key));
      row(key).focus();
      expect(row(key).matches(":focus-visible")).toBe(true);
      expect(lit(row(key)), key).not.toBe(idle);
      row(key).blur();
    }
  });

  it("says when an environment can no longer be checked, without its failures of before", async () => {
    let down = false;
    worker.use(
      ...environmentPages(),
      http.get("*/projects/:projectId/environments/:environmentId/health", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json(health),
      ),
    );
    const screen = await renderApp("/projects/boutique/environments/local");
    const switcher = screen.getByRole("list", { name: "Environnement" });
    await expect
      .element(switcher.getByRole("link", { name: "Production 2 échecs en 24 h : Répond" }))
      .toBeVisible();

    down = true;
    // Back to the tab: each environment is checked again.
    focusManager.setFocused(true);

    await expect
      .element(switcher.getByRole("link", { name: "Production : Non vérifié" }))
      .toBeVisible();
  });

  it("shows in the sidebar the project, the pages of its environment, and its applications in their state", async () => {
    worker.use(
      ...environmentPages(),
      http.get("*/projects/:projectId/environments/:environmentId/health", () =>
        HttpResponse.json({
          ...health,
          applications: [{ ...health.applications[0]!, state: "refused", figures: null }],
        }),
      ),
    );
    const screen = await renderApp("/projects/boutique/environments/local/runs");
    const sidebar = screen.getByRole("navigation", { name: "Navigation" });

    await expect.element(sidebar.getByRole("button", { name: /Boutique/ })).toBeVisible();
    await expect.element(sidebar.getByRole("link", { name: "Vue du projet" })).toBeVisible();
    await expect
      .element(sidebar.getByRole("link", { name: "Runs" }))
      .toHaveAttribute("aria-current", "page");
    await expect
      .element(sidebar.getByRole("link", { name: "Tableau de bord" }))
      .not.toHaveAttribute("aria-current");
    await expect
      .element(sidebar.getByRole("list", { name: "Applications dans Local" }))
      .toMatchTextContent(/API principale.*Clé refusée dans Local/);
  });

  it("folds the sidebar to an icon rail, each icon named, and keeps it so after a reload", async () => {
    let screen = await renderApp("/");
    const sidebar = () => screen.getByRole("navigation", { name: "Navigation" });
    await expect.element(sidebar().getByRole("link", { name: "Vue du projet" })).toBeVisible();
    const open = sidebar().element().getBoundingClientRect().width;

    await screen.getByRole("button", { name: "Replier la barre latérale" }).click();

    await expect
      .element(screen.getByRole("button", { name: "Déplier la barre latérale" }))
      .toBeVisible();
    // An icon rail, 3rem wide, whose icons still say where they go.
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    expect(sidebar().element().getBoundingClientRect().width).toBeCloseTo(3 * rem, 0);
    expect(open).toBeGreaterThan(10 * rem);
    for (const name of ["Vue du projet", "Tableau de bord", "Runs", "Réglages"]) {
      await expect.element(sidebar().getByRole("link", { name })).toBeVisible();
    }
    await expect.element(sidebar().getByRole("button", { name: /Boutique/ })).toBeVisible();
    await expect.element(sidebar().getByRole("button", { name: /^Raccourcis/ })).toBeVisible();
    expect(getPreferences().sidebar).toBe("closed");

    // The page opened again, over what the viewer kept.
    await screen.unmount();
    screen = await renderApp("/", { keepPreferences: true });
    await expect
      .element(screen.getByRole("button", { name: "Déplier la barre latérale" }))
      .toBeVisible();
    expect(sidebar().element().getBoundingClientRect().width).toBeCloseTo(3 * rem, 0);
  });

  it("starts Tab on a link past the sidebar, which gives the focus to the heading of the page", async () => {
    const screen = await renderApp("/");
    const heading = screen.getByRole("heading", { name: "Projets", level: 1 });
    await expect.element(heading).toBeVisible();
    (document.activeElement as HTMLElement | null)?.blur();

    await userEvent.tab();
    const skip = screen.getByRole("link", { name: "Aller au contenu" });
    await expect.element(skip).toHaveFocus();
    // Shown once it has the focus: hidden, a sighted keyboard user would not know where they are.
    expect(skip.element().getBoundingClientRect().width).toBeGreaterThan(24);
    await userEvent.keyboard("{Enter}");

    await expect.element(heading).toHaveFocus();
    expect(screen.router.state.location.pathname).toBe("/");
  });

  it("goes home and to the settings with g then h or s, not when the second key comes a second later", async () => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const screen = await renderApp(`/projects/boutique`);
    await expect.element(screen.getByRole("heading", { name: "Boutique", level: 1 })).toBeVisible();
    const press = (key: string) =>
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));

    press("g");
    press("s");
    await expect.element(screen.getByRole("heading", { name: "Réglages", level: 1 })).toBeVisible();
    press("g");
    press("h");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();

    press("g");
    vi.advanceTimersByTime(1100);
    press("s");
    // The router has had the time to move, had it been asked to.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(screen.router.state.location.pathname).toBe("/");
  });

  it("folds and unfolds the sidebar with Ctrl B, from a field too", async () => {
    const screen = await renderApp("/projects/new");
    await expect
      .element(screen.getByRole("button", { name: "Replier la barre latérale" }))
      .toBeVisible();
    const field = screen.getByRole("textbox", { name: "Nom du projet" });
    await field.click();

    await userEvent.keyboard("{Control>}b{/Control}");
    await expect
      .element(screen.getByRole("button", { name: "Déplier la barre latérale" }))
      .toBeVisible();
    expect(getPreferences().sidebar).toBe("closed");
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("{Control>}b{/Control}");
    await expect
      .element(screen.getByRole("button", { name: "Replier la barre latérale" }))
      .toBeVisible();
    expect(getPreferences().sidebar).toBe("open");
  });

  it("gives the gutter of the page's scroll bar the colour of the dimmed page while a dialog is open, in both themes", async () => {
    for (const theme of ["dark", "light"] as const) {
      const screen = await renderApp("/");
      setPreferences({ theme });
      await expect
        .element(screen.getByRole("heading", { name: "Projets", level: 1 }))
        .toBeVisible();
      const html = document.documentElement;
      const page = getComputedStyle(document.body).backgroundColor;

      ctrlK();
      await expect.element(screen.getByRole("combobox")).toBeVisible();

      // Base UI hides the scroll bar and keeps its gutter, which the backdrop, fixed to what is
      // left of the screen, does not cover: the root's background paints it.
      const backdrop = document.querySelector(".motion-backdrop[data-open]")!;
      const dimmed = paint(page, getComputedStyle(backdrop).backgroundColor);
      const gutter = paint(page, getComputedStyle(html).backgroundColor);
      const apart = Math.max(...gutter.map((channel, index) => Math.abs(channel - dimmed[index]!)));
      expect(apart, `${theme}: ${gutter.join()} for ${dimmed.join()}`).toBeLessThanOrEqual(1);
      await userEvent.keyboard("{Escape}");
      await expect.element(screen.getByRole("combobox")).not.toBeInTheDocument();
      expect(paint(page, getComputedStyle(html).backgroundColor), theme).toEqual(paint(page));
      await screen.unmount();
    }
  });

  it("opens the palette with Ctrl K, and goes where it is told", async () => {
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();

    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
    );
    await screen.getByRole("combobox").fill("Réglages");
    await expect.element(screen.getByRole("option", { name: /Réglages/ })).toBeInTheDocument();
    await userEvent.keyboard("{Enter}");

    await expect.element(screen.getByRole("heading", { name: "Réglages", level: 1 })).toBeVisible();
  });

  it("goes from the palette to a project, then to the runs of one of its environments", async () => {
    worker.use(
      getListEnvironmentRunsMockHandler(runs),
      getListEnvironmentWorkflowsMockHandler(workflows),
    );
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();

    ctrlK();
    await screen.getByRole("combobox").fill("Boutique");
    // Enter takes the highlighted option: wait until it is the one asked for.
    await expect
      .element(screen.getByRole("option", { name: /Projet$/ }))
      .toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => screen.router.state.location.pathname).toBe(`/projects/boutique`);

    ctrlK();
    await screen.getByRole("combobox").fill("Local › Runs");
    await expect
      .element(screen.getByRole("option", { name: /Local › Runs/ }))
      .toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{Enter}");

    await expect
      .poll(() => screen.router.state.location.pathname)
      .toBe(`/projects/boutique/environments/local/runs`);
  });

  it("says to open an environment first when a run id is pasted elsewhere", async () => {
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();

    ctrlK();
    await screen.getByRole("combobox").fill(run.id);
    await expect
      .element(screen.getByRole("option", { name: /Ouvrez d'abord un environnement/ }))
      .toBeVisible();
    await userEvent.keyboard("{Enter}");

    expect(screen.router.state.location.pathname).toBe("/");
  });

  it("opens the palette empty again, however it was closed: Ctrl K too", async () => {
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();

    ctrlK();
    await screen.getByRole("combobox").fill("boutique");
    ctrlK(screen.getByRole("combobox").element());
    await expect.poll(() => screen.getByRole("combobox").elements().length).toBe(0);

    ctrlK();
    await expect.element(screen.getByRole("combobox")).toHaveValue("");
  });

  it("keeps the focus and what is typed in the palette while the page it left for shows", async () => {
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();
    // The viewer chose a page, then opened the palette again and typed, before that page showed:
    // its heading, which takes the focus of a new page, must not take it from the palette.
    ctrlK();
    await screen.getByRole("combobox").fill("Boutique");
    const shown = new Promise<void>((resolve) => {
      const done = screen.router.subscribe("onResolved", () => {
        done();
        resolve();
      });
    });
    void screen.router.navigate({ to: "/settings" });
    await shown;
    // Behind the modal palette, the page is out of reach of the roles: read from the page.
    await expect.poll(() => document.querySelector("main h1")?.textContent).toBe("Réglages");
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    await expect.element(screen.getByRole("combobox")).toHaveFocus();
    await expect.element(screen.getByRole("combobox")).toHaveValue("Boutique");
  });

  it("says in the palette that the projects are loading, or could not load, not that nothing matches", async () => {
    // The API answers once the palette says it waits for it, and fails.
    let answer = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    // A request left waiting would hold the worker as it stops.
    onTestFinished(() => answer());
    let asked = 0;
    worker.use(
      http.get("*/projects", async () => {
        asked += 1;
        await answered;
        return HttpResponse.json({ statusCode: 503, message: "down" }, { status: 503 });
      }),
    );
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();

    ctrlK();
    await screen.getByRole("combobox").fill("Boutique");
    const palette = screen.getByRole("dialog");
    await expect.element(palette.getByText("Chargement des projets…")).toBeVisible();
    expect(palette.getByText("Rien ne correspond.").elements()).toEqual([]);

    answer();
    await expect.element(palette.getByText("Les projets n'ont pas pu se charger.")).toBeVisible();
    expect(palette.getByText("Rien ne correspond.").elements()).toEqual([]);
    const before = asked;
    await palette.getByRole("button", { name: "Réessayer" }).click();
    // Asked again, with the retries of the app's client, which come at once here: more than once.
    await expect.poll(() => asked).toBeGreaterThan(before);
    await expect.element(palette.getByText("Les projets n'ont pas pu se charger.")).toBeVisible();
  });

  it("lists every shortcut on ?, and leaves the one-key ones off when the viewer says so", async () => {
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();

    setPreferences({ shortcuts: false });
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true }));
    // A key with Ctrl always works: once its palette shows, the render after « ? » has happened.
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
    );
    await expect.element(screen.getByRole("combobox")).toBeVisible();
    expect(screen.getByText("Raccourcis clavier").elements()).toEqual([]);
    await userEvent.keyboard("{Escape}");

    setPreferences({ shortcuts: true });
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true }));
    const sheet = screen.getByRole("dialog", { name: "Raccourcis clavier" });
    await expect.element(sheet).toBeVisible();
    // Every shortcut of the keymap, in its group, in its order.
    for (const group of KEYMAP_GROUPS) {
      const title = sheet
        .getByRole("heading", { name: i18n.t(`shell:shortcuts.groups.${group.name}`) })
        .element();
      const section = title.closest("section") ?? title.parentElement!;
      const said = [...section.querySelectorAll("dd")].map((item) => item.textContent?.trim());
      expect(said, group.name).toEqual(
        group.keys.map((key) => i18n.t(`shell:shortcuts.names.${key}`)),
      );
    }
  });

  it("follows the theme of the system while « Système » is chosen, and only then", async () => {
    const media = (scheme: "light" | "dark") => emulate("prefers-color-scheme", scheme);
    await renderApp("/");
    await media("light");
    setPreferences({ theme: "system" });
    await expect.poll(() => document.documentElement.classList.contains("dark")).toBe(false);
    await media("dark");
    await expect.poll(() => document.documentElement.classList.contains("dark")).toBe(true);

    setPreferences({ theme: "light" });
    await expect.poll(() => document.documentElement.classList.contains("dark")).toBe(false);
    await media("dark");
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("changes the theme and the density from the palette, and says when nothing matches", async () => {
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();

    ctrlK();
    await screen.getByRole("combobox").fill("Thème clair");
    await expect
      .element(screen.getByRole("option", { name: /Thème clair/ }))
      .toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => document.documentElement.classList.contains("dark")).toBe(false);
    expect(getPreferences().theme).toBe("light");

    ctrlK();
    await screen.getByRole("combobox").fill("confortable");
    await expect
      .element(screen.getByRole("option", { name: /Densité confortable/ }))
      .toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => document.documentElement.dataset.density).toBe("comfort");

    ctrlK();
    await screen.getByRole("combobox").fill("zzz rien de tel");
    await expect.element(screen.getByRole("dialog").getByText("Rien ne correspond.")).toBeVisible();
    expect(screen.getByRole("option").elements()).toEqual([]);
  });
});

describe("the title of the tab", () => {
  it("names each page, the most precise first", async () => {
    worker.use(
      getReadEnvironmentEngineMockHandler(engine),
      getListEnvironmentRunsMockHandler(runs),
      getListEnvironmentWorkflowsMockHandler(workflows),
      getReadEnvironmentRunMockHandler(run),
      getReadEnvironmentStepMockHandler(step),
    );
    const environment = `/projects/boutique/environments/local`;
    for (const [path, title] of [
      ["/", "Projets"],
      ["/settings", "Réglages"],
      [`/projects/boutique`, "Boutique"],
      [environment, "Tableau de bord · Local · Boutique"],
      [`${environment}/runs`, "Runs · Local"],
      [`${environment}/runs/${run.id}`, "fulfill-order · Échoué"],
      ["/an/old/link", "Page introuvable"],
    ] as const) {
      const screen = await renderApp(path);
      await expect.poll(() => document.title, { timeout: 2000 }).toBe(title);
      // The page of the test runner has a title of its own.
      const titles = [...document.querySelectorAll("title")]
        .map((element) => element.textContent)
        .filter((text) => text !== "Vitest Browser Tester");
      expect(titles, path).toEqual([title]);
      await screen.unmount();
    }
  });
});

describe("the home page", () => {
  /** What a pill shows, without what it says to a screen reader only. */
  const shown = (pill: Element) =>
    [...pill.children]
      .filter((part) => !part.classList.contains("sr-only"))
      .map((part) => part.textContent)
      .join("");

  it("lists the projects, each environment a pill that says how it is doing", async () => {
    const screen = await renderApp("/");
    const main = screen.getByRole("main");

    await expect.element(main.getByRole("link", { name: "Boutique", exact: true })).toBeVisible();
    const sentence = "Local : 3 échoués en 24 h, 2 en cours, 1 en attente d'un événement";
    const local = main.getByRole("link", { name: sentence });
    await expect.element(local).toBeVisible();
    // Its failures as a count on it, the whole in its tooltip; to its dashboard.
    await expect.poll(() => shown(local.element())).toBe("Local3");
    await expect.element(local).toHaveAttribute("title", sentence);
    await expect.element(local).toHaveAttribute("href", "/projects/boutique/environments/local");
    await expect
      .element(main.getByRole("link", { name: "Production : Injoignable : pas de réponse" }))
      .toBeVisible();
  });

  it("sets the dot, the name and the mark of each pill on one line, in the middle of it", async () => {
    const screen = await renderApp("/");
    const main = screen.getByRole("main");
    const local = main.getByRole("link", { name: /^Local : / });
    const production = main.getByRole("link", { name: /^Production : / });
    await expect.poll(() => shown(local.element())).toBe("Local3");
    await expect.poll(() => production.element().getAttribute("title")).toContain("Injoignable");

    const middle = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.top + box.height / 2;
    };
    for (const pill of [local.element(), production.element()]) {
      // The dot, the name, the count or the icon; the rest is for a screen reader.
      const parts = [...pill.children].filter((part) => !part.classList.contains("sr-only"));
      expect(parts).toHaveLength(3);
      for (const part of parts) {
        expect(
          Math.abs(middle(part) - middle(pill)),
          pill.getAttribute("title") ?? "",
        ).toBeLessThanOrEqual(1);
      }
    }
  });

  it("says when an environment has nothing running and nothing failed", async () => {
    worker.use(
      getReadEnvironmentHealthMockHandler(
        healthFrom({ ...up, runs: {}, recent: { hours: 24, runs: 4, failed: 0 } }),
      ),
    );
    const screen = await renderApp("/");

    const local = screen.getByRole("link", { name: "Local : Rien en cours, rien en échec" });
    await expect.element(local).toBeVisible();
    // No count on it.
    expect(shown(local.element())).toBe("Local");
  });

  it("says when an environment deploys no API: no runs to tell", async () => {
    worker.use(
      getReadEnvironmentHealthMockHandler({
        ...health,
        applications: [],
        environment: { state: "none" },
      }),
    );
    const screen = await renderApp("/");
    const main = screen.getByRole("main");

    await expect
      .poll(() => main.getByRole("link", { name: / : Aucune API déployée$/ }).elements().length)
      .toBe(2);
    expect(main.getByRole("link", { name: /Rien en cours, rien en échec/ }).elements()).toEqual([]);
  });

  it("counts the failures since the start for a project of revision 0", async () => {
    worker.use(
      getReadEnvironmentHealthMockHandler(
        healthFrom({
          ...up,
          runs: { failed: 7, completed: 90 },
          counts: "all",
          recent: null,
          revision: 0,
        }),
      ),
    );
    const screen = await renderApp("/");

    const local = screen.getByRole("main").getByRole("link", { name: "Local : 7 échoués" });
    await expect.element(local).toBeVisible();
    await expect.poll(() => shown(local.element())).toBe("Local7");
  });

  it("says when an environment can no longer be checked, not how it was", async () => {
    let down = false;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/health", () =>
        down
          ? HttpResponse.json({ statusCode: 500, message: "down" }, { status: 500 })
          : HttpResponse.json(
              healthFrom({ ...up, runs: {}, recent: { hours: 24, runs: 0, failed: 0 } }),
            ),
      ),
    );
    const screen = await renderApp("/");
    const main = screen.getByRole("main");
    await expect
      .element(main.getByRole("link", { name: "Local : Rien en cours, rien en échec" }))
      .toBeVisible();

    down = true;
    // Back to the tab: each environment is checked again.
    focusManager.setFocused(true);

    const failed = main.getByRole("link", {
      name: / : L'outil n'a pas pu vérifier cet environnement$/,
    });
    await expect.poll(() => failed.elements().length).toBe(2);
    expect(main.getByRole("link", { name: /Rien en cours, rien en échec/ }).elements()).toEqual([]);
  });

  it("guides the first project in three steps", async () => {
    worker.use(getListProjectsMockHandler({ projects: [] }));
    const screen = await renderApp("/");

    const guide = screen.getByRole("region", { name: "Créez votre premier projet" });
    await expect.element(guide).toBeVisible();
    expect(
      guide
        .getByRole("listitem")
        .elements()
        .map((step) => step.textContent),
    ).toEqual([
      "1 Créez un projet, avec ou sans dépôt",
      "2 Dessinez vos workflows dans l'éditeur",
      "3 Testez sur Local, puis déployez",
    ]);
    await expect
      .element(guide.getByRole("link", { name: "Créer un projet" }))
      .toHaveAttribute("href", "/projects/new");
    // Nothing to search yet.
    expect(screen.getByRole("searchbox").elements()).toEqual([]);
  });

  // A 503 is an answer: the sentence holds for it, as for no answer at all.
  it.each([
    ["an error", () => new HttpResponse(null, { status: 503 })],
    ["no answer", () => HttpResponse.error()],
  ])(
    "says the projects could not be read again after %s, for a reason of the tool, not of an environment",
    async (_name, failure) => {
      let down = false;
      worker.use(
        http.get("*/projects", () =>
          down ? failure() : HttpResponse.json({ projects: [project] }),
        ),
      );
      const screen = await renderApp("/");
      const main = screen.getByRole("main");
      await expect.element(main.getByRole("link", { name: "Boutique", exact: true })).toBeVisible();

      down = true;
      await screen.queryClient.refetchQueries({ queryKey: getListProjectsQueryKey() });

      const notice = main.getByText(/Les projets n'ont pas pu être relus/);
      await expect.element(notice).toBeVisible();
      expect(notice.element().closest('[role="status"]')?.textContent).toBe(
        "Les projets n'ont pas pu être relus : ils sont montrés tels qu'ils étaient. Le serveur de l'outil a renvoyé une erreur, ou n'a pas répondu.",
      );
      await expect.element(main.getByRole("link", { name: "Boutique", exact: true })).toBeVisible();
    },
  );

  it("asks for the projects four times, then says they could not load, and loads them on a retry", async () => {
    let failing = true;
    let asked = 0;
    worker.use(
      http.get("*/projects", () => {
        asked += 1;
        return failing
          ? new HttpResponse(null, { status: 503 })
          : HttpResponse.json({ projects: [project] });
      }),
    );
    const screen = await renderApp("/");

    await expect
      .element(screen.getByRole("main").getByRole("alert"))
      .toMatchTextContent(/n'ont pas pu se charger/);
    // The query client of the app asks a server that failed three times more (after a delay
    // that grows, which the tests leave out) before the page says it.
    expect(asked).toBe(4);
    failing = false;
    await screen.getByRole("main").getByRole("button", { name: "Réessayer" }).click();
    await expect
      .element(screen.getByRole("main").getByRole("link", { name: "Boutique", exact: true }))
      .toBeVisible();
  });
});
