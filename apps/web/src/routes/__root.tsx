import {
  createRootRoute,
  Outlet,
  useNavigate,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { AppSidebar, NavigationDrawer, type Opens } from "#src/components/app-sidebar";
import { showLanguage } from "#src/i18n/i18n";
import { announce, prepareAnnouncements } from "#src/lib/announce";
import { deferred, whenIdle } from "#src/lib/deferred";
import { pageHeading } from "#src/lib/focus";
import { KEYMAP, type Shortcut, useShortcut } from "#src/lib/keymap";
import {
  type EnvironmentSlugs,
  fluxLink,
  homeLink,
  overviewLink,
  runsLink,
  settingsLink,
  useEnvironmentSlugs,
  workflowsLink,
} from "#src/lib/links";
import { useWide } from "#src/lib/media";
import {
  closeNavigationThen,
  navigation,
  navigationTrigger,
  toggleNavigation,
} from "#src/lib/navigation";
import {
  applyPreferences,
  getPreferences,
  setPreferences,
  usePreference,
} from "#src/lib/preferences";

// The palette and the sheet of shortcuts come after Ctrl K or ?, not with the first page: their
// code loads when the browser is idle, or when they are first asked for; asked for again after it
// failed to.
const { preload: preloadPalette, Deferred: CommandPalette } = deferred(() =>
  import("#src/components/command-palette").then((module) => module.CommandPalette),
);
const { preload: preloadShortcuts, Deferred: ShortcutsDialog } = deferred(() =>
  import("#src/components/shortcuts-dialog").then((module) => module.ShortcutsDialog),
);

export const Route = createRootRoute({
  component: Layout,
});

/**
 * Whether a dialog was ever opened, and whether it is open now: once mounted, it stays, so that it
 * closes with its own motion and its own reset. It gives the focus back to what had it, unless that
 * is gone (a drawer it was opened from): then to the heading of the page; to the heading of the new
 * page too when it went to another one, which the layout could not focus while it had the focus.
 * One whose code could not load is unmounted (`fail`), with `failure` said: asked for again, it
 * loads anew; the focus never left.
 */
function useDialogState(failure: string) {
  const router = useRouter();
  const [state, setState] = useState({ mounted: false, open: false });
  const fail = () => {
    setState({ mounted: false, open: false });
    announce(failure);
  };
  const back = useRef<{ element: Element | null; page: string | undefined } | null>(null);
  const setOpen = (open: boolean | ((open: boolean) => boolean), returnTo?: HTMLElement | null) => {
    const next = typeof open === "function" ? open(state.open) : open;
    if (next && !state.open) {
      back.current = {
        element: returnTo ?? document.activeElement,
        page: router.state.resolvedLocation?.pathname,
      };
    }
    setState((before) => ({ mounted: before.mounted || next, open: next }));
  };
  const finalFocus = () => {
    const { element, page } = back.current ?? { element: null, page: undefined };
    if (page !== router.state.resolvedLocation?.pathname) {
      return pageHeading() ?? true;
    }
    // Nothing had it (the document): where Base UI puts it.
    if (!(element instanceof HTMLElement) || element === document.body) {
      return true;
    }
    return element.isConnected ? element : (pageHeading() ?? true);
  };
  return [state, setOpen, finalFocus, fail] as const;
}

/** A key to a page of the environment of the page (`go`): bound only on a page of one. */
function useEnvironmentShortcut(
  shortcut: Shortcut,
  environment: EnvironmentSlugs | undefined,
  go: (environment: EnvironmentSlugs) => unknown,
) {
  useShortcut(shortcut, () => environment && go(environment), environment !== undefined);
}

function Layout() {
  const { t } = useTranslation("shell");
  const main = useRef<HTMLElement>(null);
  const page = useRouterState({ select: (state) => state.resolvedLocation?.pathname });
  const first = useRef(true);
  // After a navigation to another path, the heading of the new page takes the focus, which a
  // screen reader reads: the page changed. Not for a search or a hash, which a filter or an
  // anchor changes, nor on the first page, which the browser announces (no resolved location
  // until it is shown). Without a scroll: the router may have restored where the page was.
  useEffect(() => {
    if (page === undefined) {
      return;
    }
    if (first.current) {
      first.current = false;
      return;
    }
    // The palette opened again before the page was shown: what is typed in it stays there.
    if (document.activeElement?.closest('[role="dialog"]')) {
      return;
    }
    (pageHeading() ?? main.current)?.focus({ preventScroll: true });
  }, [page]);

  // Only what the page is drawn with: a column resized or the live mode changed applies nothing.
  const theme = usePreference((preferences) => preferences.theme);
  const density = usePreference((preferences) => preferences.density);
  const textSize = usePreference((preferences) => preferences.textSize);
  useEffect(() => {
    applyPreferences(getPreferences());
    if (theme !== "system") {
      return;
    }
    const media = matchMedia("(prefers-color-scheme: dark)");
    const follow = () => applyPreferences(getPreferences());
    media.addEventListener("change", follow);
    return () => media.removeEventListener("change", follow);
  }, [theme, density, textSize]);

  const language = usePreference((preferences) => preferences.language);
  useEffect(() => {
    // Texts that do not load leave the page in the language it has.
    showLanguage(language).catch(() => {});
  }, [language]);

  const [palette, setPalette, paletteFocus, paletteFailed] = useDialogState(t("palette.failed"));
  const [shortcuts, setShortcuts, shortcutsFocus, shortcutsFailed] = useDialogState(
    t("shortcuts.failed"),
  );
  const wide = useWide();
  // A failure here is no one's: the dialog asked for tries again, and says it if it fails.
  useEffect(
    () =>
      whenIdle(() => {
        for (const preload of [preloadPalette, preloadShortcuts]) {
          preload().catch(() => {});
        }
      }),
    [],
  );
  // The live region of the notices, there before the first one.
  useEffect(prepareAnnouncements, []);
  const navigate = useNavigate();
  const environment = useEnvironmentSlugs();
  // From the drawer, the palette opens once the drawer is gone: its focus trap would hold it.
  useShortcut(KEYMAP.palette, () =>
    navigation.isOpen
      ? closeNavigationThen(() => setPalette(true, navigationTrigger()))
      : setPalette((open) => !open),
  );
  useShortcut(KEYMAP.shortcuts, () => setShortcuts(true));
  // The sidebar beside the page folds; below `lg`, the drawer opens or closes.
  useShortcut(KEYMAP.sidebar, () =>
    wide
      ? setPreferences({ sidebar: getPreferences().sidebar === "open" ? "closed" : "open" })
      : toggleNavigation(),
  );
  useShortcut(KEYMAP.home, () => navigate(homeLink()));
  useShortcut(KEYMAP.settings, () => navigate(settingsLink()));
  useEnvironmentShortcut(KEYMAP.overview, environment, (place) => navigate(overviewLink(place)));
  useEnvironmentShortcut(KEYMAP.flux, environment, (place) => navigate(fluxLink(place)));
  useEnvironmentShortcut(KEYMAP.workflows, environment, (place) => navigate(workflowsLink(place)));
  useEnvironmentShortcut(KEYMAP.runs, environment, (place) => navigate(runsLink(place)));

  // The sidebar beside the page and the drawer open the same dialogs.
  const opens: Opens = {
    onOpenPalette: (returnTo) => setPalette(true, returnTo),
    onOpenShortcuts: (returnTo) => setShortcuts(true, returnTo),
  };

  return (
    <div className="flex min-h-dvh">
      {/* The first stop of Tab, shown once it has the focus: past the sidebar and the header, to
          the heading of the page. */}
      <a
        href="#main"
        onClick={(event) => {
          event.preventDefault();
          pageHeading()?.focus();
        }}
        className="sr-only z-50 rounded-md bg-background text-sm font-medium ring-2 ring-ring focus:not-sr-only focus:fixed focus:top-(--safe-top) focus:left-2 focus:mt-2 focus:px-3 focus:py-2"
      >
        {t("nav.skip")}
      </a>
      {wide && <AppSidebar {...opens} />}
      {/* Its portal mounts only while it is open: it reads nothing until then. */}
      <NavigationDrawer {...opens} />
      {/* Clear of the notch and the home indicator of a phone held either way. Its width is
          queried (`@container/main`) by what must know whether the column of a page fills it. */}
      <main
        ref={main}
        id="main"
        tabIndex={-1}
        className="@container/main min-w-0 flex-1 pr-(--safe-right) pb-(--safe-bottom) pl-(--safe-left) outline-none"
      >
        <Outlet />
      </main>
      {/* Each its own boundaries: the code of one loading never hides the other, nor takes the
          page down when it does not come. Only a dialog asked for before its code came suspends. */}
      {palette.mounted && (
        <CommandPalette
          open={palette.open}
          onOpenChange={setPalette}
          finalFocus={paletteFocus}
          onFailure={paletteFailed}
        />
      )}
      {shortcuts.mounted && (
        <ShortcutsDialog
          open={shortcuts.open}
          onOpenChange={setShortcuts}
          finalFocus={shortcutsFocus}
          onFailure={shortcutsFailed}
        />
      )}
    </div>
  );
}
