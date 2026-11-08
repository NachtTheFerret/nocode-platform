import { createRootRoute, HeadContent, Outlet, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

// feature:auth
import { UserMenu } from "#src/auth/user-menu";
// end feature:auth

export const Route = createRootRoute({
  head: () => ({ meta: [{ title: "App" }] }),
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
    (main.current?.querySelector<HTMLElement>("h1") ?? main.current)?.focus();
  }, [page]);

  return (
    <div className="mx-auto max-w-xl space-y-6 p-6">
      <HeadContent />
      {/* feature:auth */}
      <UserMenu />
      {/* end feature:auth */}
      <main ref={main} tabIndex={-1} className="space-y-6 outline-none">
        <Outlet />
      </main>
    </div>
  );
}
