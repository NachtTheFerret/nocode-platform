import { placeOf, withoutExtension } from "./places";
import type { IndexedWorkflow, OutlineNode, Reference } from "./types";
import { walkOutline } from "./workflow";

/** What resolving needs of an element: the index of a branch, or what the API gives of it. */
export interface KnownElement {
  kind: string;
  path: string;
  declaredAs?: string;
  name?: string;
  slug?: string;
}

/**
 * Names in the outline of a workflow what only the project knows (ADR 0023): the events given by
 * their definition (`waitFor(orderDelivered, …)`), and the slug of a function whose step it calls
 * (`this.invoices.send(…)` is under `invoices.send`). The workflow given is left as it is.
 */
export function resolveWorkflow<Workflow extends IndexedWorkflow>(
  workflow: Workflow,
  elements: readonly KnownElement[],
): Workflow {
  const byPlace = (kind: string) =>
    new Map<string, KnownElement>(
      elements.flatMap((element) =>
        element.kind === kind && element.declaredAs
          ? [[`${withoutExtension(element.path)}#${element.declaredAs}`, element] as const]
          : [],
      ),
    );
  const events = byPlace("event");
  const functions = byPlace("function");
  const eventOf = (reference: Reference | undefined) =>
    reference ? events.get(placeOf(workflow.path, reference))?.name : undefined;

  const resolve = (nodes: OutlineNode[]): OutlineNode[] =>
    nodes.map((node): OutlineNode => {
      switch (node.kind) {
        case "emit": {
          const event = node.event ?? eventOf(node.reference);
          return event === undefined ? node : { ...node, event };
        }
        case "wait": {
          const event = node.event ?? eventOf(node.reference);
          if (event === undefined || node.reference === undefined) return node;
          // Its key was the name of the variable until now: `wait:orderDelivered`.
          const guessed = `wait:${node.reference.local}`;
          return {
            ...node,
            event,
            key: node.key.replace(guessed, `wait:${event}`),
            fullKey: node.fullKey.replace(guessed, `wait:${event}`),
          };
        }
        case "step": {
          const named = (node.emitReferences ?? []).flatMap((reference) => {
            const event = eventOf(reference);
            return event === undefined ? [] : [event];
          });
          const emits = [...new Set([...(node.emits ?? []), ...named])];
          const slug = node.calls
            ? functions.get(placeOf(workflow.path, node.calls.reference))?.slug
            : undefined;
          const called = node.calls ? `${node.calls.field}.${node.calls.method}` : undefined;
          return {
            ...node,
            ...(emits.length > 0 ? { emits } : {}),
            ...(slug !== undefined && called !== undefined
              ? {
                  fullKey: node.fullKey.replace(called, `${slug}.${node.calls?.method}`),
                  detail: slug,
                }
              : {}),
            undo: resolve(node.undo),
          };
        }
        case "try":
          return {
            ...node,
            try: resolve(node.try),
            catch: resolve(node.catch),
            finally: resolve(node.finally),
          };
        case "if":
          return {
            ...node,
            checks: resolve(node.checks),
            whenTrue: resolve(node.whenTrue),
            whenFalse: resolve(node.whenFalse),
          };
        case "for":
          return { ...node, body: resolve(node.body) };
        case "group":
          return { ...node, body: resolve(node.body) };
        default:
          return node;
      }
    });

  const outline = resolve(workflow.outline);
  // `orderPaidEvent.name`: a draft the branch does not know yet is named all the same.
  const { trigger } = workflow;
  const triggered =
    trigger.type === "event" && trigger.event === undefined
      ? eventOf(trigger.reference)
      : undefined;
  const emits = new Set(workflow.emits);
  const waits = new Set(workflow.waits);
  walkOutline(outline, (node) => {
    if (node.kind === "emit" && node.event) emits.add(node.event);
    if (node.kind === "step") for (const event of node.emits ?? []) emits.add(event);
    if (node.kind === "wait" && node.event) waits.add(node.event);
  });
  return {
    ...workflow,
    ...(triggered === undefined ? {} : { trigger: { ...trigger, event: triggered } }),
    outline,
    emits: [...emits],
    waits: [...waits],
  };
}
