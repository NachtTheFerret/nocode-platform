import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { http, passthrough } from "msw";
import { setupWorker } from "msw/browser";
import { afterAll, afterEach, beforeAll } from "vitest";
import { render } from "vitest-browser-react";

import {
  applyPreferences,
  getPreferences,
  PREFERENCES_KEY,
  resetPreferences,
} from "#src/lib/preferences";
import { createAppRouter } from "#src/router";

/** The whole SPA, routes included, opened at `path`, with the preferences of a new viewer. */
export function renderApp(path: string) {
  localStorage.removeItem(PREFERENCES_KEY);
  resetPreferences();
  applyPreferences(getPreferences());
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  // No retries: an error shows at once.
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return Promise.resolve(
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  ).then((screen) => Object.assign(screen, { queryClient, router }));
}

/**
 * Vite serves the code at paths that look like those of the API: the generated handler of the
 * path `projects/:projectId/environments/:environmentId/runs/:runId`, under any origin, answers
 * for the module
 * `/src/routes/projects/$projectId/environments/$environmentId/runs/index.tsx` too, with JSON,
 * and the page of the test reloads. The modules always pass, first of every handler.
 */
const modules = http.all(/\/(?:src|node_modules|@fs|@id|@vite)\//, () => passthrough());

/**
 * MSW in place of the API for the tests of a file: `handlers`, and what a test adds with
 * `worker.use` until it ends.
 */
export function mockApi(...handlers: Parameters<typeof setupWorker>) {
  const worker = setupWorker(modules, ...handlers);
  // What a test adds goes before the handlers of the file, after the modules.
  const use = worker.use.bind(worker);
  worker.use = (...more) => use(modules, ...more);
  beforeAll(() => worker.start({ quiet: true, onUnhandledFrame: "error" }));
  afterAll(() => worker.stop());
  afterEach(() => worker.resetHandlers());
  return worker;
}
