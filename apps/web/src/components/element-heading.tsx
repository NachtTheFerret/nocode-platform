import {
  type IndexedElement,
  type IndexedWorkflow,
  kindOfPath,
  readFile,
  resolveWorkflow,
} from "@repo/element-index";
import { Zap } from "lucide-react";
import { type ReactNode, useDeferredValue, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";
import { cn } from "#src/lib/utils";

/** The kind of an element, as the editor names it. */
export const KIND_WORDS = wordsOf<IndexedElement["kind"]>(
  ["workflow", "function", "event", "table"],
  (kind) => i18n.t(`workflows:kinds.${kind}`),
);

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
 * events given by their definition, and the slugs of the functions it calls and the parameters
 * of their steps (ADR 0023).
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
          steps?: { method: string; parameters?: { name: string; type?: string }[] }[];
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

/**
 * How a workflow starts: `order.created`, `POST /orders`, by hand. Whole, unless it `shrinks`
 * with the names beside it when the row is short: cut then, whole on hover, down to its icon or
 * three letters, under which it goes out of sight, all of it. An event keeps three letters at
 * least, or goes, its icon alone left: never a letter that would read as its name, nor a sliver
 * of a chip.
 */
export function TriggerChip({
  element,
  shrinks = false,
}: {
  element: { kind: string; trigger?: Trigger };
  shrinks?: boolean;
}) {
  const { t } = useTranslation("workflows");
  const { trigger } = element;
  if (element.kind !== "workflow" || trigger === undefined) return null;
  // Shrunk below its icon and three letters, the event goes to a second line of the chip, out of
  // sight.
  const chip = cn(
    "inline-flex items-center gap-1 rounded border px-1.5 font-mono text-xs",
    shrinks ? "h-[calc(1rem+2px)] max-w-max flex-wrap content-start overflow-hidden" : "shrink-0",
  );
  // Below its floor, its flex basis, the chip goes whole to a second line, out of sight.
  const fits = (shown: ReactNode) =>
    shrinks ? (
      <span className="flex h-[calc(1rem+2px)] min-w-0 flex-wrap content-start overflow-hidden">
        {/* As high as the line: alone on it, it keeps the second out of sight. */}
        <span aria-hidden className="h-full" />
        {shown}
      </span>
    ) : (
      shown
    );
  if (trigger.type === "event") {
    return trigger.event === undefined
      ? null
      : fits(
          <span
            // Its floor: its icon, its padding and its border.
            className={cn(chip, shrinks && "flex-[1_1_calc(0.75rem+14px)]")}
            title={t("trigger.event", { event: trigger.event })}
          >
            {/* As high as a line: alone on it, it stays in the middle of the chip. */}
            <Zap aria-hidden className="h-4 w-3 shrink-0 text-muted-foreground" />
            <span className={cn("truncate", shrinks && "min-w-[3ch] flex-[1_1_3ch]")}>
              {trigger.event}
            </span>
          </span>,
        );
  }
  // Its floor: three letters, its padding and its border.
  const words = cn(chip, shrinks && "flex-[1_1_calc(3ch+14px)]");
  if (trigger.type === "http") {
    const route = [trigger.method, trigger.path].filter(Boolean).join(" ");
    return fits(
      <span className={words} title={route ? t("trigger.route", { route }) : t("trigger.http")}>
        <span className="truncate">{route || "HTTP"}</span>
      </span>,
    );
  }
  return trigger.type === "manual"
    ? fits(
        <span className={words} title={t("trigger.manual")}>
          <span className="truncate">{t("trigger.manualShort")}</span>
        </span>,
      )
    : null;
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
      {/* Cut when the row is short, a few letters kept to hover: whole on hover. */}
      {identity !== undefined && (
        <span className="min-w-[3ch] truncate font-mono text-xs" title={identity}>
          {identity}
        </span>
      )}
      {label !== undefined && (
        <span className="min-w-[3ch] truncate text-xs text-muted-foreground" title={label}>
          {label}
        </span>
      )}
      <TriggerChip element={element} shrinks />
    </span>
  );
}
