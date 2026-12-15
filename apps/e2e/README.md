# @repo/e2e

End-to-end Playwright tests of the console. They start three servers of their own, on ports of their own, beside those of dev,
which can keep running:

| Server                          | Port (variable)         | Role                                                                                                                   |
| ------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `fixtures/fake-admin-api.ts`    | 3901 (`E2E_ADMIN_PORT`) | a fake admin API, with fixed data                                                                                      |
| the built API (`apps/api/dist`) | 3100 (`E2E_API_PORT`)   | the platform, on the test database (`_test`), every address allowed (`ENVIRONMENT_ADDRESSES=any`, whatever the `.env`) |
| `vite preview` of the built SPA | 4173 (`E2E_WEB_PORT`)   | the console, whose proxy sends `/api` to the API (`API_PROXY_TARGET`)                                                  |

Each one is on 127.0.0.1 (`fixtures/servers.ts`): with the name `localhost`, Firefox waited 2 s at each test. The proxy of the
console keeps its connections open (`apps/web/vite.config.ts`): closed after each request, they left more sockets waiting than
Windows has ports, and a run started just after another could no longer connect.

`pnpm turbo run e2e` builds the API and the SPA, then runs the tests. It needs the infrastructure (`pnpm infra:up`), the browsers of
Playwright (`pnpm --filter @repo/e2e exec playwright install chromium webkit firefox`) and `apps/api/.env` (`pnpm bootstrap`).
The GitHub CI divides them among six machines (`--shard`, `.github/workflows/ci.yml`).

Run them **after** the tests of the API, never at the same time: both write to the same `_test` database, which the API tests empty
before each test.

The specs read the console in French, which `openConsole` chooses, except `smoke.spec.ts`, which opens it as a new viewer does, in
English. `apps/web/src/english.test.tsx` reads the pages in English.

## The data

- `fixtures/data.ts`: 92 runs of a shop and its warehouse, in every status, with steps of every role, a failed run with its stack, a
  run of 250 steps, one cut at 2,000 steps, long names and a long error message. Nothing is random: dates start from `NOW` (10 November
  2026, 12:00 UTC). `RUN` and `STEP` name those a test opens.
- `fixtures/fake-admin-api.ts`: the admin API, one mode per path prefix:
  - `/ok`: revision 1, every run;
  - `/old`: revision 0 (no `meta` or `engine`, fewer fields);
  - `/closed`: no `ADMIN_API_KEY`, 404 everywhere;
  - `/garbage`: a web page in place of the API;
  - `/live/<scope>`: revision 1, plus the runs a test adds (`POST /live/<scope>/control/runs`, 29 at most);
  - `/r2/<app>`: revision 3 (the prefix keeps the name of revision 2, which added the description), for the application `<app>`.

  Each prefix keeps a log of what it was asked (`GET <prefix>/control/requests`), which `POST <prefix>/control/reset` empties with the
  runs added. `pnpm --filter @repo/e2e fake-admin-api` starts it alone. It runs on Node as is: nothing in `fixtures/` imports
  `@repo/schemas`.

- `global-setup.ts`: empties the test database of its projects (after refusing any database that is not a `_test` one), then creates,
  through the API of the platform, the projects that `fixtures/environments.ts` describes: a shop with an environment in each state, a
  project with long names, one `/live` environment per Playwright project, and a project with three applications for the Flow. It then
  checks what the platform reads of them: data that departs from the contract fails there, with the response in question, rather than
  as a page that looks strange. The identifiers reach the tests through `E2E_FIXTURE`; the end of the tests deletes these projects.
- `fixtures/platform.ts`: the calls made outside the page. `request`, `call` and `control` fail on any response other than 2xx: a
  missed call is never read as an empty list. `cleaning(forget, body)` runs `forget` before `body`, for what an interrupted test left,
  and after it, where its failure is only a warning.

To add a state: a run in `fixtures/data.ts`, or a mode of the fake API and the environment that points to it in
`fixtures/environments.ts`.

## The tests

Six projects, in `tests/projects.ts`:

| Project            | Browser  | Size                    | Specs                                     |
| ------------------ | -------- | ----------------------- | ----------------------------------------- |
| `phone`            | Chromium | 390 × 844, touch        | all but `smoke`, `console` and `keyboard` |
| `tablet-portrait`  | Chromium | 768 × 1024, touch       | the same                                  |
| `tablet-landscape` | Chromium | 1024 × 768, touch       | the same                                  |
| `desktop`          | Chromium | 1440 × 900              | all                                       |
| `ipad`             | WebKit   | iPad Pro 11, 834 × 1194 | `layout`, `mobile`, `a11y`                |
| `desktop-firefox`  | Firefox  | 1440 × 900              | `keyboard`, `layout`, `a11y`              |

The specs:

- `smoke.spec.ts`: the page loads the projects from the API; the proxy keeps its connections open; the theme, the density, the text
  size and the language apply before the app draws.
- `layout.spec.ts`: each page, at the width of each project and at those beside it, on the fixed data: not wider than the screen, no
  word cut between two letters outside code, no scrolling outside the declared areas, targets of 24 px at least (44 px for touch),
  readable text (4.5:1, 3:1 when large) and field borders at 3:1, in both themes and in large text.
- `mobile.spec.ts`: the navigation drawer under 1024 px, the run cards of a phone, the panel of a run over the list or beside it.
- `keyboard.spec.ts`: a whole task with the keyboard, the focus visible at each Tab and never under the sticky header, forced colours.
- `motion.spec.ts`: the menus, the palette, the panel and the drawer come in within their budget; nothing moves with reduced motion;
  the layout shift as a page loads (CLS) stays under its limit.
- `console.spec.ts`: the console, the platform and the fake API together.
- `a11y.spec.ts`: the WCAG 2.0, 2.1 and 2.2 rules of axe-core, levels A and AA, on the pages and the open windows, in both themes, on
  each project: no violation.

What they share:

- `pages.ts`: the pages of the console on the fixed data, by name (`PAGES`). Add a page there once, for every spec.
- `fixtures.ts`: `test` with `paths` and `openConsole(path, { preferences })`, which fixes the clock of the page to `NOW`, turns live
  updates off, and waits until the page is loaded, the network quiet for 250 ms and everything drawn. A request still in progress after
  15 s fails the test, with its address. `still(page)` waits for the end of the transitions; `pressWhereItIs(page, locator)` presses the
  element where it is drawn, with a finger or the mouse.
- `projects.ts`: the projects, and `where(condition)`, the details of a `describe` whose tests only hold for the projects where the
  condition does. Playwright does not schedule them elsewhere, rather than skipping them.
- `layout-checks.ts`: the measures, made in the page, and `expectLayout`. Declare an area that scrolls with `data-scroll` in the
  console, and an identifier that may break anywhere with `data-wrap="anywhere"`, `wrap-anywhere` or `break-all`.
- `contrast.ts`: the contrast of each text and of the border of each field.
- `accessibility.ts`: `expectAccessible(page, what)` runs axe on the page as it is. A proven false positive is excluded in `EXCLUSIONS`,
  for its rule and selector only, with its reason; there is none.

A test that touches the screen taps where the element is (`pressWhereItIs`): the `tap()` and `click()` of Playwright scroll to it first.

`test.only` is refused (`forbidOnly`). For a single test: `pnpm --filter @repo/e2e e2e -g "<title>" --project phone`. A failure keeps its
trace and a screenshot (`test-results/`), and the HTML report is in `playwright-report/`.

## Outside Chromium

`motion.spec.ts` stays in Chromium: Firefox and WebKit do not have the layout shift API, and Playwright only slides a finger in Chromium.

- WebKit, like Safari, does not go through links with Tab: in the drawer, Tab goes from button to button.
- Mobile WebKit has no wheel, and Playwright only has a tap there.
- WebKit does not know `calc-size()`: on a touch screen, a name of the breadcrumb goes down to 24 px instead of 44 when room is short (a
  known defect in the test plan).
- On the iPad, under load, a tap on a link of the drawer sometimes fails (a known defect in the test plan).
- WebKit says `Viewport argument key "interactive-widget" not recognized` in its console: it ignores that setting of `index.html`.
- Firefox sometimes fails to close a window its session manager has not recorded yet, under the load of the whole run: the test fails as
  it closes, after it passed.
- In Firefox, axe runs in legacy mode, in the page: the blank page it opens otherwise is the one Firefox fails most to close.
