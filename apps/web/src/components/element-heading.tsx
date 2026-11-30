import {
  type IndexedElement,
  type IndexedWorkflow,
  kindOfPath,
  readFile,
  resolveWorkflow,
} from "@repo/element-index";
import { Zap } from "lucide-react";
import { useDeferredValue, useMemo } from "react";

/** The kind of an element, as the editor names it. */
export const KIND_WORDS = {
  workflow: "Workflow",
  function: "Fonction",
  event: "Événement",
  table: "Table",
} as const satisfies Record<IndexedElement["kind"], string>;

/**
 * What an element file declares, read again from the text it shows, drafts and typing included
 * (ADR 0020): undefined for any other file. The reading waits for the typing to pause: `text` is
 * the text it read, which the places it gives are in.
 */
export function useElementFile(path: string, text: string | null | undefined) {
  const deferred = useDeferredValue(text);
  return useMemo(() => {
    const kind = kindOfPath(path);
    if (deferred === null || deferred === undefined || kind === undefined || kind === "module") {
      return undefined;
    }
    return { ...readFile(path, deferred), text: deferred };
  }, [path, deferred]);
}

/**
 * An element read in the browser, with what only the index of the branch knows: the name of the
 * event its trigger imports (`orderCreatedEvent.name` in another file), and in its outline the
 * events given by their definition and the slugs of the functions it calls (ADR 0023).
 */
export function withKnownTrigger<T extends IndexedElement>(
  element: T,
  index:
    | {
        elements: {
          path: string;
          kind: string;
          declaredAs?: string;
          name?: string;
          slug?: string;
          trigger?: { type: string; event?: string };
        }[];
      }
    | undefined,
): T {
  if (element.kind !== "workflow") return element;
  const read = element as IndexedWorkflow;
  const workflow = index ? resolveWorkflow(read, index.elements) : read;
  if (workflow.trigger.type !== "event" || workflow.trigger.event !== undefined) {
    return workflow as T;
  }
  const known = index?.elements.find(
    (candidate) =>
      candidate.path === element.path &&
      candidate.kind === "workflow" &&
      candidate.declaredAs === element.declaredAs,
  );
  const event = known?.trigger?.type === "event" ? known.trigger.event : undefined;
  return (
    event === undefined ? workflow : { ...workflow, trigger: { ...workflow.trigger, event } }
  ) as T;
}

/** The identity of an element: what it is, then its name in the code. */
export function identityOf(element: IndexedElement) {
  return element.kind === "workflow" || element.kind === "function" ? element.slug : element.name;
}

/** A trigger as the reader and the API both give it. */
type Trigger =
  | { type: "http"; method?: string; path?: string }
  | { type: "event"; event?: string }
  | { type: "manual" }
  | { type: "unknown" };

/** How a workflow starts: `order.created`, `POST /orders`, by hand. */
export function TriggerChip({ element }: { element: { kind: string; trigger?: Trigger } }) {
  const { trigger } = element;
  if (element.kind !== "workflow" || trigger === undefined) return null;
  const chip = "inline-flex shrink-0 items-center gap-1 rounded border px-1.5 font-mono text-xs";
  if (trigger.type === "event") {
    return trigger.event === undefined ? null : (
      <span className={chip} title={`Lancé par l'événement ${trigger.event}`}>
        <Zap aria-hidden className="size-3 text-muted-foreground" />
        {trigger.event}
      </span>
    );
  }
  if (trigger.type === "http") {
    const route = [trigger.method, trigger.path].filter(Boolean).join(" ");
    return (
      <span className={chip} title="Lancé par une requête HTTP">
        {route || "HTTP"}
      </span>
    );
  }
  return trigger.type === "manual" ? (
    <span className={chip} title="Lancé à la main">
      manuel
    </span>
  ) : null;
}

/** In the header of an element file: its kind, its identity, its name and, for a workflow, its trigger. */
export function ElementHeading({ element }: { element: IndexedElement }) {
  const identity = identityOf(element);
  const label =
    element.kind === "workflow" || element.kind === "function" ? element.name : undefined;
  return (
    <span className="flex min-w-0 items-center gap-2" data-element={element.kind}>
      <span className="shrink-0 rounded border bg-muted px-1.5 text-xs font-medium">
        {KIND_WORDS[element.kind]}
      </span>
      {/* Cut when the row is short: whole on hover. */}
      {identity !== undefined && (
        <span className="truncate font-mono text-xs" title={identity}>
          {identity}
        </span>
      )}
      {label !== undefined && (
        <span className="truncate text-xs text-muted-foreground" title={label}>
          {label}
        </span>
      )}
      <TriggerChip element={element} />
    </span>
  );
}
