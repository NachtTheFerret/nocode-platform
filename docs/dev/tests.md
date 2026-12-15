# Tests

| Kind                  | Where                                            | Needs                    |
| --------------------- | ------------------------------------------------ | ------------------------ |
| Units                 | `*.test.ts` beside the code                      | Nothing                  |
| API, engine, executor | `apps/api`, `apps/executor`, `packages/workflow` | `pnpm infra:up`          |
| Console               | `apps/web`, in Chromium, the API replaced by MSW | Playwright's Chromium    |
| End to end            | `apps/e2e`, in Chromium, WebKit and Firefox      | `pnpm infra:up`, a build |
| Generated project     | `check-project`                                  | Docker, several minutes  |
| Linux only            | `pnpm test:linux`                                | `pnpm infra:up`          |

Tests use a database of their own, the one of dev with `_test`. Never run the e2e tests and the API
tests at the same time: they share it.

One file, or one test:

```bash
pnpm --filter @repo/web exec vitest run src/editor.test.tsx -t "commits"
pnpm --filter @repo/e2e exec playwright test layout.spec.ts --project desktop
```

## The test plan

[The plan](../test-plan.md) lists each use case under eight conditions: nominal, bounds, invalid
input, dependency down, interruption, concurrency, environment, security. Each row names the test
that covers it, and a test checks that every test file is cited. One row holds one idea, in a
sentence or two: the details stay in the tests.

## Rules

- A fix starts with the test that fails without it. Check that it does fail.
- Test what a person sees or what a caller receives, not how the code is written.
- A test waits for a state, never for a time.
- Do not weaken a test to make it pass. If the expected behaviour changes, say so in the pull
  request.

## When one fails

- **In CI only**: `pnpm test:linux` first. File modes, process groups and symbolic links differ.
- **Only with the others**: something is shared, often the database or the storage of the browser.
- **After a dependency was added**: delete `apps/web/node_modules/.vite/vitest`.
- **The editor e2e under load**: run the file alone before you look for a cause.
