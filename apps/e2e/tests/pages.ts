import { RUN, STEP, SYNC } from "#fixtures/data";
import { type Paths } from "#tests/fixtures";

// The pages of the console over the fixed data, by the name their tests give them: the layout
// checks visit them all, the checks of axe and of the keyboard some of them.

export const PAGES = {
  home: (paths) => paths.home,
  "new project": (paths) => paths.newProject,
  settings: (paths) => paths.settings,
  project: (paths) => paths.shop,
  "project with long names": (paths) => paths.long,
  "project settings": (paths) => paths.projectSettings,
  "project editor settings": (paths) => `${paths.projectSettings}?tab=editor`,
  "project repository settings": (paths) => `${paths.projectSettings}?tab=repository`,
  "new environment": (paths) => paths.newEnvironment,
  "environment settings": (paths) => paths.environmentSettings(),
  overview: (paths) => paths.environment("local"),
  "overview with long names": (paths) => paths.longEnvironment,
  "overview of revision 0": (paths) => paths.environment("old"),
  "overview of a refused key": (paths) => paths.environment("production"),
  "overview of a closed admin API": (paths) => paths.environment("closed"),
  "overview of an unreadable answer": (paths) => paths.environment("garbage"),
  "overview of an unreachable environment": (paths) => paths.environment("unreachable"),
  workflows: (paths) => paths.workflows(),
  database: (paths) => paths.database(),
  "database engine": (paths) => `${paths.database()}?tab=engine`,
  "database rows": (paths) => paths.fluxDatabase(),
  "database rows of a long column": (paths) => paths.fluxDatabase("?table=categories"),
  "database mcd": (paths) => paths.fluxDatabase("?tab=mcd"),
  flux: (paths) => paths.flux(),
  "flux with a workflow chosen": (paths) => paths.flux("?sel=wf%3Ashipping%2Fship-order"),
  "flux filtered": (paths) => paths.flux("?q=label"),
  events: (paths) => paths.fluxEvents(),
  workflow: (paths) => paths.workflow(),
  "api with its routes": (paths) => `${paths.fluxApplication()}?tab=routes`,
  "runs of revision 3, filtered": (paths) =>
    paths.fluxRuns("?status=failed,completed&since=30j&sort=longest"),
  "documentation of a workflow": (paths) => `${paths.workflow("create-order")}?tab=documentation`,
  "workflow in the request": (paths) => paths.workflow("pay-order"),
  application: (paths) => paths.application(),
  "application of a refused key": (paths) => paths.application("api", "production"),
  runs: (paths) => paths.runs(),
  "runs with one chosen": (paths) => paths.runs({ run: RUN.failed }),
  "failed runs": (paths) => paths.runs({ status: "failed" }),
  "runs of a long slug": (paths) => paths.runs({ workflow: SYNC }),
  "failed run": (paths) => paths.run(RUN.failed),
  "failed step": (paths) => paths.run(RUN.failed, STEP.failed),
  "emission step": (paths) => paths.run(RUN.emitted, STEP.emission),
  "error with an address": (paths) => paths.run(RUN.syncFailed, STEP.syncFailed),
  "waiting run": (paths) => paths.run(RUN.waiting),
  "running run": (paths) => paths.run(RUN.running),
  "run of 250 steps": (paths) => paths.run(RUN.long),
  "truncated run": (paths) => paths.run(RUN.truncated),
  "run of revision 0": (paths) => paths.run(RUN.failed, undefined, "old"),
  "page not found": () => "/nowhere",
} satisfies Record<string, (paths: Paths) => string>;

export type PageName = keyof typeof PAGES;

/** Every name of PAGES, in its order. */
export const PAGE_NAMES = Object.keys(PAGES) as PageName[];
