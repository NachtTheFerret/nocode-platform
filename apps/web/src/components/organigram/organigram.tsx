import {
  conditionInWords,
  type IndexedWorkflow,
  type KeyedNode,
  type Location,
  type OutlineNode,
  type Words,
} from "@repo/element-index";
import {
  ChevronDown,
  ChevronRight,
  CircleX,
  Code,
  CornerDownLeft,
  Flag,
  Globe,
  Group,
  Hourglass,
  Layers,
  type LucideIcon,
  Minus,
  Moon,
  OctagonX,
  Plus,
  Repeat,
  RotateCw,
  Send,
  Shield,
  Split,
  SquareFunction,
  Undo2,
  Zap,
} from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { cn } from "#src/lib/utils";

// The organigramme of the final mockup (V2-organigramme, FINAL-RULES 24 to 27): 300 px nodes, an
// icon square and the type at the right, wires with an arrow, Si with its two branches side by
// side, the frames of Essayer and Pour chaque, Pour défaire folded in its step, the end as a pill.

/** A node's identity in the organigramme: its key as the journal has it, or its place. */
export const nodeId = (node: OutlineNode) =>
  "fullKey" in node ? node.fullKey : `${node.kind}@${node.at.from}`;

/** « ligne 12 », « lignes 12–18 ». */
export const lines = (at: Location) =>
  at.line === at.endLine ? `ligne ${at.line}` : `lignes ${at.line}–${at.endLine}`;

/** What a node is, in the editor's words, and its icon (FINAL-RULES 27, 41). */
export function describe(node: OutlineNode): {
  icon: LucideIcon;
  type: string;
  title: string;
  detail?: string;
} {
  switch (node.kind) {
    case "step": {
      const [icon, type] =
        node.does === "http"
          ? [Globe, "Appel HTTP"]
          : node.does === "function"
            ? [SquareFunction, "Fonction"]
            : node.does === "transaction"
              ? [Layers, "Transaction"]
              : [Code, "Étape de code"];
      return { icon, type, title: node.key, ...(node.detail ? { detail: node.detail } : {}) };
    }
    case "sleep": {
      // Written as plain code, a pause with no key of its own is `sleep`: its duration says more.
      const named = node.key !== "sleep";
      return {
        icon: Moon,
        type: "Dormir",
        title: named ? node.key : (node.duration ?? node.key),
        ...(named && node.duration ? { detail: node.duration } : {}),
      };
    }
    case "wait": {
      // And a wait with no key of its own is `wait:<event>`: the event says it.
      const named = !node.key.startsWith("wait:");
      return {
        icon: Hourglass,
        type: "Attendre",
        title: named ? node.key : (node.event ?? node.key),
        detail: [
          named ? node.event : undefined,
          node.timeout ? `au plus ${node.timeout}` : undefined,
        ]
          .filter(Boolean)
          .join(" · "),
      };
    }
    case "try":
      // An ordinary `try`, written as plain code, has no key (ADR 0023).
      return { icon: Shield, type: "Essayer", title: node.key ?? "Essayer" };
    case "group":
      return { icon: Group, type: "Groupe", title: node.key };
    case "emit":
      return {
        icon: Send,
        type: "Émettre",
        title: "Émettre",
        ...(node.event ? { detail: node.event } : {}),
      };
    case "rollback":
      return {
        icon: Undo2,
        type: "Défaire",
        title: node.scope === "run" ? "Défaire tout le run" : "Défaire ce bloc",
      };
    case "if": {
      // A condition a step reads has that step's key; any other is its sentence (FINAL-RULES 27).
      const key = keyOfCondition(node);
      const sentence = plain(conditionInWords(node.condition));
      return key === undefined
        ? { icon: Split, type: "Si", title: sentence }
        : { icon: Split, type: "Si", title: key, detail: `Si ${sentence}` };
    }
    case "for":
      return { icon: Repeat, type: "Pour chaque", title: "Pour chaque", detail: node.over };
    case "fail":
      return {
        icon: OctagonX,
        type: "Échouer",
        title: node.status === undefined ? "Échouer" : String(node.status),
        ...(node.message ? { detail: `« ${node.message} »` } : {}),
      };
    case "return":
      return {
        icon: CornerDownLeft,
        type: node.leaves === undefined ? "Rendre" : "Sortir du groupe",
        title: node.leaves === undefined ? "Rendre" : "Sortir du groupe",
        detail: node.value || "rien",
      };
    case "code":
      return { icon: Code, type: "Code", title: "Code" };
  }
}

/** A sentence as plain text: a name, a tooltip. */
const plain = (words: Words[]) => words.map((piece) => piece.text).join("");

/** A condition in words, what it reads in mono: « Si `delivered` est vide ». */
function Sentence({ words, strong = false }: { words: Words[]; strong?: boolean }) {
  return words.map((piece, index) =>
    piece.code ? (
      <span
        // oxlint-disable-next-line react/no-array-index-key -- the pieces never move
        key={index}
        className={cn("font-mono", strong ? "font-medium" : "text-foreground/85")}
      >
        {piece.text}
      </span>
    ) : (
      piece.text
    ),
  );
}

/** A condition read by a step of its own (`if (await step("late", …))`): that step's key. */
function keyOfCondition(node: Extract<OutlineNode, { kind: "if" }>) {
  const [check] = node.checks;
  return node.checks.length === 1 && check && "key" in check ? check.key : undefined;
}

/** How many keyed parts a list holds, at any depth: « 6 étapes ». */
function stepsIn(nodes: OutlineNode[]): number {
  return nodes.reduce((count, node) => {
    const own = "key" in node ? 1 : 0;
    switch (node.kind) {
      case "try":
        return count + own + stepsIn(node.try) + stepsIn(node.catch) + stepsIn(node.finally);
      case "if":
        return count + stepsIn(node.checks) + stepsIn(node.whenTrue) + stepsIn(node.whenFalse);
      case "for":
        return count + stepsIn(node.body);
      case "group":
        return count + stepsIn(node.body);
      default:
        return count + own;
    }
  }, 0);
}

/** « 3 essais, 2 s puis doublé ». */
function attemptsOf(node: Extract<KeyedNode, { kind: "step" }>) {
  if (node.attempts === undefined || node.attempts <= 1) return undefined;
  const delay = node.backoff?.replace(/^(\d+)(ms|s|m|h|d)$/, "$1 $2");
  return `${node.attempts} essais${delay ? `, ${delay} puis doublé` : ""}`;
}

/** The wire from one node to the next: a line and its arrow. */
function Wire({ height = 18 }: { height?: number }) {
  return (
    <span aria-hidden className="flex flex-none flex-col items-center">
      <span className="w-px bg-wire" style={{ height }} />
      <svg width="9" height="6" viewBox="0 0 9 6" className="block fill-wire">
        <path d="M0 0h9L4.5 6z" />
      </svg>
    </span>
  );
}

/** The square of a node's icon: tinted with the accent when the node is chosen. */
function IconSquare({ icon: Icon, chosen }: { icon: LucideIcon; chosen: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-[22px] flex-none items-center justify-center rounded-md border",
        chosen
          ? "border-primary/40 bg-primary/15 text-primary"
          : "border-border bg-muted text-muted-foreground",
      )}
    >
      <Icon className="size-3.5" />
    </span>
  );
}

/** A line under the first one of a node: muted, indented under the key. */
function Line({
  children,
  mono = false,
  title,
}: {
  children: ReactNode;
  mono?: boolean;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cn(
        "truncate pl-[30px] text-xs whitespace-nowrap text-muted-foreground",
        mono && "font-mono",
      )}
    >
      {children}
    </span>
  );
}

/** `POST` as a chip, then the address. */
function HttpLine({ detail }: { detail: string }) {
  const [method, ...rest] = detail.split(" ");
  const url = rest.join(" ");
  if (!url) return <Line mono>{detail}</Line>;
  return (
    <span className="flex min-w-0 items-center gap-1.5 pl-[30px] text-xs whitespace-nowrap text-muted-foreground">
      <span className="h-[18px] flex-none rounded bg-secondary px-[5px] font-mono text-[10.5px] leading-[18px] font-semibold text-foreground">
        {method}
      </span>
      <span className="truncate" title={url}>
        {url}
      </span>
    </span>
  );
}

interface Selection {
  selected: string | undefined;
  onSelect: (node: OutlineNode) => void;
  /** The text of the file: the first line of a block of code. */
  text: string | undefined;
}

/** The first line of code a block holds, as it is written. */
function firstLine(text: string | undefined, at: Location) {
  return text
    ?.slice(at.from, at.to)
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "" && !line.startsWith("//"));
}

const NODE =
  "flex w-[300px] max-w-full flex-col gap-1 rounded-[10px] border border-node-border bg-card px-3 py-[9px] text-left text-[12.5px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring";

/** One node: a button that opens its drawer, and for a step, its Pour défaire folded under it. */
function NodeCard({ node, selection }: { node: OutlineNode; selection: Selection }) {
  const [unfolded, setUnfolded] = useState(false);
  const { icon, type, title, detail } = describe(node);
  const chosen = selection.selected === nodeId(node);
  // The key in mono, or the condition of a Si in words; the type at the right.
  const keyed = "key" in node || node.kind === "if";
  const words = node.kind === "if" ? conditionInWords(node.condition) : undefined;
  const inWords = node.kind === "if" && keyOfCondition(node) === undefined;
  const main = (
    <button
      type="button"
      aria-pressed={chosen}
      onClick={() => selection.onSelect(node)}
      className={cn(
        NODE,
        node.kind === "step" &&
          node.undo.length > 0 &&
          "w-full rounded-b-none border-0 hover:bg-accent",
        chosen && node.kind !== "step" && "border-primary bg-selected ring-1 ring-primary",
        chosen &&
          node.kind === "step" &&
          node.undo.length === 0 &&
          "border-primary bg-selected ring-1 ring-primary",
      )}
    >
      <span className="flex items-center gap-2">
        <IconSquare icon={icon} chosen={chosen} />
        <span
          className={cn(
            inWords ? "line-clamp-2" : "truncate",
            keyed && !inWords && "font-mono",
            keyed && !inWords && (chosen ? "font-semibold text-foreground" : "font-medium"),
          )}
          title={node.kind === "if" ? node.condition : title}
        >
          {inWords && words ? <Sentence words={words} strong /> : title}
        </span>
        {keyed && (
          <span className="ml-auto flex-none text-[11.5px] text-muted-foreground">{type}</span>
        )}
      </span>
      {node.kind === "step" && node.does === "http" && detail ? (
        <HttpLine detail={detail} />
      ) : node.kind === "if" && words ? (
        !inWords && (
          <Line title={node.condition}>
            Si <Sentence words={words} />
          </Line>
        )
      ) : node.kind === "code" ? (
        <>
          {firstLine(selection.text, node.at) && (
            <Line mono>{firstLine(selection.text, node.at)}</Line>
          )}
          <Line>{lines(node.at)}</Line>
        </>
      ) : (
        detail && (
          <Line mono={node.kind !== "fail"} title={detail}>
            {detail}
          </Line>
        )
      )}
      {node.kind === "step" && attemptsOf(node) && <Line>{attemptsOf(node)}</Line>}
      {node.kind === "step" && node.skipWith !== undefined && (
        <Line>
          en cas d'échec, continuer avec <span className="font-mono">{node.skipWith}</span>
        </Line>
      )}
      {node.kind === "step" &&
        node.does === "transaction" &&
        node.emits &&
        node.emits.length > 0 && (
          <Line>
            émet <span className="font-mono">{node.emits.join(", ")}</span>
          </Line>
        )}
    </button>
  );
  if (node.kind !== "step" || node.undo.length === 0) return main;
  const [undo] = node.undo;
  const undoKey = undo && "key" in undo ? undo.key : "défaire";
  const undoAttempts = undo?.kind === "step" && undo.attempts ? ` · ${undo.attempts} essais` : "";
  const undoDetail = undo?.kind === "step" && undo.detail ? ` · ${undo.detail}` : "";
  return (
    <div className="flex flex-col items-center">
      <div
        className={cn(
          "w-[300px] max-w-full overflow-hidden rounded-[10px] border border-node-border bg-card",
          chosen && "border-primary bg-selected ring-1 ring-primary",
        )}
      >
        {main}
        <button
          type="button"
          aria-expanded={unfolded}
          title={`Pour défaire : ${undoKey}${undoDetail}${undoAttempts}`}
          onClick={() => setUnfolded(!unfolded)}
          className={cn(
            "flex h-[30px] w-full items-center gap-1.5 border-t px-3 text-left text-xs whitespace-nowrap text-muted-foreground hover:bg-accent",
            chosen ? "border-primary/40" : "border-border",
          )}
        >
          {unfolded ? (
            <ChevronDown aria-hidden className="size-3" />
          ) : (
            <ChevronRight aria-hidden className="size-3" />
          )}
          <Undo2 aria-hidden className="size-3" />
          Pour défaire : <span className="font-mono text-foreground/85">{undoKey}</span>
          {undoAttempts}
        </button>
      </div>
      {/* Unfolded, it leaves the card: a frame of its own under the step, as wide as it needs. */}
      {unfolded && (
        <>
          <span aria-hidden className="h-2.5 w-px bg-wire" />
          <Part label="Pour défaire" tone="muted" icon={Undo2}>
            <Flow nodes={node.undo} selection={selection} />
          </Part>
        </>
      )}
    </div>
  );
}

/** What ends a flow, as the end of the workflow does: Échouer, Rendre, Fin. A pill as wide as its words. */
const PILL =
  "inline-flex h-[34px] w-max max-w-[300px] items-center gap-2 rounded-full border px-3.5 text-[12.5px] whitespace-nowrap";
const PILL_BUTTON = `${PILL} text-left outline-none focus-visible:ring-2 focus-visible:ring-ring`;

/** Échouer: a red pill, and where the failure goes inside an Essayer. */
function FailNode({
  node,
  selection,
  insideTry,
}: {
  node: Extract<OutlineNode, { kind: "fail" }>;
  selection: Selection;
  insideTry: boolean;
}) {
  const chosen = selection.selected === nodeId(node);
  return (
    <span className="flex flex-col items-center">
      <button
        type="button"
        aria-pressed={chosen}
        onClick={() => selection.onSelect(node)}
        className={cn(
          PILL_BUTTON,
          "border-destructive/45 bg-destructive/12 hover:bg-destructive/20",
          chosen && "ring-1 ring-primary",
        )}
      >
        <OctagonX aria-hidden className="size-3.5 flex-none text-destructive" />
        <span className="truncate">
          Échouer {node.status !== undefined && <span className="font-mono">{node.status}</span>}{" "}
          {node.message && <span>« {node.message} »</span>}
        </span>
      </button>
      {insideTry && (
        <span className="mt-1 text-[11px] whitespace-nowrap text-muted-foreground">
          va dans « En cas d'échec »
        </span>
      )}
    </span>
  );
}

/**
 * Rendre: the answer of the workflow, a pill as the end is. In the function of a group, Sortir du
 * groupe: what the group gives, the run going on after it.
 */
function ReturnNode({
  node,
  selection,
}: {
  node: Extract<OutlineNode, { kind: "return" }>;
  selection: Selection;
}) {
  const chosen = selection.selected === nodeId(node);
  const verb = node.leaves === undefined ? "Rendre" : "Sortir du groupe";
  return (
    <button
      type="button"
      aria-pressed={chosen}
      title={node.value ? `${verb} ${node.value}` : undefined}
      onClick={() => selection.onSelect(node)}
      className={cn(
        PILL_BUTTON,
        "border-node-border bg-card hover:bg-accent",
        chosen && "border-primary bg-selected ring-1 ring-primary",
      )}
    >
      <CornerDownLeft aria-hidden className="size-3.5 flex-none text-muted-foreground" />
      {node.leaves === undefined ? (
        <span className="truncate">
          Rendre{" "}
          {node.value ? (
            <span className="font-mono">{node.value}</span>
          ) : (
            <span className="text-muted-foreground">rien</span>
          )}
        </span>
      ) : (
        <span className="truncate">
          Sortir du groupe
          {node.value ? (
            <>
              {" "}
              avec <span className="font-mono">{node.value}</span>
            </>
          ) : null}
        </span>
      )}
    </button>
  );
}

/** A frame around nodes: the parts of Essayer, and Pour chaque. */
function Frame({
  header,
  width,
  children,
}: {
  header: ReactNode;
  width: number;
  children: ReactNode;
}) {
  return (
    <div
      // As wide as the mockup draws it, or as what it holds: an Essayer inside a Pour chaque.
      className="w-max rounded-xl border border-node-border bg-canvas-frame"
      style={{ minWidth: width }}
    >
      <div className="flex h-10 items-center gap-2 border-b px-3 text-[12.5px]">{header}</div>
      {children}
    </div>
  );
}

/** « En cas d'échec » and « Toujours »: dashed, their title in capitals. */
function Part({
  label,
  tone,
  icon,
  children,
}: {
  label: string;
  tone: "danger" | "muted";
  icon?: LucideIcon;
  children: ReactNode;
}) {
  const Icon = icon ?? (tone === "danger" ? CircleX : RotateCw);
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        "flex flex-col items-center rounded-[10px] border border-dashed px-2.5 pt-2 pb-3",
        tone === "danger" ? "border-destructive/45" : "border-node-border",
      )}
    >
      <span
        className={cn(
          "mb-1.5 flex h-[22px] items-center gap-1.5 self-stretch text-[10.5px] font-semibold tracking-[0.06em] uppercase",
          tone === "danger" ? "text-destructive" : "text-muted-foreground",
        )}
      >
        <Icon aria-hidden className="size-[13px]" />
        {label}
      </span>
      {children}
    </div>
  );
}

/**
 * Whether a list of nodes ends the block it is in: it fails, answers, or each branch of its last Si
 * does. What follows a Si is reached only by the branches that do not stop.
 */
function stops(nodes: OutlineNode[]): boolean {
  const last = nodes.at(-1);
  if (!last) return false;
  if (last.kind === "fail" || last.kind === "return") return true;
  return (
    last.kind === "if" &&
    last.whenTrue.length > 0 &&
    last.whenFalse.length > 0 &&
    stops(last.whenTrue) &&
    stops(last.whenFalse)
  );
}

/** The pill of a branch, its words in the middle of its height. */
const LABEL =
  "inline-flex h-5 items-center rounded-full border border-node-border px-[7px] text-[11px] leading-none whitespace-nowrap";

/** One branch of a Si: its half of the bar, its pill, its arrow and its nodes. */
function Branch({
  side,
  label,
  nodes,
  selection,
  insideTry,
  merges,
}: {
  side: "left" | "right";
  label: string;
  nodes: OutlineNode[];
  selection: Selection;
  insideTry: boolean;
  /** Something follows the Si: the branches that go on join it. */
  merges: boolean;
}) {
  return (
    <div
      data-branch={side}
      className={cn(
        "relative flex flex-col items-center px-2",
        nodes.length === 0 && "min-w-[120px]",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "absolute top-0 h-px bg-wire",
          side === "left" ? "right-0 left-1/2" : "right-1/2 left-0",
        )}
      />
      <span aria-hidden className="h-2.5 w-px bg-wire" />
      {nodes.length === 0 ? (
        <span className={cn(LABEL, "border-dashed text-muted-foreground")}>{label} : rien</span>
      ) : (
        <>
          <span className={cn(LABEL, "bg-card")}>{label}</span>
          <Wire height={8} />
          {/* A Si at the end of a branch that joins: it joins first, then the branch does. */}
          <Flow nodes={nodes} selection={selection} insideTry={insideTry} continues={merges} />
        </>
      )}
      {/* A branch that goes on joins the other under the Si; one that fails or answers stops. */}
      {/* Room under the tallest branch before the bar: 16 px, its wire through it on a branch that goes on. */}
      {merges && stops(nodes) && <span aria-hidden className="h-4 flex-none" />}
      {merges && !stops(nodes) && <span aria-hidden className="min-h-4 w-px flex-1 bg-wire" />}
    </div>
  );
}

/**
 * The two branches of a Si, each as wide as itself (V2-organigramme). Each draws its half of the bar
 * on top, from its middle to the other: the stem of the Si, in the middle of the two, falls on it.
 * The bar that joins them at the bottom runs from the middle of each branch that goes on to the wire
 * that goes down, in the middle too: measured, since the widths of the two are not the same.
 */
function Branches({
  node,
  selection,
  insideTry,
  followed,
}: {
  node: Extract<OutlineNode, { kind: "if" }>;
  selection: Selection;
  insideTry: boolean;
  followed: boolean;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [join, setJoin] = useState<{ left: number; right: number }>();
  const leftGoesOn = followed && !stops(node.whenTrue);
  const rightGoesOn = followed && !stops(node.whenFalse);
  useLayoutEffect(() => {
    const element = grid.current;
    if (!element || !(leftGoesOn || rightGoesOn)) {
      setJoin(undefined);
      return;
    }
    const measure = () => {
      const width = element.offsetWidth;
      const columns = [...element.children].filter(
        (child): child is HTMLElement =>
          child instanceof HTMLElement && child.dataset.branch !== undefined,
      );
      const middles = columns
        .filter((column) => (column.dataset.branch === "left" ? leftGoesOn : rightGoesOn))
        .map((column) => column.offsetLeft + column.offsetWidth / 2);
      const points = [width / 2, ...middles];
      // In hundredths of the width: the zoom of the chart changes neither.
      setJoin({
        left: (Math.min(...points) / width) * 100,
        right: 100 - (Math.max(...points) / width) * 100,
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  }, [leftGoesOn, rightGoesOn]);
  return (
    <div
      ref={grid}
      role="group"
      aria-label={`Branches de ${describe(node).title}`}
      className="relative grid w-max grid-cols-[max-content_max-content]"
    >
      <Branch
        side="left"
        label="Alors"
        nodes={node.whenTrue}
        selection={selection}
        insideTry={insideTry}
        merges={followed}
      />
      <Branch
        side="right"
        label="Sinon"
        nodes={node.whenFalse}
        selection={selection}
        insideTry={insideTry}
        merges={followed}
      />
      {join && (
        <span
          aria-hidden
          className="absolute bottom-0 h-px bg-wire"
          style={{ left: `${join.left}%`, right: `${join.right}%` }}
        />
      )}
    </div>
  );
}

/** A list of nodes, one under the other, joined by wires. */
function Flow({
  nodes,
  selection,
  insideTry = false,
  continues = false,
}: {
  nodes: OutlineNode[];
  selection: Selection;
  insideTry?: boolean;
  /** Something follows the whole list: the end of the workflow, after its own flow. */
  continues?: boolean;
}) {
  return (
    <div className="flex flex-col items-center">
      {nodes.map((node, index) => (
        <div key={nodeId(node)} className="flex flex-col items-center">
          {index > 0 && <Wire />}
          <Piece
            node={node}
            selection={selection}
            insideTry={insideTry}
            followed={index < nodes.length - 1 || continues}
          />
        </div>
      ))}
    </div>
  );
}

/** A node with what it holds: the branches of a Si, the frames of Essayer and Pour chaque. */
function Piece({
  node,
  selection,
  insideTry,
  followed,
}: {
  node: OutlineNode;
  selection: Selection;
  /** Whether a node follows it in its flow. */
  followed: boolean;
  insideTry: boolean;
}) {
  switch (node.kind) {
    case "fail":
      return <FailNode node={node} selection={selection} insideTry={insideTry} />;
    case "return":
      return <ReturnNode node={node} selection={selection} />;
    case "if":
      return (
        <div className="flex flex-col items-center">
          <NodeCard node={node} selection={selection} />
          <span aria-hidden className="h-3 w-px bg-wire" />
          <Branches node={node} selection={selection} insideTry={insideTry} followed={followed} />
        </div>
      );
    case "for":
      return (
        <Frame
          width={360}
          header={
            <>
              <IconSquare icon={Repeat} chosen={false} />
              <span className="truncate text-[11.5px] whitespace-nowrap text-muted-foreground">
                Pour chaque élément de{" "}
                <span className="font-mono text-foreground">{node.over}</span>
              </span>
            </>
          }
        >
          <div className="flex flex-col items-center px-3 py-4">
            <Flow nodes={node.body} selection={selection} insideTry={insideTry} />
          </div>
        </Frame>
      );
    case "group": {
      const count = stepsIn(node.body);
      return (
        <Frame
          width={360}
          header={
            <button
              type="button"
              aria-pressed={selection.selected === nodeId(node)}
              onClick={() => selection.onSelect(node)}
              className="-mx-3 flex h-full flex-1 items-center gap-2 rounded-t-[11px] px-3 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            >
              <IconSquare icon={Group} chosen={selection.selected === nodeId(node)} />
              <span className="truncate font-mono font-medium">{node.key}</span>
              <span className="text-[11.5px] text-muted-foreground">Groupe</span>
              <span className="ml-auto flex-none text-[11.5px] text-muted-foreground">
                {count} étape{count > 1 ? "s" : ""}
              </span>
            </button>
          }
        >
          <div className="flex flex-col items-center px-3 py-4">
            <Flow nodes={node.body} selection={selection} insideTry={insideTry} />
          </div>
        </Frame>
      );
    }
    case "try": {
      const count = stepsIn(node.try);
      return (
        <Frame
          width={460}
          header={
            <button
              type="button"
              aria-pressed={selection.selected === nodeId(node)}
              onClick={() => selection.onSelect(node)}
              className="-mx-3 flex h-full flex-1 items-center gap-2 rounded-t-[11px] px-3 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            >
              <IconSquare icon={Shield} chosen={selection.selected === nodeId(node)} />
              {node.key !== undefined && <span className="font-mono font-medium">{node.key}</span>}
              <span className="text-[11.5px] text-muted-foreground">Essayer</span>
              <span className="ml-auto text-[11.5px] text-muted-foreground">
                {count} étape{count > 1 ? "s" : ""}
              </span>
            </button>
          }
        >
          <div className="flex flex-col items-center px-3 py-4">
            <Flow nodes={node.try} selection={selection} insideTry={node.catch.length > 0} />
          </div>
          {(node.catch.length > 0 || node.finally.length > 0) && (
            <div className="flex flex-col gap-3 border-t px-3 py-3.5">
              {node.catch.length > 0 && (
                <Part label="En cas d'échec" tone="danger">
                  <Flow nodes={node.catch} selection={selection} />
                </Part>
              )}
              {node.finally.length > 0 && (
                <Part label="Toujours" tone="muted">
                  <Flow nodes={node.finally} selection={selection} />
                </Part>
              )}
            </div>
          )}
        </Frame>
      );
    }
    default:
      return <NodeCard node={node} selection={selection} />;
  }
}

/** How a workflow starts, at the top of its organigramme. */
function TriggerNode({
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
    <div className={NODE.replace("hover:bg-accent", "")}>
      <span className="flex items-center gap-2">
        <IconSquare icon={trigger.type === "http" ? Globe : Zap} chosen={false} />
        <span className="truncate">
          {event !== undefined ? (
            <>
              Quand <span className="font-mono font-medium">{event}</span> est émis
            </>
          ) : route !== undefined ? (
            "Quand on appelle sa route"
          ) : trigger.type === "manual" ? (
            "Lancé à la main"
          ) : (
            "Déclencheur inconnu"
          )}
        </span>
        <span className="ml-auto flex-none text-[11.5px] text-muted-foreground">Déclencheur</span>
      </span>
      {route && <HttpLine detail={route} />}
      {inputFields && inputFields.length > 0 && (
        <Line>
          entrée <span className="font-mono">{inputFields.join(", ")}</span>
        </Line>
      )}
    </div>
  );
}

/**
 * The organigramme of a workflow, read from its code (ADR 0019): its trigger at the top, then each
 * part in the order of the code, down to its end. Read only for now: a click opens the drawer.
 */
export function Organigram({
  workflow,
  text,
  inputFields,
  drawerOpen = false,
  selected,
  onSelect,
}: {
  workflow: IndexedWorkflow;
  /** The text of the file, for the first line of each block of code. */
  text: string | undefined;
  /** The fields of the event that starts it, as the index of the branch knows them. */
  inputFields?: string[] | undefined;
  /** The room the drawer takes at the right: the chart centres in what it leaves. */
  drawerOpen?: boolean;
  selected: string | undefined;
  onSelect: (node: OutlineNode) => void;
}) {
  const [zoom, setZoom] = useState(1);
  const scroller = useRef<HTMLDivElement>(null);
  // A chart wider than the pane opens on its middle, where its trigger is, not on its left side.
  const shown = `${workflow.path}#${workflow.declaredAs ?? ""}`;
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element) element.scrollLeft = (element.scrollWidth - element.clientWidth) / 2;
  }, [shown]);
  const selection = { selected, onSelect, text };
  const answers = workflow.trigger.type === "http";
  const zoomTo = (next: number) =>
    setZoom(Math.min(1.5, Math.max(0.5, Math.round(next * 10) / 10)));
  return (
    <div className="relative h-full">
      <div
        ref={scroller}
        className={cn("h-full overflow-auto bg-canvas", drawerOpen && "pr-[25rem]")}
      >
        <div
          role="group"
          aria-label={`Organigramme de ${workflow.slug ?? workflow.declaredAs ?? "ce workflow"}`}
          className="flex min-w-max flex-col items-center px-3 pt-5 pb-16"
          style={{ zoom }}
        >
          <TriggerNode workflow={workflow} inputFields={inputFields} />
          <Wire />
          {workflow.outline.length > 0 ? (
            <>
              <Flow nodes={workflow.outline} selection={selection} continues />
              <Wire />
            </>
          ) : null}
          <span
            title={
              answers
                ? "Lancé par HTTP : la réponse est ce que le workflow rend."
                : "Lancé par un événement : personne n'attend de réponse."
            }
            className={cn(PILL, "border-node-border bg-card text-muted-foreground")}
          >
            <Flag aria-hidden className="size-3.5" />
            {answers ? "Fin · la réponse part" : "Fin · pas de réponse (lancé par un événement)"}
          </span>
        </div>
      </div>
      <div
        role="group"
        aria-label="Zoom"
        className="absolute bottom-4 left-4 inline-flex items-center gap-0.5 rounded-[9px] border bg-popover p-0.5"
      >
        <button
          type="button"
          aria-label="Dézoomer"
          title="Dézoomer"
          onClick={() => zoomTo(zoom - 0.1)}
          className="flex size-7 items-center justify-center rounded-[7px] text-muted-foreground hover:bg-accent"
        >
          <Minus aria-hidden className="size-4" />
        </button>
        <button
          type="button"
          title="Revenir à 100 %"
          onClick={() => setZoom(1)}
          className="h-7 rounded-[7px] px-1.5 font-mono text-xs tabular-nums hover:bg-accent"
        >
          {Math.round(zoom * 100)} %
        </button>
        <button
          type="button"
          aria-label="Zoomer"
          title="Zoomer"
          onClick={() => zoomTo(zoom + 0.1)}
          className="flex size-7 items-center justify-center rounded-[7px] text-muted-foreground hover:bg-accent"
        >
          <Plus aria-hidden className="size-4" />
        </button>
      </div>
    </div>
  );
}
