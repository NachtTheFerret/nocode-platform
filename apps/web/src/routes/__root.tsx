import {
  createRootRoute,
  HeadContent,
  Outlet,
  useNavigate,
  useParams,
  useRouterState,
} from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { AppSidebar } from "#src/components/app-sidebar";
import { CommandPalette } from "#src/components/command-palette";
import { ShortcutsDialog } from "#src/components/shortcuts-dialog";
import { KEYMAP, useShortcut } from "#src/lib/keymap";
import {
  applyPreferences,
  getPreferences,
  setPreferences,
  usePreferences,
} from "#src/lib/preferences";

export const Route = createRootRoute({
  head: () => ({ meta: [{ title: "Outil no-code" }] }),
  component: Layout,
});

function Layout() {
  const main = useRef<HTMLElement>(null);
  const page = useRouterState({ select: (state) => state.resolvedLocation?.pathname });
  const first = useRef(true);
  // After a navigation to another path, the heading of the new page takes the focus, which a
  // screen reader reads: the page changed. Not for a search or a hash, which a filter or an
  // anchor changes, nor on the first page, which the browser announces (no resolved location
  // until it is shown).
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
    (main.current?.querySelector<HTMLElement>("h1") ?? main.current)?.focus();
  }, [page]);

  const preferences = usePreferences();
  useEffect(() => {
    applyPreferences(preferences);
    if (preferences.theme !== "system") {
      return;
    }
    const media = matchMedia("(prefers-color-scheme: dark)");
    const follow = () => applyPreferences(getPreferences());
    media.addEventListener("change", follow);
    return () => media.removeEventListener("change", follow);
  }, [preferences]);

  const [palette, setPalette] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const navigate = useNavigate();
  const params = useParams({ strict: false }) as { projectId?: string; environmentId?: string };
  const environment =
    params.projectId && params.environmentId
      ? { projectId: params.projectId, environmentId: params.environmentId }
      : undefined;
  useShortcut(KEYMAP.palette, () => setPalette((open) => !open));
  useShortcut(KEYMAP.shortcuts, () => setShortcuts(true));
  useShortcut(KEYMAP.sidebar, () =>
    setPreferences({ sidebar: getPreferences().sidebar === "open" ? "closed" : "open" }),
  );
  useShortcut(KEYMAP.home, () => navigate({ to: "/" }));
  useShortcut(KEYMAP.settings, () => navigate({ to: "/settings" }));
  useShortcut(
    KEYMAP.overview,
    () =>
      environment &&
      navigate({ to: "/projects/$projectId/environments/$environmentId", params: environment }),
    environment !== undefined,
  );
  useShortcut(
    KEYMAP.runs,
    () =>
      environment &&
      navigate({
        to: "/projects/$projectId/environments/$environmentId/runs",
        params: environment,
      }),
    environment !== undefined,
  );

  return (
    <div className="flex min-h-dvh">
      <HeadContent />
      <AppSidebar
        onOpenPalette={() => setPalette(true)}
        onOpenShortcuts={() => setShortcuts(true)}
      />
      <main ref={main} tabIndex={-1} className="min-w-0 flex-1 outline-none">
        <Outlet />
      </main>
      <CommandPalette open={palette} onOpenChange={setPalette} />
      <ShortcutsDialog open={shortcuts} onOpenChange={setShortcuts} />
    </div>
  );
}
