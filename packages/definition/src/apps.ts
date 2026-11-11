import { type App, DEFAULT_PORT, type Workflow } from "./documents";
import type { Issue } from "./validate";

/** Whether `module` is `path` or one of its sub-modules. */
export function isWithin(module: string, path: string) {
  return module === path || module.startsWith(`${path}/`);
}

/** The app that lists no modules. A valid definition has one. */
export function mainApp(apps: readonly App[]): App {
  const main = apps.find((app) => !app.modules);
  if (!main) {
    throw new Error("The project has no main app");
  }
  return main;
}

/**
 * The app that serves a module: the one that lists it or its nearest parent, else the main app.
 * The root (`undefined`) is the main app's.
 */
export function servingApp(apps: readonly App[], module: string | undefined): App {
  let served: { app: App; listed: string } | undefined;
  for (const app of apps) {
    for (const listed of app.modules ?? []) {
      if (
        module !== undefined &&
        isWithin(module, listed) &&
        (!served || listed.length > served.listed.length)
      ) {
        served = { app, listed };
      }
    }
  }
  return served?.app ?? mainApp(apps);
}

/** What only the apps together can tell. `modules` are those the documents are in. */
export function checkApps(apps: readonly App[], modules: ReadonlySet<string>): Issue[] {
  const issues: Issue[] = [];
  const report = (app: App, path: string, code: string, message: string) =>
    issues.push({ document: `apps/${app.id}`, path, code, message });

  const [main, ...others] = apps.filter((app) => !app.modules);
  if (!main) {
    issues.push({
      document: "apps",
      path: "",
      code: "no_main_app",
      message: "One app lists no modules: it serves the root, and the modules no app lists",
    });
  }
  for (const app of others) {
    report(app, "modules", "two_main_apps", `${main?.id} lists no modules already`);
  }

  const servedBy = new Map<string, string>();
  for (const app of apps) {
    for (const [index, module] of (app.modules ?? []).entries()) {
      const other = servedBy.get(module);
      if (other === undefined) {
        servedBy.set(module, app.id);
      } else {
        const message =
          other === app.id ? `${module} is listed twice` : `${module} is served by ${other}`;
        report(app, `modules.${index}`, "module_in_two_apps", message);
      }
      if (![...modules].some((used) => isWithin(used, module))) {
        report(app, `modules.${index}`, "unknown_module", `No document is in ${module}`);
      }
    }
  }

  const ports = new Map<number, string>();
  for (const app of apps) {
    const port = app.port ?? DEFAULT_PORT;
    const other = ports.get(port);
    if (other === undefined) {
      ports.set(port, app.id);
    } else {
      report(app, "port", "same_port", `${other} listens on ${port} too`);
    }
  }
  return issues;
}

/**
 * Two workflows of one app on one route: the first registered would answer for both. Express
 * ignores the case, a final slash and the names of the parameters.
 */
export function checkRoutes(apps: readonly App[], workflows: readonly Workflow[]): Issue[] {
  const issues: Issue[] = [];
  const routes = new Map<string, string>();
  for (const workflow of workflows) {
    if (workflow.trigger.type !== "http") {
      continue;
    }
    const { method, path } = workflow.trigger;
    const shape = path
      .replaceAll(/:\w+/g, ":")
      .replace(/(.)\/$/, "$1")
      .toLowerCase();
    const route = `${servingApp(apps, workflow.module).id} ${method} ${shape}`;
    const other = routes.get(route);
    if (other === undefined) {
      routes.set(route, workflow.id);
    } else {
      issues.push({
        document: `workflows/${workflow.id}`,
        path: "trigger.path",
        code: "same_route",
        message: `${other} answers ${method} ${path} already`,
      });
    }
  }
  return issues;
}
