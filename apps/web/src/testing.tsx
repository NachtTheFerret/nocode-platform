import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
// feature:auth
import { HttpResponse, http } from "msw";
// end feature:auth
import { setupWorker } from "msw/browser";
import { afterAll, afterEach, beforeAll } from "vitest";
import { render } from "vitest-browser-react";

// feature:auth
import { authClient } from "#src/auth/client";
// end feature:auth
import { createAppRouter } from "#src/router";

/** The whole SPA, routes included, opened at `path`. */
export function renderApp(path: string) {
  // feature:auth
  // The session the handlers of the test give, not the one the test before left in the client.
  authClient.$store.notify("$sessionSignal");
  // end feature:auth
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  // No retries: an error shows at once.
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/**
 * MSW in place of the API for the tests of a file: `handlers`, and what a test adds with
 * `worker.use` until it ends.
 */
export function mockApi(...handlers: Parameters<typeof setupWorker>) {
  const worker = setupWorker(
    ...handlers,
    // feature:auth
    // A visitor, unless a handler signs in.
    http.get("*/api/auth/get-session", () => HttpResponse.json(null)),
    // end feature:auth
  );
  beforeAll(() => worker.start({ quiet: true, onUnhandledFrame: "error" }));
  afterAll(() => worker.stop());
  afterEach(() => worker.resetHandlers());
  return worker;
}
