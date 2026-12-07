import { placeOf, withoutExtension } from "./places";
import { readFile } from "./read-file";
import { resolveWorkflow } from "./resolve";
import type { IndexedEvent, IndexedFile, IndexedWorkflow, Problem, ProjectIndex } from "./types";

export { resolveImport } from "./places";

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
  const found = read.flatMap((file) => file.elements);
  // The modules whose providers list each class, by its place: a workflow can inject what a
  // module that provides it provides too.
  const modulesOf = new Map<string, string[]>();
  for (const file of read) {
    for (const module of file.modules) {
      for (const provider of module.providers) {
        const place = placeOf(file.path, provider);
        const listed = modulesOf.get(place) ?? [];
        if (!listed.includes(file.path)) modulesOf.set(place, [...listed, file.path]);
      }
    }
  }
  const providing = (element: { path: string; declaredAs?: string }) => {
    const modules = element.declaredAs
      ? modulesOf.get(`${withoutExtension(element.path)}#${element.declaredAs}`)
      : undefined;
    return modules ? { modules } : {};
  };
  // What only the project knows in an outline: events given by their definition, function slugs.
  const elements = found.map((element) => {
    if (element.kind === "function") return { ...element, ...providing(element) };
    if (element.kind !== "workflow") return element;
    const resolved = resolveWorkflow(element, found);
    return { ...resolved, trigger: { ...resolved.trigger }, ...providing(element) };
  });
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
  for (const workflow of workflows) {
    if (!workflow.declaredAs || appOf(workflow.path) === undefined) continue;
    if (!workflow.modules) {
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
