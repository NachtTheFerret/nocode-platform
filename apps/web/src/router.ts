import { createRouter, type RouterHistory } from "@tanstack/react-router";

import { Loading, NotFound, RouteError } from "#src/components/load-state";
import { routeTree } from "#src/routeTree.gen";

/** The browser history by default; tests pass a memory history. */
export function createAppRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    history,
    defaultErrorComponent: RouteError,
    defaultNotFoundComponent: NotFound,
    // While a page loads, its code or the check of the session: never a blank page.
    defaultPendingComponent: Loading,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
