import { Route, Workflow, Zap } from "lucide-react";

import { i18n } from "#src/i18n/i18n";

// A link of a documentation to an element of the project: `workflow:create-order`,
// `route:POST:/orders`, `event:order.paid`. The menu « Lien » of the editor writes it, the
// Markdown of the console draws it as the element, with its icon: one format, read and written
// here.

export type ElementLinkKind = "workflow" | "route" | "event";

/** How an element of each kind is drawn, said, and grouped in the menu « Lien ». */
export const ELEMENT_LINKS = {
  workflow: {
    icon: Workflow,
    get word() {
      return i18n.t("editor:links.workflow");
    },
    get group() {
      return i18n.t("editor:links.workflows");
    },
  },
  route: {
    icon: Route,
    get word() {
      return i18n.t("editor:links.route");
    },
    get group() {
      return i18n.t("editor:links.routes");
    },
  },
  event: {
    icon: Zap,
    get word() {
      return i18n.t("editor:links.event");
    },
    get group() {
      return i18n.t("editor:links.events");
    },
  },
} satisfies Record<ElementLinkKind, { icon: typeof Zap; word: string; group: string }>;

/** The address of a link to an element, by its name as said: `POST /orders` is `route:POST:/orders`. */
export function elementHref(kind: ElementLinkKind, name: string) {
  return `${kind}:${kind === "route" ? name.replace(" ", ":") : name}`;
}

/** The element a link names, its name said as the menu says it; none for another address. */
export function elementOf(href: string) {
  const match = /^(workflow|route|event):(.+)$/.exec(href);
  if (!match) return undefined;
  const kind = match[1] as ElementLinkKind;
  // A route is `METHOD:/path`: said `METHOD /path`.
  const name = kind === "route" ? match[2]!.replace(":", " ") : match[2]!;
  return { kind, name, ...ELEMENT_LINKS[kind] };
}

/** An element a link can name: its name as said, and what tells it apart. */
export interface LinkTarget {
  name: string;
  hint?: string;
}

/** What a link can name in the project, by kind, in the order of the menu: none of a kind it has none of. */
export type LinkTargets = { kind: ElementLinkKind; items: LinkTarget[] }[];

/** An element of the index of a branch, as far as a link reads it. */
interface Element {
  kind: string;
  slug?: string;
  name?: string;
  version?: number;
  trigger?: { type: string; method?: string; path?: string };
}

const byName = (a: LinkTarget, b: LinkTarget) => a.name.localeCompare(b.name);

/**
 * The workflows, the routes and the events of a branch, each once: a workflow in several versions
 * is one slug, a route one method and path, said as its newest version says them; an event of
 * one name, declared in two applications, one name.
 */
export function linkTargets(elements: readonly Element[]): LinkTargets {
  const workflows = elements
    .filter((element) => element.kind === "workflow" && element.slug !== undefined)
    .toSorted((a, b) => (a.version ?? 0) - (b.version ?? 0));
  // Filled oldest first: the newest version says each one last.
  const slugs = new Map<string, LinkTarget>();
  const routes = new Map<string, LinkTarget>();
  for (const workflow of workflows) {
    const slug = workflow.slug!;
    slugs.set(
      slug,
      workflow.name === undefined ? { name: slug } : { name: slug, hint: workflow.name },
    );
    const { trigger } = workflow;
    if (trigger?.type === "http" && trigger.method && trigger.path) {
      const name = `${trigger.method} ${trigger.path}`;
      routes.set(name, { name, hint: slug });
    }
  }
  const events = new Set(
    elements.flatMap((element) =>
      element.kind === "event" && element.name !== undefined ? [element.name] : [],
    ),
  );
  const groups: LinkTargets = [
    { kind: "workflow", items: [...slugs.values()].toSorted(byName) },
    { kind: "route", items: [...routes.values()].toSorted(byName) },
    { kind: "event", items: [...events].map((name) => ({ name })).toSorted(byName) },
  ];
  return groups.filter((group) => group.items.length > 0);
}
