// What every page stands on: the size of the text and of the targets, how words wrap, the colours
// of production, the motion of popups and dialogs, the title of the tab, the one live region of
// the copies, and the scroll kept on the way back.
import "./styles.css";
import { Menu } from "@base-ui/react/menu";
import { X } from "lucide-react";
import { useState } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";

import {
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentRunMockHandler,
  getReadEnvironmentStepMockHandler,
} from "#src/api/generated/api.msw";
import { CopyButton } from "#src/components/copy-button";
import { PageHeader } from "#src/components/page-header";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { IconButton } from "#src/components/ui/icon-button";
import { MenuPopup, MenuRoot, menuItem } from "#src/components/ui/menu";
import { Segmented } from "#src/components/ui/segmented";
import { Select } from "#src/components/ui/select";
import {
  applyPreferences,
  DEFAULT_PREFERENCES,
  getPreferences,
  setPreferences,
  usePreference,
} from "#src/lib/preferences";
import { LOCAL, manyRuns, PROJECT, project, RUN, run, step, workflows } from "#src/test-fixtures";
import { resetTestPreferences } from "#src/test-language";
import { mockApi, renderApp } from "#src/testing";

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getListEnvironmentRunsMockHandler(manyRuns(60)),
  getReadEnvironmentRunMockHandler(run),
  // The failed step a run opens on.
  getReadEnvironmentStepMockHandler(step),
);

afterEach(() => {
  resetTestPreferences();
  applyPreferences(getPreferences());
  delete document.documentElement.dataset.motionOff;
  vi.restoreAllMocks();
});

const transitions = () =>
  document.getAnimations().filter((animation) => animation instanceof CSSTransition);

/** The transitions of `element` and of what is inside it. */
const within = (element: Element) =>
  transitions().filter((transition) =>
    element.contains((transition.effect as KeyframeEffect | null)?.target ?? null),
  );

/**
 * Records, from now on, each property that starts to move: what a test reads of a motion, whatever
 * the load. A fade of 150 ms is often over, and gone from `document.getAnimations()`, by the time a
 * busy machine finds its element; its `transitionrun` was sent all the same. One that has not been
 * sent yet still runs. Returns what moved, or moves, in an element and in what is inside it: each
 * property once, sorted.
 */
function recordTransitions() {
  const runs: TransitionEvent[] = [];
  const record = (event: TransitionEvent) => void runs.push(event);
  document.addEventListener("transitionrun", record, true);
  onTestFinished(() => document.removeEventListener("transitionrun", record, true));
  return (element: Element) =>
    [
      ...new Set([
        ...runs
          .filter((run) => element.contains(run.target as Node))
          .map((run) => run.propertyName),
        ...within(element).map((transition) => transition.transitionProperty),
      ]),
    ].toSorted();
}

/**
 * The longest transition of `element`, in milliseconds, read from its style: the one it came in
 * with, a transition taking its duration from the style it goes to.
 */
const longest = (element: Element) =>
  Math.max(
    ...getComputedStyle(element)
      .transitionDuration.split(",")
      .map((time) => Number.parseFloat(time) * (time.trim().endsWith("ms") ? 1 : 1000)),
  );

describe("the text and the targets", () => {
  it("sizes the text from the choice of the viewer, in the style sheet", () => {
    const sizes = (["small", "medium", "large"] as const).map((textSize) => {
      applyPreferences({ ...DEFAULT_PREFERENCES, textSize });
      return getComputedStyle(document.documentElement).fontSize;
    });

    expect(sizes).toEqual(["14px", "15px", "16px"]);
    expect(document.documentElement.style.fontSize).toBe("");
  });

  it("gives an icon button a target of 24 px at least, whatever the size of the text", async () => {
    applyPreferences({ ...DEFAULT_PREFERENCES, textSize: "small" });
    const screen = await render(
      <IconButton label="Fermer">
        <X aria-hidden />
      </IconButton>,
    );

    const box = screen.getByRole("button", { name: "Fermer" }).element().getBoundingClientRect();
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(24);
  });

  it("names an icon button by its label, and gives its key from the keymap", async () => {
    const screen = await render(
      <IconButton label="Relire maintenant" shortcut="refresh">
        <X aria-hidden />
      </IconButton>,
    );

    const button = screen.getByRole("button", { name: "Relire maintenant", exact: true });
    await expect.element(button).toHaveAttribute("title", "Relire maintenant (R)");
    await expect.element(button).toHaveAttribute("aria-keyshortcuts", "R");
  });
});

describe("a long word", () => {
  it("never squeezes a column of a table below its longest word", async () => {
    // Narrower than its words in any font, that of the console or the one shown until it comes: no
    // column has room to spare. No hyphen, where a word may be cut.
    const screen = await render(
      <div style={{ width: 100 }}>
        <table>
          <tbody>
            <tr>
              <td>fulfillment</td>
              <td>Déclencheur</td>
              <td>12345</td>
            </tr>
          </tbody>
        </table>
      </div>,
    );

    for (const cell of screen.container.querySelectorAll("td")) {
      const range = document.createRange();
      range.selectNodeContents(cell);
      // One line each: a word is never cut letter by letter to make the table fit.
      expect(range.getClientRects(), cell.textContent ?? "").toHaveLength(1);
    }
  });

  it("still wraps when nothing else can, instead of widening the page", async () => {
    const screen = await render(<p style={{ width: 120 }}>{"x".repeat(80)}</p>);

    const paragraph = screen.container.querySelector("p")!;
    // A pixel more at most: Chrome rounds the letters of a line on Linux. Unwrapped, over 600.
    expect(paragraph.scrollWidth).toBeLessThanOrEqual(120 + 1);
  });

  it("keeps the scroll bar of the page in its place", () => {
    expect(getComputedStyle(document.documentElement).scrollbarGutter).toBe("stable");
  });
});

describe("production", () => {
  it("is marked in a colour of its own, never in the red of a failure", async () => {
    const screen = await render(
      <>
        <PageHeader crumbs={[{ label: "Production" }]} environment={{ name: "Production" }} />
        <span className="text-status-failed">Échoué</span>
      </>,
    );

    // The mark of the header: PROD, in Production only.
    const badge = screen.getByText("PROD", { exact: true }).element();
    const failed = screen.getByText("Échoué").element();
    expect(getComputedStyle(badge).color).not.toBe(getComputedStyle(failed).color);
    expect(getComputedStyle(badge).color).not.toBe(getComputedStyle(document.body).color);
  });
});

describe("the theme", () => {
  it("is drawn at once: no control fades to it on its own", async () => {
    applyPreferences({ ...DEFAULT_PREFERENCES, theme: "dark" });
    const screen = await render(<Button variant="outline">Réessayer</Button>);
    await expect.element(screen.getByRole("button")).toBeVisible();
    const moved = recordTransitions();

    applyPreferences({ ...DEFAULT_PREFERENCES, theme: "light" });

    expect(moved(document.documentElement)).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(moved(document.documentElement)).toEqual([]);
    expect(document.documentElement.dataset.switching).toBeUndefined();
  });
});

function RowMenu() {
  return (
    <MenuRoot>
      <Menu.Trigger render={<Button variant="outline" />}>Actions</Menu.Trigger>
      <MenuPopup>
        <Menu.Item className={menuItem}>Copier l'identifiant</Menu.Item>
      </MenuPopup>
    </MenuRoot>
  );
}

describe("a menu", () => {
  it("comes in with a short fade from its trigger, opened with a pointer", async () => {
    const screen = await render(<RowMenu />);
    const moved = recordTransitions();

    await screen.getByRole("button", { name: "Actions" }).click();

    const popup = screen.getByRole("menu");
    await expect.element(popup).toBeVisible();
    await expect.poll(() => moved(popup.element())).toEqual(["opacity", "scale"]);
    expect(longest(popup.element())).toBeLessThanOrEqual(150);
  });

  it("opens at once from the keyboard, and closes at once with Escape", async () => {
    const screen = await render(<RowMenu />);
    screen.getByRole("button", { name: "Actions" }).element().focus();
    const moved = recordTransitions();

    await userEvent.keyboard("{Enter}");

    const popup = screen.getByRole("menu");
    await expect.element(popup).toHaveAttribute("data-instant");
    const element = popup.element();
    expect(moved(element)).toEqual([]);
    await userEvent.keyboard("{Escape}");
    await expect.element(popup).not.toBeInTheDocument();
    expect(moved(element)).toEqual([]);
  });
});

describe("a segmented control", () => {
  it("keeps the width of its options in a column that stretches its children", async () => {
    const screen = await render(
      <form aria-label="Convention" className="flex w-[40rem] flex-col">
        <Segmented
          label="Convention"
          value="none"
          options={[
            { value: "none", label: "Aucune" },
            { value: "pattern", label: "Expression" },
          ]}
          onChange={() => {}}
        />
      </form>,
    );
    const form = screen.getByRole("form").element().getBoundingClientRect();
    const group = screen.getByRole("group").element().getBoundingClientRect();
    const last = screen.getByRole("button", { name: "Expression" }).element();

    expect(group.width).toBeLessThan(form.width / 2);
    expect(group.right).toBeCloseTo(last.getBoundingClientRect().right, -1);
  });

  it("shows the focus ring of an option at once: only the colours of a choice fade", async () => {
    await render(
      <Segmented
        label="Thème"
        value="dark"
        options={[
          { value: "dark", label: "Sombre" },
          { value: "light", label: "Clair" },
        ]}
        onChange={() => {}}
      />,
    );
    const moved = recordTransitions();

    await userEvent.tab();

    expect(document.activeElement?.textContent).toBe("Sombre");
    expect(moved(document.documentElement)).not.toContain("box-shadow");
  });

  it("slides its thumb under the next choice, which it was drawn under at once", async () => {
    function Theme() {
      const [value, setValue] = useState("dark");
      return (
        <Segmented
          label="Thème"
          value={value}
          options={[
            { value: "dark", label: "Sombre" },
            { value: "light", label: "Clair" },
            { value: "system", label: "Système" },
          ]}
          onChange={setValue}
        />
      );
    }
    const screen = await render(<Theme />);
    const thumb = () => document.querySelector<HTMLElement>("[data-slot=segmented-thumb]")!;
    const under = (name: string) => {
      const button = screen.getByRole("button", { name }).element() as HTMLElement;
      return `${button.offsetLeft}px ${button.offsetTop}px`;
    };

    await expect.poll(() => thumb()?.style.translate).toBe(under("Sombre"));
    await screen.getByRole("button", { name: "Système" }).click();

    await expect.poll(() => thumb().style.translate).toBe(under("Système"));
    expect(getComputedStyle(thumb()).transitionProperty).toContain("translate");
  });
});

describe("a control", () => {
  it("shows a pointer over a button and a select, and the arrow over one that is disabled", async () => {
    const screen = await render(
      <>
        <Button>Enregistrer</Button>
        <Button disabled>Supprimer</Button>
        <Select aria-label="Application">
          <option>API principale</option>
        </Select>
      </>,
    );
    const cursor = (element: Element) => getComputedStyle(element).cursor;

    expect(cursor(screen.getByRole("button", { name: "Enregistrer" }).element())).toBe("pointer");
    expect(cursor(screen.getByRole("combobox", { name: "Application" }).element())).toBe("pointer");
    expect(cursor(screen.getByRole("button", { name: "Supprimer" }).element())).not.toBe("pointer");
  });
});

describe("a dialog", () => {
  it("comes in with a short fade the first time too, though it mounts already open", async () => {
    const moved = recordTransitions();
    // As the palette and the sheet of shortcuts do: their code loads as they are first asked for.
    const screen = await render(
      <DialogShell open onOpenChange={() => {}} label="Palette">
        <p>Dedans</p>
      </DialogShell>,
    );

    const dialog = screen.getByRole("dialog", { name: "Palette" });
    await expect.element(dialog).toBeInTheDocument();
    const backdrop = document.querySelector(".motion-backdrop")!;
    await expect.poll(() => moved(dialog.element())).toEqual(["opacity", "scale"]);
    await expect.poll(() => moved(backdrop)).toEqual(["opacity"]);
    expect(longest(dialog.element())).toBeLessThanOrEqual(150);
    // And the focus in it from the first frame: typing is never held back.
    await expect.element(dialog).toHaveFocus();
  });

  // A dialog taller than the screen did not scroll: under « Nouveau workflow », 800 px high, its
  // buttons were out of reach; in the middle, its top was cut (2026-12-14).
  it("scrolls a dialog taller than the screen to its last button, placed high or in the middle", async () => {
    for (const placement of ["top", "center"] as const) {
      const pressed = vi.fn();
      const screen = await render(
        <DialogShell open onOpenChange={() => {}} label="Haute" placement={placement}>
          <input aria-label="Nom" />
          <div style={{ height: "150vh" }}>Dedans</div>
          <Button onClick={pressed}>Créer</Button>
        </DialogShell>,
      );
      const dialog = screen.getByRole("dialog", { name: "Haute" });
      await expect.element(dialog).toBeVisible();
      // Its first control takes the focus, high in it: nothing scrolls before it is measured.
      await expect.element(screen.getByRole("textbox", { name: "Nom" })).toHaveFocus();
      // Its top on the screen, never above it.
      expect(dialog.element().getBoundingClientRect().top, placement).toBeGreaterThanOrEqual(0);
      await screen.getByRole("button", { name: "Créer" }).click();
      expect(pressed, placement).toHaveBeenCalledOnce();
      await screen.unmount();
    }
  });

  it("closes at once from the keyboard: a key typed next never lands in it", async () => {
    let open = true;
    const screen = await render(
      <DialogShell open onOpenChange={(next) => (open = next)} label="Palette">
        <input aria-label="Chercher" autoFocus />
      </DialogShell>,
    );
    const dialog = screen.getByRole("dialog", { name: "Palette" });
    await expect.element(dialog).toBeVisible();
    // Its focus in it, as a viewer would type.
    await expect.element(screen.getByRole("textbox", { name: "Chercher" })).toHaveFocus();
    const element = dialog.element();

    await userEvent.keyboard("{Escape}");

    await expect.poll(() => open).toBe(false);
    await screen.rerender(
      <DialogShell open={false} onOpenChange={(next) => (open = next)} label="Palette">
        <input aria-label="Chercher" />
      </DialogShell>,
    );
    // Marked to go at once, or already gone (a busy machine may draw a frame in between).
    expect(element.hasAttribute("data-instant") || !element.isConnected).toBe(true);
    await expect.element(dialog).not.toBeInTheDocument();
    expect(transitions()).toEqual([]);
  });

  it("fades out, its backdrop with it, when closed with a pointer", async () => {
    let open = true;
    const shell = (isOpen: boolean) => (
      <DialogShell open={isOpen} onOpenChange={(next) => (open = next)} label="Palette">
        <p>Dedans</p>
      </DialogShell>
    );
    const screen = await render(shell(true));
    const dialog = screen.getByRole("dialog", { name: "Palette" });
    await expect.element(dialog).toBeVisible();
    // Past its entrance.
    await expect.poll(transitions).toEqual([]);

    await userEvent.click(document.body, { position: { x: 5, y: 5 } });
    expect(open).toBe(false);
    await screen.rerender(shell(false));

    expect(dialog.element().hasAttribute("data-instant")).toBe(false);
    await expect.element(dialog).not.toBeInTheDocument();
  });
});

describe("a preference", () => {
  it("renders again only the components that read it", async () => {
    let renders = 0;
    function Theme() {
      const theme = usePreference((preferences) => preferences.theme);
      return <span ref={() => void (renders += 1)}>{theme}</span>;
    }
    const screen = await render(<Theme />);
    await expect.element(screen.getByText("dark")).toBeVisible();
    const before = renders;

    setPreferences({ live: 0, tables: { runs: { order: [], hidden: [], sizes: {}, pinned: [] } } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(renders).toBe(before);

    setPreferences({ theme: "light" });
    await expect.element(screen.getByText("light")).toBeVisible();
  });
});

describe("the title of the tab", () => {
  it("is the page's, and the only one", async () => {
    await renderApp(`/projects/boutique/environments/local/runs`);

    await expect.poll(() => document.title).toBe("Runs · Local");
    // The page of the test runner has a title of its own.
    const titles = [...document.querySelectorAll("title")]
      .map((title) => title.textContent)
      .filter((title) => title !== "Vitest Browser Tester");
    expect(titles).toEqual(["Runs · Local"]);
  });

  it("names a page that says what is not there, or that failed, rather than the app", async () => {
    // An answer without its steps: the page of the run cannot render, the router shows its error.
    worker.use(getReadEnvironmentRunMockHandler({ ...run, steps: undefined as never }));
    for (const [path, title] of [
      [`/projects/${LOCAL}`, "Projet introuvable"],
      [`/projects/boutique/environments/${PROJECT}`, "Environnement introuvable · Boutique"],
      [`/projects/boutique/environments/local/runs/${RUN}`, "Erreur"],
    ] as const) {
      const screen = await renderApp(path);
      await expect.poll(() => document.title, { timeout: 2000 }).toBe(title);
      const titles = [...document.querySelectorAll("title")]
        .map((element) => element.textContent)
        .filter((text) => text !== "Vitest Browser Tester");
      expect(titles, path).toEqual([title]);
      await screen.unmount();
    }
  });
});

describe("a copy", () => {
  it("is said in a live region that was in the page before it: none is created as it comes", async () => {
    const regions = () => document.querySelectorAll('[role="status"][aria-live="polite"]');
    for (const region of regions()) {
      region.remove();
    }

    await renderApp("/");

    // Before any copy: a region added with its first notice may not be read.
    await expect.poll(() => regions().length).toBe(1);
    expect(regions()[0]!.textContent).toBe("");
  });

  it("says it in the one live region of the page, and shows it on its button", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const screen = await render(
      <>
        <CopyButton value="0198f0b2" label="Copier l'identifiant" />
        <CopyButton value="label" label="Copier la clé" />
      </>,
    );

    await screen.getByRole("button", { name: "Copier l'identifiant" }).click();

    expect(writeText).toHaveBeenCalledWith("0198f0b2");
    await expect
      .element(screen.getByRole("button", { name: "Copier l'identifiant" }))
      .toHaveAttribute("data-state", "copied");
    // One region for the page, none per button.
    expect(screen.container.querySelectorAll('[role="status"]')).toHaveLength(0);
    const regions = [...document.querySelectorAll('[role="status"][aria-live="polite"]')];
    expect(regions).toHaveLength(1);
    await expect.poll(() => regions[0]!.textContent).toBe("Copié");
  });
});

describe("the way back", () => {
  it("lands where the list was, not at its top", async () => {
    const screen = await renderApp(`/projects/boutique/environments/local/runs`);
    const rows = screen.getByRole("table", { name: "Runs" }).getByRole("row");
    await expect.element(rows.nth(60)).toBeInTheDocument();
    window.scrollTo(0, 900);
    const scrolled = window.scrollY;
    expect(scrolled).toBeGreaterThan(0);

    await rows.nth(40).dblClick();
    await expect
      .element(screen.getByRole("heading", { name: /fulfill-order/, level: 1 }))
      .toBeVisible();
    screen.router.history.back();

    await expect.element(rows.nth(60)).toBeInTheDocument();
    await expect.poll(() => window.scrollY).toBe(scrolled);
  });
});
