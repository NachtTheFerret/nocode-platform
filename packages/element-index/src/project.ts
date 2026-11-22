import { readFile } from "./read-file";
import type {
  IndexedEvent,
  IndexedFile,
  IndexedWorkflow,
  Problem,
  ProjectIndex,
  Reference,
} from "./types";

const withoutExtension = (path: string) => path.replace(/\.ts$/, "");

/** The folder of a path, without its last part. */
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/**
 * The file an import names, as the project's conventions resolve it: `#src/…` in the app (or the
 * package) of the importing file, `@repo/<name>/…` in `packages/<name>/src`, `./…` next to it.
 */
export function resolveImport(from: string, specifier: string) {
  if (specifier.startsWith("#src/")) {
    const root = /^((?:apps|packages)\/[^/]+)\//.exec(from)?.[1];
    return root ? `${root}/src/${specifier.slice("#src/".length)}` : undefined;
  }
  const scoped = /^@repo\/([^/]+)\/(.+)$/.exec(specifier);
  if (scoped) return `packages/${scoped[1]}/src/${scoped[2]}`;
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const parts = folderOf(from).split("/");
    for (const part of specifier.split("/")) {
      if (part === "..") parts.pop();
      else if (part !== ".") parts.push(part);
    }
    return parts.join("/");
  }
  return undefined;
}

/** Where a name stands, as `path-without-extension#name`. */
const placeOf = (file: string, reference: Reference) =>
  reference.from === undefined
    ? `${withoutExtension(file)}#${reference.local}`
    : `${resolveImport(file, reference.from) ?? reference.from}#${reference.local}`;

const appOf = (path: string) => /^apps\/([^/]+)\//.exec(path)?.[1];

function duplicates<T>(items: T[], keyOf: (item: T) => string | undefined) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key !== undefined) groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups].filter(([, group]) => group.length > 1);
}

const nameOfFile = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Reads a whole branch: each element file and module, then what only the project can say. */
export function indexProject(files: { path: string; text: string }[]): ProjectIndex {
  return combine(files.map((file) => readFile(file.path, file.text)));
}

/** Puts files read one by one together (the branch's, with the drafts read again over them). */
export function combine(read: IndexedFile[]): ProjectIndex {
  // Copies: a trigger gets the name of its event here, and the files read stay as they were.
  const elements = read.flatMap((file) =>
    file.elements.map((element) =>
      element.kind === "workflow" ? { ...element, trigger: { ...element.trigger } } : element,
    ),
  );
  const problems: Problem[] = read.flatMap((file) => file.problems);
  const workflows = elements.filter(
    (element): element is IndexedWorkflow => element.kind === "workflow",
  );
  const events = elements.filter((element): element is IndexedEvent => element.kind === "event");

  // Triggers: `orderCreatedEvent.name` becomes the name of that event.
  const eventsByPlace = new Map(
    events.flatMap((event) =>
      event.declaredAs ? [[`${withoutExtension(event.path)}#${event.declaredAs}`, event]] : [],
    ),
  );
  for (const workflow of workflows) {
    const { trigger } = workflow;
    if (trigger.type !== "event" || trigger.event !== undefined || !trigger.reference) continue;
    const event = eventsByPlace.get(placeOf(workflow.path, trigger.reference));
    if (event?.name) {
      trigger.event = event.name;
    } else {
      problems.push({
        severity: "warning",
        code: "trigger-event-unknown",
        message: `Le déclencheur de ${workflow.slug ?? nameOfFile(workflow.path)} vise ${trigger.reference.local}, qui n'est pas un événement du projet.`,
        path: workflow.path,
        at: workflow.at,
      });
    }
  }

  // The same identity twice.
  for (const [key, group] of duplicates(workflows, (workflow) =>
    workflow.slug === undefined ? undefined : `${workflow.slug}@${workflow.version}`,
  )) {
    const [slug, version] = key.split("@");
    for (const workflow of group) {
      problems.push({
        severity: "error",
        code: "duplicate-workflow",
        message: `Deux workflows ont le slug ${slug} en version ${version} : ${group.map((other) => nameOfFile(other.path)).join(" et ")}.`,
        path: workflow.path,
        at: workflow.at,
      });
    }
  }
  for (const [name, group] of duplicates(events, (event) => event.name)) {
    for (const event of group) {
      problems.push({
        severity: "error",
        code: "duplicate-event",
        message: `Deux événements s'appellent ${name} : ${group.map((other) => nameOfFile(other.path)).join(" et ")}.`,
        path: event.path,
        at: event.at,
      });
    }
  }
  for (const [name, group] of duplicates(
    elements.filter((element) => element.kind === "table"),
    (table) => table.name,
  )) {
    for (const table of group) {
      problems.push({
        severity: "error",
        code: "duplicate-table",
        message: `Deux tables s'appellent ${name} : ${group.map((other) => nameOfFile(other.path)).join(" et ")}.`,
        path: table.path,
        at: table.at,
      });
    }
  }

  // A workflow class that no module of its application registers never runs.
  const registered = new Set(
    read.flatMap((file) =>
      file.modules.flatMap((module) =>
        module.providers.map((provider) => placeOf(file.path, provider)),
      ),
    ),
  );
  for (const workflow of workflows) {
    if (!workflow.declaredAs || appOf(workflow.path) === undefined) continue;
    if (!registered.has(`${withoutExtension(workflow.path)}#${workflow.declaredAs}`)) {
      problems.push({
        severity: "warning",
        code: "workflow-in-no-module",
        message: `${workflow.declaredAs} n'est dans les providers d'aucun module : son application ne le lance pas.`,
        path: workflow.path,
        at: workflow.at,
      });
    }
  }

  // What the decorator says against what the code does.
  for (const workflow of workflows) {
    const name = workflow.slug ?? nameOfFile(workflow.path);
    for (const [said, done, word] of [
      [workflow.declared.emits, workflow.emits, "émet"],
      [workflow.declared.waits, workflow.waits, "attend"],
    ] as const) {
      const field = word === "émet" ? "emits" : "waits";
      for (const event of said.filter((item) => !done.includes(item))) {
        problems.push({
          severity: "warning",
          code: `declared-${field}-unused`,
          message: `Le décorateur de ${name} dit qu'il ${word} ${event}, mais son code ne le fait pas.`,
          path: workflow.path,
          at: workflow.at,
        });
      }
      for (const event of done.filter((item) => !said.includes(item))) {
        problems.push({
          severity: "warning",
          code: `undeclared-${field}`,
          message: `Le code de ${name} ${word} ${event}, que son décorateur ne déclare pas dans ${field}.`,
          path: workflow.path,
          at: workflow.at,
        });
      }
    }
  }

  return { elements, problems };
}
