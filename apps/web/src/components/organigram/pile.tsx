import { conditionInWords, type IndexedWorkflow, type OutlineNode } from "@repo/element-index";
import {
  ChevronDown,
  ChevronRight,
  CircleX,
  Flag,
  Globe,
  type LucideIcon,
  Plus,
  RotateCw,
  Undo2,
  Zap,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import {
  attemptsOf,
  describe,
  firstLine,
  keyOfCondition,
  lines,
  nodeId,
  Sentence,
  stepsIn,
} from "#src/components/organigram/outline-words";
import { Button } from "#src/components/ui/button";
import { cn } from "#src/lib/utils";

// The pile of the final mockup (F-pile): the workflow one part under the other, as its code reads,
// its blocks indented under their header and folded with a chevron; the trigger at the top and the
// end at the bottom (ADR 0019). A click opens the drawer, which writes the part's settings; its
// end adds a part (ADR 0019, revised 2026-11-25).

/** What one level indents: the chevron of the level above. */
const INDENT = 20;

/**
 * The line that runs down a level, under the chevron of the row it is in: drawn by the list itself,
 * which holds nothing but its rows.
 */
const guide = (depth: number) =>
  depth === 0
    ? undefined
    : {
        backgroundImage: "linear-gradient(var(--border), var(--border))",
        backgroundSize: "1px 100%",
        backgroundPosition: `${8 + (depth - 1) * INDENT + 7}px 0`,
        backgroundRepeat: "no-repeat",
      };

/** What the pile knows as it draws: the chosen part, what is folded, where it is. */
interface Context {
  selected: string | undefined;
  onSelect: (node: OutlineNode) => void;
  text: string | undefined;
  /** Whether each foldable row is open, by its id; a row not in it is as it opens. */
  open: ReadonlyMap<string, boolean>;
  toggle: (id: string, opensAs: boolean) => void;
}

/** Where a part is: its depth, the group whose steps `rollback()` undoes, a try that catches. */
interface Place {
  depth: number;
  group: string | undefined;
  /** A failure here goes to the « En cas d'échec » of a try. */
  caught: boolean;
}

const isOpen = (context: Context, id: string, opensAs: boolean) => context.open.get(id) ?? opensAs;

/** The chevron of a row that holds others, or its room. */
function Chevron({
  open,
  label,
  onToggle,
}: {
  open: boolean | undefined;
  label: string;
  onToggle: () => void;
}) {
  if (open === undefined) return <span aria-hidden className="w-4 flex-none" />;
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={`${open ? "Replier" : "Déplier"} ${label}`}
      onClick={onToggle}
      className="flex size-4 flex-none items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Icon aria-hidden className="size-3.5" />
    </button>
  );
}

/** « Alors », « Sinon »: the first row of a branch says which one it starts. */
function Lead({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex h-5 flex-none items-center rounded-full border border-node-border px-[7px] text-[11px] leading-none whitespace-nowrap text-muted-foreground">
      {children}
    </span>
  );
}

/** What follows the type: muted, cut at the end of the row. */
function Detail({ children, mono = false }: { children: ReactNode; mono?: boolean }) {
  return (
    <span
      className={cn(
        "min-w-0 truncate text-xs whitespace-nowrap text-muted-foreground",
        mono && "font-mono",
      )}
    >
      {children}
    </span>
  );
}

/** `POST` as a chip, then the address. */
function HttpDetail({ detail, more }: { detail: string; more: string | undefined }) {
  const [method, ...rest] = detail.split(" ");
  const url = rest.join(" ");
  if (!url) return <Detail mono>{detail}</Detail>;
  return (
    <>
      <span className="h-[18px] flex-none rounded bg-secondary px-[5px] font-mono text-[10.5px] leading-[18px] font-semibold text-foreground">
        {method}
      </span>
      <Detail>
        {url}
        {more && ` · ${more}`}
      </Detail>
    </>
  );
}

/** What a part says after its type, on its row. */
function NodeDetail({ node, place }: { node: OutlineNode; place: Place }) {
  const { detail } = describe(node);
  switch (node.kind) {
    case "step": {
      const more = [
        attemptsOf(node),
        node.skipWith === undefined
          ? undefined
          : `si l'étape échoue, continuer avec ${node.skipWith}`,
        node.does === "transaction" && node.emits?.length ? `émet ${node.emits.join(", ")}` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      if (node.does === "http" && detail) return <HttpDetail detail={detail} more={more} />;
      return detail || more ? (
        <Detail mono={!more}>{[detail, more].filter(Boolean).join(" · ")}</Detail>
      ) : null;
    }
    case "group":
    case "try": {
      const count = stepsIn(node.kind === "group" ? node.body : node.try);
      return (
        <Detail>
          {count} étape{count > 1 ? "s" : ""}
        </Detail>
      );
    }
    case "if": {
      const key = keyOfCondition(node);
      const empty =
        node.whenFalse.length === 0
          ? "Sinon : rien"
          : node.whenTrue.length === 0
            ? "Alors : rien"
            : undefined;
      return (
        <Detail>
          {key !== undefined && (
            <>
              Si <Sentence words={conditionInWords(node.condition)} />
            </>
          )}
          {key !== undefined && empty && " · "}
          {empty}
        </Detail>
      );
    }
    case "for":
      return (
        <Detail>
          élément de <span className="font-mono text-foreground/85">{node.over}</span>
        </Detail>
      );
    case "rollback":
      // `rollback()` undoes the steps of the nearest group, or of the run (ADR 0023).
      return node.scope === "run" || place.group === undefined ? (
        <Detail>défait les étapes du run</Detail>
      ) : (
        <Detail>
          défait les étapes de <span className="font-mono text-foreground/85">{place.group}</span>
        </Detail>
      );
    case "return":
      return node.value ? <Detail mono>{node.value}</Detail> : <Detail>rien</Detail>;
    case "code":
      // Its first line, which the row reads in the text of the file.
      return null;
    default:
      return detail ? <Detail mono={node.kind !== "fail"}>{detail}</Detail> : null;
  }
}

/** The muted words at the right of a row: where a failure goes, the lines of a block of code. */
function After({ children }: { children: ReactNode }) {
  return (
    <span className="ml-auto flex-none pl-3 text-xs whitespace-nowrap text-muted-foreground">
      {children}
    </span>
  );
}

/**
 * What a row names: a key in mono then its type, the condition of a Si in words as the organigramme
 * says it, or the type alone for what has no key.
 */
function Name({ node }: { node: OutlineNode }) {
  const { type, title } = describe(node);
  const key = (text: string) => (
    <span className="max-w-[40%] flex-none truncate font-mono font-semibold" title={text}>
      {text}
    </span>
  );
  switch (node.kind) {
    case "step":
    case "sleep":
    case "wait":
    case "group":
      return (
        <>
          {key(title)}
          <span className="flex-none">{type}</span>
        </>
      );
    case "if": {
      const checked = keyOfCondition(node);
      return (
        <>
          {checked === undefined ? (
            <span className="min-w-0 truncate" title={node.condition}>
              <Sentence words={conditionInWords(node.condition)} strong />
            </span>
          ) : (
            key(checked)
          )}
          <span className="flex-none">{type}</span>
        </>
      );
    }
    case "fail":
      return (
        <span className="flex-none">
          Échouer {node.status !== undefined && <span className="font-mono">{node.status}</span>}
        </span>
      );
    case "rollback":
      return <span className="flex-none">{title}</span>;
    default:
      return <span className="flex-none">{type}</span>;
  }
}

/** One row of the pile: its chevron, then the button that opens its drawer. */
function Row({
  node,
  place,
  context,
  open,
  lead,
}: {
  node: OutlineNode;
  place: Place;
  context: Context;
  /** Whether what it holds shows; undefined for a row that holds nothing. */
  open: boolean | undefined;
  lead: ReactNode;
}) {
  const { icon: Icon, title } = describe(node);
  const id = nodeId(node);
  const chosen = context.selected === id;
  const failing = node.kind === "fail";
  const code = node.kind === "code" ? firstLine(context.text, node.at) : undefined;
  return (
    <div
      className={cn(
        "flex min-h-10 items-center gap-1.5 rounded-lg pr-2 hover:bg-accent/60",
        chosen && "bg-selected ring-1 ring-primary hover:bg-selected",
      )}
      style={{ paddingLeft: 8 + place.depth * INDENT }}
    >
      <Chevron open={open} label={title} onToggle={() => context.toggle(id, open === false)} />
      <button
        type="button"
        aria-pressed={chosen}
        onClick={() => context.onSelect(node)}
        className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-md text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Icon
          aria-hidden
          className={cn(
            "size-4 flex-none",
            failing ? "text-destructive" : chosen ? "text-primary" : "text-muted-foreground",
          )}
        />
        {lead && <Lead>{lead}</Lead>}
        <Name node={node} />
        {node.kind === "code" && code ? (
          <Detail mono>{code}</Detail>
        ) : (
          <NodeDetail node={node} place={place} />
        )}
        {failing && place.caught && <After>va dans « En cas d'échec »</After>}
        {node.kind === "code" && <After>{lines(node.at)}</After>}
      </button>
    </div>
  );
}

/** A part of a try, « En cas d'échec » or « Toujours »: its title in capitals, then its parts. */
function Section({
  id,
  label,
  tone,
  nodes,
  place,
  context,
}: {
  id: string;
  label: string;
  tone: "danger" | "muted";
  nodes: OutlineNode[];
  place: Place;
  context: Context;
}) {
  const open = isOpen(context, id, true);
  const Icon: LucideIcon = tone === "danger" ? CircleX : RotateCw;
  return (
    <li role="group" aria-label={label}>
      <div
        className="flex h-8 items-center gap-1.5 pr-2"
        style={{ paddingLeft: 8 + place.depth * INDENT }}
      >
        <Chevron open={open} label={label} onToggle={() => context.toggle(id, !open)} />
        <Icon
          aria-hidden
          className={cn(
            "size-[13px] flex-none",
            tone === "danger" ? "text-destructive" : "text-muted-foreground",
          )}
        />
        <span
          className={cn(
            "text-[10.5px] font-semibold tracking-[0.06em] whitespace-nowrap uppercase",
            tone === "danger" ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {label}
        </span>
        <span aria-hidden className="ml-2 h-px flex-1 bg-border" />
      </div>
      {open && (
        <Rows nodes={nodes} place={{ ...place, depth: place.depth + 1 }} context={context} />
      )}
    </li>
  );
}

/** The Pour défaire of a step: folded under it, its own parts once open. */
function UndoRow({
  node,
  place,
  context,
}: {
  node: Extract<OutlineNode, { kind: "step" }>;
  place: Place;
  context: Context;
}) {
  const id = `undo:${nodeId(node)}`;
  const open = isOpen(context, id, false);
  const [undo] = node.undo;
  const undoKey = undo && "key" in undo ? undo.key : "défaire";
  const undoAttempts = undo?.kind === "step" && undo.attempts ? ` · ${undo.attempts} essais` : "";
  return (
    <li>
      <div
        className="flex h-8 items-center gap-1.5 pr-2 text-xs text-muted-foreground"
        style={{ paddingLeft: 8 + place.depth * INDENT }}
      >
        <Chevron
          open={open}
          label={`Pour défaire : ${undoKey}`}
          onToggle={() => context.toggle(id, !open)}
        />
        <Undo2 aria-hidden className="size-3.5 flex-none" />
        <span className="truncate whitespace-nowrap">
          Pour défaire : <span className="font-mono text-foreground/85">{undoKey}</span>
          {undoAttempts}
        </span>
      </div>
      {open && (
        <Rows nodes={node.undo} place={{ ...place, depth: place.depth + 1 }} context={context} />
      )}
    </li>
  );
}

/** A part and what it holds: the parts of a block under its header, a step's Pour défaire. */
function Item({
  node,
  place,
  context,
  lead,
}: {
  node: OutlineNode;
  place: Place;
  context: Context;
  lead?: ReactNode;
}) {
  const id = nodeId(node);
  const inner = { ...place, depth: place.depth + 1 };
  const holds =
    node.kind === "group" ||
    node.kind === "try" ||
    node.kind === "for" ||
    node.kind === "if" ||
    (node.kind === "step" && node.undo.length > 0);
  const open = holds ? isOpen(context, id, true) : undefined;
  const row = <Row node={node} place={place} context={context} open={open} lead={lead} />;
  if (!open) return <li>{row}</li>;
  switch (node.kind) {
    case "group":
      return (
        <li>
          {row}
          <Rows nodes={node.body} place={{ ...inner, group: node.key }} context={context} />
        </li>
      );
    case "for":
      return (
        <li>
          {row}
          <Rows nodes={node.body} place={inner} context={context} />
        </li>
      );
    case "try":
      return (
        <li>
          {row}
          <Rows
            nodes={node.try}
            place={{ ...inner, caught: node.catch.length > 0 }}
            context={context}
          />
          {(node.catch.length > 0 || node.finally.length > 0) && (
            <ol className="flex flex-col" style={guide(inner.depth)}>
              {node.catch.length > 0 && (
                <Section
                  id={`catch:${id}`}
                  label="En cas d'échec"
                  tone="danger"
                  nodes={node.catch}
                  place={inner}
                  context={context}
                />
              )}
              {node.finally.length > 0 && (
                <Section
                  id={`finally:${id}`}
                  label="Toujours"
                  tone="muted"
                  nodes={node.finally}
                  place={inner}
                  context={context}
                />
              )}
            </ol>
          )}
        </li>
      );
    case "if":
      return (
        <li>
          {row}
          <Rows nodes={node.whenTrue} place={inner} context={context} lead="Alors" />
          <Rows nodes={node.whenFalse} place={inner} context={context} lead="Sinon" />
        </li>
      );
    case "step":
      return (
        <li>
          {row}
          <ol className="flex flex-col" style={guide(inner.depth)}>
            <UndoRow node={node} place={inner} context={context} />
          </ol>
        </li>
      );
    default:
      return <li>{row}</li>;
  }
}

/** Parts one under the other; the first of a branch says which one it starts. */
function Rows({
  nodes,
  place,
  context,
  lead,
}: {
  nodes: OutlineNode[];
  place: Place;
  context: Context;
  lead?: ReactNode;
}) {
  if (nodes.length === 0) return null;
  return (
    <ol className="flex flex-col" style={guide(place.depth)}>
      {nodes.map((node, index) => (
        <Item
          key={nodeId(node)}
          node={node}
          place={place}
          context={context}
          lead={index === 0 ? lead : undefined}
        />
      ))}
    </ol>
  );
}

/** How a workflow starts: the first row of its pile. */
function TriggerRow({
  workflow,
  inputFields,
}: {
  workflow: IndexedWorkflow;
  inputFields: string[] | undefined;
}) {
  const { trigger } = workflow;
  const event = trigger.type === "event" ? (trigger.event ?? trigger.reference?.local) : undefined;
  const route =
    trigger.type === "http" ? [trigger.method, trigger.path].filter(Boolean).join(" ") : undefined;
  return (
    <li className="flex min-h-10 items-center gap-2 pr-2 pl-[30px] text-[13px]">
      {trigger.type === "http" ? (
        <Globe aria-hidden className="size-4 flex-none text-muted-foreground" />
      ) : (
        <Zap aria-hidden className="size-4 flex-none text-muted-foreground" />
      )}
      <span className="flex-none">
        {event !== undefined ? (
          <>
            Quand <span className="font-mono font-semibold">{event}</span> est émis
          </>
        ) : route !== undefined ? (
          "Quand on appelle sa route"
        ) : trigger.type === "manual" ? (
          "Lancé à la main"
        ) : (
          "Déclencheur inconnu"
        )}
      </span>
      {route && <HttpDetail detail={route} more={undefined} />}
      {inputFields && inputFields.length > 0 && (
        <Detail>
          entrée <span className="font-mono">{inputFields.join(", ")}</span>
        </Detail>
      )}
      <After>Déclencheur</After>
    </li>
  );
}

/**
 * The pile of a workflow, read from its code (ADR 0019): its trigger, then each part in the order
 * of the code, its blocks indented and folded on demand, down to its end. A click opens the drawer.
 */
export function Pile({
  workflow,
  text,
  inputFields,
  drawerOpen = false,
  selected,
  onSelect,
  onAddAtEnd,
  locked = false,
}: {
  workflow: IndexedWorkflow;
  /** The text of the file, for the first line of each block of code. */
  text: string | undefined;
  /** The fields of the event that starts it, as the index of the branch knows them. */
  inputFields?: string[] | undefined;
  /** The room the drawer takes at the right. */
  drawerOpen?: boolean;
  selected: string | undefined;
  onSelect: (node: OutlineNode) => void;
  /** Opens the menu that adds a part at the end, under its button; none where it is read only. */
  onAddAtEnd?: ((opener: HTMLElement) => void) | undefined;
  /** A merge on its way: « Ajouter une partie » stays in its place, disabled, as the drawer's. */
  locked?: boolean;
}) {
  const [open, setOpen] = useState<ReadonlyMap<string, boolean>>(new Map());
  const context: Context = {
    selected,
    onSelect,
    text,
    open,
    toggle: (id, opensAs) => setOpen((current) => new Map(current).set(id, opensAs)),
  };
  const answers = workflow.trigger.type === "http";
  return (
    <div className={cn("h-full overflow-auto", drawerOpen && "pr-[25rem]")}>
      <ol
        aria-label={`Pile de ${workflow.slug ?? workflow.declaredAs ?? "ce workflow"}`}
        className="mx-auto flex max-w-[56rem] flex-col px-4 pt-3 pb-16"
      >
        <TriggerRow workflow={workflow} inputFields={inputFields} />
        {workflow.outline.map((node) => (
          <Item
            key={nodeId(node)}
            node={node}
            place={{ depth: 0, group: undefined, caught: false }}
            context={context}
          />
        ))}
        <li className="flex min-h-10 items-center gap-2 pr-2 pl-[30px] text-[13px]">
          <span
            className="flex items-center gap-2"
            title={
              answers
                ? "Lancé par HTTP : la réponse est ce que le workflow rend."
                : "Lancé par un événement : personne n'attend de réponse."
            }
          >
            <Flag aria-hidden className="size-4 flex-none text-muted-foreground" />
            {answers ? "Fin · la réponse part" : "Fin · pas de réponse (lancé par un événement)"}
          </span>
          {onAddAtEnd && (
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto"
              title="Ajouter une partie à la fin du workflow, avant ce qu'il rend"
              disabled={locked}
              onClick={(click) => onAddAtEnd(click.currentTarget)}
            >
              <Plus aria-hidden /> Ajouter une partie
            </Button>
          )}
        </li>
      </ol>
    </div>
  );
}
