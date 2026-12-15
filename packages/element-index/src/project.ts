import { KEPT_VERSION } from "./keep-version";
import { columnsGoneForOldVersions } from "./old-versions";
import { turnProblems } from "./one-at-a-time";
import { placeOf, withoutExtension } from "./places";
import { readFile } from "./read-file";
import { type KnownElement, resolveWorkflow } from "./resolve";
import { capturedRoutes } from "./routes";
import type {
  IndexedElement,
  IndexedEvent,
  IndexedFile,
  IndexedWorkflow,
  Problem,
  ProjectIndex,
} from "./types";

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

/** What the decorator of a workflow says it does, against what its code does. */
export interface DeclarationGap {
  problem: Problem;
  /** The event its decorator lacks, and the list it goes in. */
  missing?: { field: "emits" | "waits"; event: string };
}

/**
 * The gaps between what a workflow's decorator declares and what its code emits and waits for:
 * the console draws its events from the decorator. The workflow is one resolved in its project,
 * its events named.
 */
export function declarationGaps(workflow: IndexedWorkflow): DeclarationGap[] {
  const name = workflow.slug ?? nameOfFile(workflow.path);
  const problemOf = (code: string, message: string): Problem => ({
    severity: "warning",
    code,
    message,
    path: workflow.path,
    at: workflow.at,
  });
  return (
    [
      ["emits", "émet"],
      ["waits", "attend"],
    ] as const
  ).flatMap(([field, word]): DeclarationGap[] => {
    const said = workflow.declared[field];
    const done = workflow[field];
    return [
      ...said
        .filter((event) => !done.includes(event))
        .map((event) => ({
          problem: problemOf(
            `declared-${field}-unused`,
            `Le décorateur de ${name} dit qu'il ${word} ${event}, mais son code ne le fait pas.`,
          ),
        })),
      // A list written in part in code may declare it there.
      ...(workflow.declared.inCode?.includes(field) ? [] : done)
        .filter((event) => !said.includes(event))
        .map((event) => ({
          problem: problemOf(
            `undeclared-${field}`,
            `Le code de ${name} ${word} ${event}, que son décorateur ne déclare pas dans ${field}.`,
          ),
          missing: { field, event },
        })),
    ];
  });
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

  problems.push(...workflows.flatMap(declarationGaps).map((gap) => gap.problem));

  // An old version starts no run.
  problems.push(
    ...workflows
      .filter((workflow) => !KEPT_VERSION.test(workflow.path))
      .flatMap((workflow) => turnProblems(workflow, elements)),
  );

  problems.push(...columnsGoneForOldVersions(elements));
  problems.push(...capturedRoutes(read.flatMap((file) => file.routes ?? [])));
  return { elements, problems };
}

/** Where a class or a constant of an element stands, as `path-without-extension#name`. */
const placeOfElement = (element: { path: string; declaredAs?: string }) =>
  element.declaredAs === undefined
    ? undefined
    : `${withoutExtension(element.path)}#${element.declaredAs}`;

/**
 * The elements of a branch with its drafts over them (V3-ajouter-etape): those of the files the
 * drafts change or delete give way to what each draft declares, and a module a draft changes
 * provides what its draft lists. What a creation saves as drafts (a table, an event, a function and
 * its module) is known at once, before its commit. The problems between files stay as the branch
 * had them, and a workflow of the branch keeps the name of its trigger's event.
 */
export function withDrafts<Element extends KnownElement & { modules?: string[] }>(
  elements: readonly Element[],
  /** Each draft of an element file or a module, read. */
  drafts: readonly IndexedFile[],
  /** The files drafts delete. */
  deleted: readonly string[] = [],
): (Element | IndexedElement)[] {
  const touched = new Set([...drafts.map((file) => file.path), ...deleted]);
  if (touched.size === 0) return [...elements];
  // The modules that provided a class on the branch: its file read again from its draft keeps
  // those no draft changes.
  const before = new Map<string, string[]>();
  for (const element of elements) {
    const place = placeOfElement(element);
    if (place !== undefined && touched.has(element.path) && element.modules) {
      before.set(place, element.modules);
    }
  }
  // What the modules the drafts change provide, by place.
  const provided = new Map<string, string[]>();
  for (const file of drafts) {
    for (const module of file.modules) {
      for (const provider of module.providers) {
        const place = placeOf(file.path, provider);
        const listed = provided.get(place) ?? [];
        if (!listed.includes(file.path)) provided.set(place, [...listed, file.path]);
      }
    }
  }
  const modulesOf = (element: { path: string; declaredAs?: string; modules?: string[] }) => {
    const place = placeOfElement(element);
    const own = touched.has(element.path)
      ? place === undefined
        ? undefined
        : before.get(place)
      : element.modules;
    const modules = [
      ...(own ?? []).filter((module) => !touched.has(module)),
      ...(place === undefined ? [] : (provided.get(place) ?? [])),
    ];
    return modules.length > 0 ? { modules } : {};
  };
  const kept = elements.filter((element) => !touched.has(element.path));
  const read = drafts.flatMap((file) => file.elements);
  const found: readonly KnownElement[] = [...kept, ...read];
  const events = new Map(
    found.flatMap((element) => {
      const place = placeOfElement(element);
      return element.kind === "event" && place !== undefined ? [[place, element.name]] : [];
    }),
  );
  return [
    ...kept.map((element) => {
      if (element.kind !== "function" && element.kind !== "workflow") return element;
      const { modules: _was, ...rest } = element;
      return { ...rest, ...modulesOf(element) } as Element;
    }),
    ...read.map((element): IndexedElement => {
      if (element.kind === "function") {
        const { modules: _was, ...rest } = element;
        return { ...rest, ...modulesOf(element) };
      }
      if (element.kind !== "workflow") return element;
      const { modules: _was, ...resolved } = resolveWorkflow(element, found);
      const { trigger } = resolved;
      const event =
        trigger.type === "event" && trigger.event === undefined && trigger.reference
          ? events.get(placeOf(element.path, trigger.reference))
          : undefined;
      return {
        ...resolved,
        trigger:
          trigger.type === "event" && event !== undefined ? { ...trigger, event } : { ...trigger },
        ...modulesOf(element),
      };
    }),
  ];
}
