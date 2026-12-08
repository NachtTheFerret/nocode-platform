// The shell at every width: the sidebar from a laptop, a drawer below; a header on one line; a
// palette that fills a phone; dialogs that scroll inside; pages never wider than the screen.
import "./styles.css";
import type { EnvironmentProblem } from "@repo/schemas";
import { focusManager } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { page as browser, cdp, userEvent } from "vitest/browser";

import {
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentEngineMockHandler,
  getReadEnvironmentHealthMockHandler,
  getReadEnvironmentRunMockHandler,
  getReadEnvironmentStepMockHandler,
} from "#src/api/generated/api.msw";
import { getPreferences, setPreferences } from "#src/lib/preferences";
import { PROBLEM_SHORT } from "#src/lib/runs";
import {
  engine,
  health,
  healthFrom,
  LOCAL,
  project,
  RUN,
  run,
  runs,
  step,
  workflows,
} from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  // The overview reads the health: Production refuses the key of its API.
  getReadEnvironmentHealthMockHandler(({ params }) =>
    params.environmentId === LOCAL
      ? health
      : healthFrom({ state: "refused", message: "The admin API refuses this key" }),
  ),
  getReadEnvironmentEngineMockHandler(engine),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getListEnvironmentRunsMockHandler(runs),
  getReadEnvironmentRunMockHandler(run),
  getReadEnvironmentStepMockHandler(step),
);

afterEach(() => {
  focusManager.setFocused(undefined);
});

/** The screen of the test, `width` by `height`, until the test ends. */
async function screenOf(width: number, height: number) {
  await browser.viewport(width, height);
  onTestFinished(() => browser.viewport(1280, 800));
}

const overview = `/projects/boutique/environments/local`;

/** What `--header-h` comes to here: the height every sticky offset reads. */
function headerHeight() {
  const probe = document.createElement("div");
  probe.style.height = "var(--header-h)";
  document.body.append(probe);
  const height = probe.getBoundingClientRect().height;
  probe.remove();
  return height;
}

const inside = (container: Element) => container.contains(document.activeElement);

describe("the navigation on a phone", () => {
  it("is a drawer opened from the header, which takes the focus and keeps Tab inside", async () => {
    await screenOf(390, 844);
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();
    // No sidebar beside the page, nor any of its reads.
    expect(screen.getByRole("navigation", { name: "Navigation" }).elements()).toEqual([]);

    await screen.getByRole("button", { name: "Ouvrir la navigation" }).click();

    const drawer = screen.getByRole("dialog", { name: "Navigation" });
    await expect.element(drawer).toBeVisible();
    await expect.element(drawer).toHaveAttribute("aria-modal", "true");
    // Out of reach of a screen reader too.
    expect(screen.container.closest('[inert], [aria-hidden="true"]')).not.toBeNull();
    await expect.element(drawer.getByRole("link", { name: "Tableau de bord" })).toBeVisible();
    await expect.poll(() => inside(drawer.element())).toBe(true);
    for (let tab = 0; tab < 12; tab += 1) {
      await userEvent.keyboard("{Tab}");
      expect(inside(drawer.element()), `after ${tab + 1} Tab`).toBe(true);
    }
  });

  it("closes on a link, the focus on the heading of the new page", async () => {
    await screenOf(390, 844);
    const screen = await renderApp("/");
    await screen.getByRole("button", { name: "Ouvrir la navigation" }).click();
    const drawer = screen.getByRole("dialog", { name: "Navigation" });

    await drawer.getByRole("link", { name: "Vue du projet" }).click();

    const heading = screen.getByRole("heading", { name: "Boutique", level: 1 });
    await expect.element(drawer).not.toBeInTheDocument();
    await expect.element(heading).toHaveFocus();
  });

  it("leaves the keys of the page working once it is gone: its focus is not kept in a dialog", async () => {
    await screenOf(390, 844);
    const screen = await renderApp("/");
    await screen.getByRole("button", { name: "Ouvrir la navigation" }).click();
    const drawer = screen.getByRole("dialog", { name: "Navigation" });
    await drawer.getByRole("link", { name: "Vue du projet" }).click();
    await expect.element(screen.getByRole("heading", { name: "Boutique", level: 1 })).toHaveFocus();

    // A key of one letter is ignored while the focus is in a dialog.
    await userEvent.keyboard("gs");

    await expect.element(screen.getByRole("heading", { name: "Réglages", level: 1 })).toBeVisible();
  });

  it("closes on a link to the page it is on, the focus back on its button", async () => {
    await screenOf(390, 844);
    const screen = await renderApp("/projects/boutique");
    await expect.element(screen.getByRole("heading", { name: "Boutique", level: 1 })).toBeVisible();
    const button = screen.getByRole("button", { name: "Ouvrir la navigation" });
    await button.click();
    const drawer = screen.getByRole("dialog", { name: "Navigation" });

    await drawer.getByRole("link", { name: "Vue du projet" }).click();

    await expect.element(drawer).not.toBeInTheDocument();
    await expect.element(button).toHaveFocus();
  });

  it("closes on Escape and on the backdrop, the focus back on its button", async () => {
    await screenOf(390, 844);
    const screen = await renderApp("/");
    const button = screen.getByRole("button", { name: "Ouvrir la navigation" });
    const drawer = screen.getByRole("dialog", { name: "Navigation" });

    await button.click();
    await expect.element(drawer).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(drawer).not.toBeInTheDocument();
    await expect.element(button).toHaveFocus();

    await button.click();
    await expect.element(drawer).toBeVisible();
    // Outside the drawer, at the right of the screen: what covers the page there.
    const cover = drawer.element().parentElement!;
    await userEvent.click(cover, { position: { x: cover.clientWidth - 10, y: 400 } });
    await expect.element(drawer).not.toBeInTheDocument();
    await expect.element(button).toHaveFocus();
  });

  it("keeps the page behind it where it was, and where it was once it is gone", async () => {
    await screenOf(390, 500);
    const screen = await renderApp(`/projects/boutique`);
    const heading = screen.getByRole("heading", { name: "Boutique", level: 1 });
    await expect.element(heading).toBeVisible();
    // Down the page: the drawer must not take it back to its top. The view of a project scrolls
    // 142 px here, since its last failures went.
    window.scrollTo(0, 100);
    await expect.poll(() => window.scrollY).toBe(100);
    // Read from the page: behind the modal drawer, it is out of reach of the roles.
    const at = () => document.querySelector("main h1")!.getBoundingClientRect().top;
    const top = at();
    // From the keyboard: a click of the test would first scroll its button into view.
    screen.getByRole("button", { name: "Ouvrir la navigation" }).element().focus();
    await userEvent.keyboard("{Enter}");
    const drawer = screen.getByRole("dialog", { name: "Navigation" });
    await expect.element(drawer).toBeVisible();

    await userEvent.wheel(document.body, { delta: { y: 400 }, times: 3 });

    expect(at()).toBeCloseTo(top, 0);
    await userEvent.keyboard("{Escape}");
    await expect.element(drawer).not.toBeInTheDocument();
    expect(window.scrollY).toBe(100);
  });

  it("shows everything, whatever fold of the sidebar the viewer keeps", async () => {
    await screenOf(390, 844);
    const screen = await renderApp("/");
    setPreferences({ sidebar: "closed" });

    await screen.getByRole("button", { name: "Ouvrir la navigation" }).click();

    const drawer = screen.getByRole("dialog", { name: "Navigation" });
    await expect.element(drawer.getByRole("link", { name: "Vue du projet" })).toBeVisible();
    // The settings of the tool, at the bottom: those of the environment are named after it.
    await expect.element(drawer.getByRole("link", { name: "Réglages", exact: true })).toBeVisible();
    await expect
      .element(drawer.getByRole("button", { name: "Fermer la navigation" }))
      .toBeVisible();
    expect(drawer.getByRole("button", { name: /barre latérale/ }).elements()).toEqual([]);
  });

  it("opens and closes with Ctrl B, which leaves the fold of the sidebar as it was", async () => {
    await screenOf(390, 844);
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();
    const ctrlB = () =>
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true }),
      );

    ctrlB();
    const drawer = screen.getByRole("dialog", { name: "Navigation" });
    await expect.element(drawer).toBeVisible();
    ctrlB();
    await expect.element(drawer).not.toBeInTheDocument();
    expect(getPreferences().sidebar).toBe("open");
  });

  it("goes to the palette from « Aller à… », and back to its button after", async () => {
    await screenOf(390, 844);
    const screen = await renderApp("/");
    const button = screen.getByRole("button", { name: "Ouvrir la navigation" });
    await button.click();
    const drawer = screen.getByRole("dialog", { name: "Navigation" });

    await drawer.getByRole("button", { name: /Aller à un projet/ }).click();

    await expect.element(drawer).not.toBeInTheDocument();
    await expect.element(screen.getByRole("combobox")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("combobox")).not.toBeInTheDocument();
    await expect.element(button).toHaveFocus();
  });

  it("gives way to the sidebar when the screen gets wide enough for it", async () => {
    await screenOf(390, 844);
    const screen = await renderApp("/");
    await screen.getByRole("button", { name: "Ouvrir la navigation" }).click();
    const drawer = screen.getByRole("dialog", { name: "Navigation" });
    await expect.element(drawer).toBeVisible();

    // A tablet turned.
    await browser.viewport(1280, 800);

    await expect.element(drawer).not.toBeInTheDocument();
    await expect.element(screen.getByRole("navigation", { name: "Navigation" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Ouvrir la navigation" }).elements()).toEqual([]);
  });

  it("leaves the whole width to the page of a tablet held upright", async () => {
    await screenOf(768, 1024);
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();

    expect(screen.getByRole("main").element().getBoundingClientRect().left).toBe(0);
    await expect
      .element(screen.getByRole("button", { name: "Ouvrir la navigation" }))
      .toBeVisible();
  });

  it("is the sidebar from a tablet held sideways", async () => {
    await screenOf(1024, 768);
    const screen = await renderApp("/");

    await expect.element(screen.getByRole("navigation", { name: "Navigation" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Ouvrir la navigation" }).elements()).toEqual([]);
  });
});

describe("the motion of the drawer", () => {
  const transitions = (within: Element) =>
    document
      .getAnimations()
      .filter(
        (animation): animation is CSSTransition =>
          animation instanceof CSSTransition &&
          within.contains((animation.effect as KeyframeEffect | null)?.target ?? null),
      );

  it("slides in from a tap in at most 220 ms, and goes at once with Escape", async () => {
    await screenOf(390, 844);
    const screen = await renderApp("/");
    // The motion of the app, which the other tests turn off.
    delete document.documentElement.dataset.motionOff;
    await screen.getByRole("button", { name: "Ouvrir la navigation" }).click();
    const drawer = screen.getByRole("dialog", { name: "Navigation" });
    await expect.element(drawer).toBeVisible();

    const moving = transitions(drawer.element());
    expect(moving.map((transition) => transition.transitionProperty)).toContain("translate");
    expect(
      moving.every((transition) => Number(transition.effect?.getTiming().duration) <= 220),
    ).toBe(true);
    await expect.poll(() => transitions(drawer.element())).toEqual([]);
    const popup = drawer.element();
    // The backdrop, beside the box the drawer slides in.
    const backdrop = popup.parentElement!.previousElementSibling!;

    await userEvent.keyboard("{Escape}");

    expect([...transitions(popup), ...transitions(backdrop)]).toEqual([]);
    await expect.poll(() => popup.isConnected).toBe(false);
  });
});

describe("the header", () => {
  it("holds on one line on a phone: the parent and the page, the environment, its action", async () => {
    await screenOf(360, 740);
    const screen = await renderApp(overview);
    await expect
      .element(screen.getByRole("heading", { name: "Tableau de bord", level: 1 }))
      .toBeVisible();
    // In the main landmark, a header is no banner.
    const header = screen.getByRole("main").element().querySelector("header")!;

    expect(header.getBoundingClientRect().height).toBeCloseTo(headerHeight(), 0);
    const crumbs = screen.getByRole("navigation", { name: "Fil d'Ariane" });
    // The environment of the page, which opens the others, then the page.
    await expect
      .element(
        crumbs.getByRole("button", { name: "Environnement Local : changer d'environnement" }),
      )
      .toBeVisible();
    await expect.element(crumbs.getByText("Tableau de bord")).toBeVisible();
    expect(crumbs.getByRole("link", { name: "Projets" }).elements()).toEqual([]);
    await expect
      .element(screen.getByRole("main").getByRole("link", { name: "Réglages" }))
      .toBeVisible();
    // Everything in it is inside it, nothing pushed out at the right.
    for (const element of header.querySelectorAll("a, button, [aria-current]")) {
      const box = element.getBoundingClientRect();
      if (box.width === 0) {
        continue;
      }
      expect(box.right, element.textContent ?? "").toBeLessThanOrEqual(360);
      expect(box.bottom, element.textContent ?? "").toBeLessThanOrEqual(
        header.getBoundingClientRect().bottom,
      );
    }
  });

  it("reads on a phone the health of the page's environment only: the others are in a menu", async () => {
    await screenOf(360, 740);
    const asked: string[] = [];
    worker.use(
      getReadEnvironmentHealthMockHandler(({ params }) => {
        asked.push(params.environmentId as string);
        return health;
      }),
    );
    const screen = await renderApp(overview);

    await expect
      .element(screen.getByRole("region", { name: "Santé" }).getByText("Répond"))
      .toBeVisible();
    await expect
      .element(
        screen.getByRole("button", { name: "Environnement Local : changer d'environnement" }),
      )
      .toBeVisible();
    expect(screen.getByRole("list", { name: "Environnement" }).elements()).toEqual([]);
    expect(new Set(asked)).toEqual(new Set([LOCAL]));
  });

  it("puts the environments in a menu below 1 280 px, where they would squeeze the crumbs", async () => {
    await screenOf(1024, 768);
    const screen = await renderApp(overview);

    await expect
      .element(
        screen.getByRole("button", { name: "Environnement Local : changer d'environnement" }),
      )
      .toBeVisible();
    expect(screen.getByRole("list", { name: "Environnement" }).elements()).toEqual([]);

    await screenOf(1280, 800);
    await expect.element(screen.getByRole("list", { name: "Environnement" })).toBeVisible();
  });
});

describe("the sidebar on a touch screen", () => {
  // A finger has no tooltip: why an application does not answer is a word or two under its name,
  // which must hold whole on its line, at 1 024 px beside the page and in the drawer of a phone.
  const shorts = Object.entries(PROBLEM_SHORT) as [EnvironmentProblem, string][];
  const applications = shorts.map(([state], index) => ({
    id: `0198f0b2-0000-7000-8000-0000000001${String(index).padStart(2, "0")}`,
    slug: `app-${index + 1}`,
    name: `Application ${index + 1}`,
    type: "api" as const,
    group: null,
    missingSince: null,
    upcoming: false,
    state,
  }));
  const local = {
    ...project.environments[0]!,
    deployments: applications.map(({ id }) => ({
      applicationId: id,
      url: "https://api.boutique.example",
      keySetAt: null,
    })),
  };

  /** The words under the names of the applications, as the sidebar draws them on a touch screen. */
  const reasonsIn = (sidebar: Element) =>
    [...sidebar.querySelectorAll("li span[aria-hidden].pointer-coarse\\:block")].map((reason) => {
      const range = document.createRange();
      range.selectNodeContents(reason);
      return {
        text: reason.textContent,
        lines: new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size,
        cut: reason.scrollWidth > reason.clientWidth,
      };
    });

  for (const [width, height, where] of [
    [1024, 768, "beside the page"],
    [390, 844, "in the drawer"],
  ] as const) {
    it(`says why each application does not answer, whole under its name ${where} at ${width} px`, async () => {
      await screenOf(width, height);
      // A touch screen, as Playwright makes one (`hasTouch`): its pointer is coarse.
      await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      onTestFinished(async () => {
        await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: false });
      });
      expect(matchMedia("(pointer: coarse)").matches, "a touch screen").toBe(true);
      worker.use(
        getListProjectsMockHandler({
          projects: [
            {
              ...project,
              applications: applications.map(({ state: _state, ...application }) => application),
              environments: [local],
            },
          ],
        }),
        http.get("*/projects/:projectId/environments/:environmentId/health", () =>
          HttpResponse.json({
            ...health,
            applications: applications.map(({ id, state }) => ({
              applicationId: id,
              state,
              message: "what the admin API said",
              self: null,
              revision: 2,
              http: null,
              figures: null,
            })),
          }),
        ),
      );
      const screen = await renderApp("/projects/boutique/environments/local");
      let sidebar = screen.getByRole("navigation", { name: "Navigation" });
      if (width < 1024) {
        await screen.getByRole("button", { name: "Ouvrir la navigation" }).click();
        sidebar = screen.getByRole("dialog", { name: "Navigation" });
      }
      await expect.element(sidebar.getByText("Clé refusée", { exact: true })).toBeVisible();

      const reasons = reasonsIn(sidebar.element());
      expect(reasons.map(({ text }) => text)).toEqual(shorts.map(([, short]) => short));
      for (const { text, lines, cut } of reasons) {
        expect({ lines, cut }, `« ${text} »`).toEqual({ lines: 1, cut: false });
      }
    });
  }
});

describe("an environment that refuses its key", () => {
  it("says it in French, gives the detail of the API, and the ways to mend it, not to its runs", async () => {
    const screen = await renderApp(`/projects/boutique/environments/production`);
    const alert = screen.getByRole("main").getByRole("alert");
    await expect.element(alert).toBeVisible();

    const text = alert.element().textContent;
    expect(text).toMatch(/^Clé refusée : vérifiez la clé ADMIN_API_KEY/);
    expect(text).toContain("Détail technique : The admin API refuses this key");
    await expect.element(alert.getByRole("button", { name: "Réessayer" })).toBeVisible();
    await alert.getByRole("link", { name: "Ouvrir les réglages" }).click();
    await expect
      .element(
        screen.getByRole("heading", { name: "Modifier l'environnement Production", level: 1 }),
      )
      .toBeVisible();
  });

  it("offers no way to runs that could only fail to load", async () => {
    const screen = await renderApp(`/projects/boutique/environments/production`);
    await expect.element(screen.getByRole("main").getByRole("alert")).toBeVisible();

    expect(screen.getByRole("link", { name: "Tous les runs" }).elements()).toEqual([]);
  });
});

describe("the palette", () => {
  it("fills the screen of a phone, and closes from its own button", async () => {
    await screenOf(390, 844);
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();
    await screen.getByRole("button", { name: "Ouvrir la navigation" }).click();
    await screen.getByRole("button", { name: /Aller à un projet/ }).click();

    const palette = screen.getByRole("dialog", { name: "Palette de commandes" });
    await expect.element(palette).toBeVisible();
    // The screen, as much of it as a fixed element gets: the test browser keeps the gutter of its
    // scroll bar, which a phone draws over the page.
    const screenBox = (element: Element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return [left, top, width, height];
    };
    const probe = document.createElement("div");
    probe.style.cssText = "position: fixed; inset: 0";
    document.body.append(probe);
    const whole = screenBox(probe);
    probe.remove();
    expect(screenBox(palette.element())).toEqual(whole);
    expect(whole[3]).toBe(844);

    await palette.getByRole("button", { name: "Fermer" }).click();
    await expect.element(palette).not.toBeInTheDocument();
  });

  it("is a box in the middle from a tablet", async () => {
    await screenOf(768, 1024);
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
    );

    const palette = screen.getByRole("dialog", { name: "Palette de commandes" });
    await expect.element(palette).toBeVisible();
    expect(palette.element().getBoundingClientRect().width).toBeLessThan(768);
    expect(palette.getByRole("button", { name: "Fermer" }).elements()).toEqual([]);
  });
});

describe("the sheet of shortcuts", () => {
  it("scrolls inside on a phone held sideways, its close button in sight", async () => {
    await screenOf(740, 360);
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true }));

    const sheet = screen.getByRole("dialog", { name: "Raccourcis clavier" });
    await expect.element(sheet).toBeVisible();
    const box = sheet.element().getBoundingClientRect();
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.bottom).toBeLessThanOrEqual(360);
    expect(sheet.element().scrollHeight).toBeGreaterThan(sheet.element().clientHeight);
    const close = sheet.getByRole("button", { name: "Fermer" }).element().getBoundingClientRect();
    expect(close.top).toBeGreaterThanOrEqual(0);
    expect(close.bottom).toBeLessThanOrEqual(360);
  });

  it("opens with the focus on its title, no ring on its close button until Tab brings it there", async () => {
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();

    await userEvent.keyboard("?");

    const sheet = screen.getByRole("dialog", { name: "Raccourcis clavier" });
    await expect.element(sheet).toBeVisible();
    const close = sheet.getByRole("button", { name: "Fermer" }).element();
    await expect.element(sheet.getByRole("heading", { name: "Raccourcis clavier" })).toHaveFocus();
    expect(document.querySelector(":focus-visible")).not.toBe(close);
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement).toBe(close);
    expect(close.matches(":focus-visible")).toBe(true);
  });

  it("puts the keys of every group in one column", async () => {
    const screen = await renderApp("/");
    await expect.element(screen.getByRole("heading", { name: "Projets", level: 1 })).toBeVisible();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true }));
    const sheet = screen.getByRole("dialog", { name: "Raccourcis clavier" });
    await expect.element(sheet).toBeVisible();

    const starts = new Set(
      [...sheet.element().querySelectorAll("dd")].map((dd) =>
        Math.round(dd.getBoundingClientRect().left),
      ),
    );
    expect(starts.size).toBe(1);
  });
});

describe("the pages of the shell", () => {
  it("are never wider than a phone", async () => {
    for (const width of [360, 390]) {
      await screenOf(width, 800);
      for (const [path, title] of [
        ["/", "Projets"],
        [`/projects/boutique`, "Boutique"],
        ["/settings", "Réglages"],
        ["/an/old/link", "Page introuvable"],
      ] as const) {
        const screen = await renderApp(path);
        await expect.element(screen.getByRole("heading", { name: title, level: 1 })).toBeVisible();
        // What the checks of the environments bring.
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(document.documentElement.scrollWidth, `${path} at ${width}`).toBeLessThanOrEqual(
          width,
        );
        await screen.unmount();
      }
    }
  });

  it("keeps each choice of the settings on one line on a phone", async () => {
    await screenOf(360, 800);
    const screen = await renderApp("/settings");
    await expect.element(screen.getByRole("heading", { name: "Réglages", level: 1 })).toBeVisible();

    for (const group of screen.getByRole("group").elements()) {
      const tops = new Set(
        [...group.querySelectorAll("button")].map((button) => button.getBoundingClientRect().top),
      );
      expect(tops.size, group.getAttribute("aria-label") ?? "").toBe(1);
      expect(group.getBoundingClientRect().right).toBeLessThanOrEqual(360);
    }
  });
});

describe("a page with nothing to show but why", () => {
  /** Where `heading` stands: its block, the room under the header, and its icon. */
  async function stateOf(screen: Awaited<ReturnType<typeof renderApp>>, heading: string) {
    const title = screen.getByRole("heading", { level: 1, name: heading });
    await expect.element(title).toBeVisible();
    const main = screen.getByRole("main").element();
    const header = main.querySelector("header")!.getBoundingClientRect();
    const block = title.element().closest("[data-state-block]")!;
    return {
      main: main.getBoundingClientRect(),
      room: { top: header.bottom, bottom: window.innerHeight },
      block: block.getBoundingClientRect(),
      icon: block.querySelector("svg")!.getBoundingClientRect(),
      title: title.element().getBoundingClientRect(),
    };
  }

  it("stands in the middle of the page under its header, its icon large over its heading", async () => {
    for (const [width, height] of [
      [1440, 900],
      [390, 800],
    ] as const) {
      await screenOf(width, height);
      for (const [path, heading] of [
        ["/nulle-part", "Page introuvable"],
        ["/projects/nulle-part", "Projet introuvable"],
        ["/projects/boutique/environments/nulle-part", "Environnement introuvable"],
        [`${overview}/runs/0198f0b2-0000-7000-8000-0000000000ff`, "Run introuvable"],
      ] as const) {
        if (path.includes("/runs/")) {
          worker.use(
            http.get("*/runs/:runId", () =>
              HttpResponse.json({ statusCode: 404, message: "Not found" }, { status: 404 }),
            ),
          );
        }
        const screen = await renderApp(path);
        const { main, room, block, icon, title } = await stateOf(screen, heading);
        const where = `${path} at ${width}`;

        expect((block.left + block.right) / 2, where).toBeCloseTo((main.left + main.right) / 2, 0);
        expect((block.top + block.bottom) / 2, where).toBeCloseTo((room.top + room.bottom) / 2, 0);
        expect(icon.bottom, where).toBeLessThanOrEqual(title.top);
        expect(icon.height, where).toBeGreaterThanOrEqual(24);
        // The way back, a button of its own under the words.
        const back = screen.getByRole("main").getByRole("link", { name: /^Revenir/ });
        expect(back.element().getBoundingClientRect().top, where).toBeGreaterThan(title.bottom);
        await screen.unmount();
      }
    }
  });

  it("says, in the middle of the page, that the projects could not be read, with a retry", async () => {
    await screenOf(1440, 900);
    worker.use(http.get("*/projects", () => new HttpResponse(null, { status: 503 })));
    const screen = await renderApp(`${overview}/runs`);

    const alert = screen.getByRole("main").getByRole("alert");
    await expect.element(alert).toMatchTextContent(/Les runs n'ont pas pu se charger\./);
    const { main, room, block } = await stateOf(screen, "Runs");
    expect((block.left + block.right) / 2).toBeCloseTo((main.left + main.right) / 2, 0);
    expect((block.top + block.bottom) / 2).toBeCloseTo((room.top + room.bottom) / 2, 0);
    await expect.element(alert.getByRole("button", { name: "Réessayer" })).toBeVisible();
  });
});

describe("the frame of a page", () => {
  /**
   * Each page, its heading, its frame (the narrow column of a page to read, or the one column of
   * every page of the console, at most 100rem), and whether it has crumbs: a page with nothing
   * above it has none, its heading names it.
   */
  const PAGES: { path: string; heading: RegExp; column: "narrow" | "console"; trail: boolean }[] = [
    { path: "/", heading: /^Projets$/, column: "console", trail: false },
    { path: "/settings", heading: /^Réglages$/, column: "narrow", trail: false },
    { path: "/nulle-part", heading: /^Page introuvable$/, column: "narrow", trail: false },
    { path: `/projects/boutique`, heading: /^Boutique$/, column: "console", trail: true },
    { path: overview, heading: /^Tableau de bord$/, column: "console", trail: true },
    { path: `${overview}/runs`, heading: /^Runs$/, column: "console", trail: true },
    { path: `${overview}/runs?run=${RUN}`, heading: /^Runs$/, column: "console", trail: true },
    { path: `${overview}/runs/${RUN}`, heading: /^fulfill-order/, column: "console", trail: true },
  ];

  for (const sidebar of ["open", "closed"] as const) {
    it(`starts every page of the console where the home page starts beside the sidebar ${sidebar === "open" ? "open" : "folded"}, centres a page to read, and spans its bar across the page`, async () => {
      for (const width of [1280, 1440, 1920]) {
        await screenOf(width, 900);
        /** Where the column of the home page is, at this width. */
        let home: DOMRect | undefined;
        for (const { path, heading, column, trail } of PAGES) {
          setPreferences({ sidebar });
          const screen = await renderApp(path, { keepPreferences: true });
          const title = screen.getByRole("heading", { level: 1, name: heading });
          await expect.element(title).toBeVisible();
          const where = `${path} at ${width}, sidebar ${sidebar}`;
          const main = screen.getByRole("main").element().getBoundingClientRect();
          const h1 = title.element();
          // What holds the heading: the body of the page, or what lays it out beside a pane.
          const box = [...screen.getByRole("main").element().children]
            .find((child) => child.contains(h1))!
            .getBoundingClientRect();
          const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
          // Centred beside the sidebar, at most so wide.
          expect(box.width, where).toBeLessThanOrEqual(
            (column === "narrow" ? 48 : 100) * rem + 0.5,
          );
          expect(
            Math.abs(box.left - main.left - (main.right - box.right)),
            where,
          ).toBeLessThanOrEqual(1);
          if (column === "console") {
            home ??= box;
            expect(box.left, `${where}: the left edge of the home page`).toBeCloseTo(home.left, 0);
            expect(box.right, `${where}: the right edge of the home page`).toBeCloseTo(
              home.right,
              0,
            );
          }
          // The bar spans the page, however wide: its crumbs at its left edge, what acts at its
          // right edge, both 1.5rem in.
          const line = screen.getByRole("main").element().querySelector("header > div")!;
          const crumbs = screen.getByRole("navigation", { name: "Fil d'Ariane" });
          if (trail) {
            const crumb = crumbs.element().querySelector("li")!;
            expect(crumb.getBoundingClientRect().left - main.left, where).toBeCloseTo(1.5 * rem, 0);
          } else {
            expect(crumbs.query(), `${where}: no crumb`).toBeNull();
          }
          expect(
            main.right - line.lastElementChild!.getBoundingClientRect().right,
            where,
          ).toBeCloseTo(1.5 * rem, 0);
          await screen.unmount();
        }
      }
    });
  }
});
