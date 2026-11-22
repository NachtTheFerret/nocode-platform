import type { IndexedWorkflow, Location, OutlineNode } from "@repo/element-index";
import {
  Code,
  CornerDownLeft,
  Flag,
  Globe,
  Hand,
  Hourglass,
  Layers,
  type LucideIcon,
  Moon,
  OctagonX,
  Repeat,
  Send,
  Shield,
  Split,
  SquareFunction,
  Undo2,
  Zap,
} from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "#src/lib/utils";

/** A node's identity in the organigramme: its key as the journal has it, or its place. */
export const nodeId = (node: OutlineNode) =>
  "fullKey" in node ? node.fullKey : `${node.kind}@${node.at.from}`;

/** What a node is, in the editor's words, and its icon (FINAL-RULES 27, 41). */
export function describe(node: OutlineNode): {
  icon: LucideIcon;
  type: string;
  title: string;
  detail?: string;
} {
  switch (node.kind) {
    case "step": {
      const type =
        node.does === "http"
          ? "Appel HTTP"
          : node.does === "function"
            ? "Appeler une fonction"
            : node.does === "transaction"
              ? "Transaction"
              : "Étape de code";
      const icon =
        node.does === "http"
          ? Globe
          : node.does === "function"
            ? SquareFunction
            : node.does === "transaction"
              ? Layers
              : Code;
      return { icon, type, title: node.key, ...(node.detail ? { detail: node.detail } : {}) };
    }
    case "sleep":
      return {
        icon: Moon,
        type: "Dormir",
        title: node.key,
        ...(node.duration ? { detail: node.duration } : {}),
      };
    case "wait":
      return {
        icon: Hourglass,
        type: "Attendre",
        title: node.key,
        detail: [node.event, node.timeout ? `au plus ${node.timeout}` : undefined]
          .filter(Boolean)
          .join(" · "),
      };
    case "try":
      return { icon: Shield, type: "Essayer", title: node.key };
    case "emit":
      return { icon: Send, type: "Émettre", title: node.event ?? "un événement" };
    case "rollback":
      return {
        icon: Undo2,
        type: "Défaire",
        title: node.scope === "run" ? "tout le run" : "le bloc",
      };
    case "if":
      return { icon: Split, type: "Si", title: node.condition };
    case "for":
      return { icon: Repeat, type: "Pour chaque", title: node.over };
    case "fail":
      return {
        icon: OctagonX,
        type: "Échouer",
        title: node.status === undefined ? "Échouer" : String(node.status),
        ...(node.message ? { detail: `« ${node.message} »` } : {}),
      };
    case "return":
      return { icon: CornerDownLeft, type: "Rendre", title: node.value || "rien" };
    case "code":
      return { icon: Code, type: "Code", title: lines(node.at) };
  }
}

/** « ligne 12 », « lignes 12–18 ». */
export const lines = (at: Location) =>
  at.line === at.endLine ? `ligne ${at.line}` : `lignes ${at.line}–${at.endLine}`;

/** The thin line between two nodes of a flow. */
const Connector = () => <div aria-hidden className="mx-auto h-5 w-px bg-border" />;

interface Selection {
  selected: string | undefined;
  onSelect: (node: OutlineNode) => void;
}

/** One node: a button that opens its drawer. */
function NodeCard({ node, selection }: { node: OutlineNode; selection: Selection }) {
  const { icon: Icon, type, title, detail } = describe(node);
  const chosen = selection.selected === nodeId(node);
  const failing = node.kind === "fail";
  return (
    <button
      type="button"
      aria-pressed={chosen}
      onClick={() => selection.onSelect(node)}
      className={cn(
        "flex w-[300px] max-w-full items-start gap-2 rounded-lg border bg-card px-3 py-2 text-left text-sm outline-none",
        "hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
        chosen && "border-primary ring-1 ring-primary",
        failing && "border-destructive/50 bg-destructive/10",
        node.kind === "code" && "border-dashed text-muted-foreground",
      )}
    >
      <span
        className={cn(
          "flex size-6 shrink-0 items-center justify-center rounded-md border bg-muted",
          failing && "border-destructive/40 text-destructive",
        )}
      >
        <Icon aria-hidden className="size-3.5" />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate">
          <span className={cn("font-mono", chosen ? "font-semibold" : "font-medium")} title={title}>
            {title}
          </span>{" "}
          <span className="text-xs text-muted-foreground">· {type}</span>
        </span>
        {detail && (
          <span className="truncate font-mono text-xs text-muted-foreground" title={detail}>
            {detail}
          </span>
        )}
      </span>
    </button>
  );
}

/** A frame around nodes: Essayer, En cas d'échec, Toujours, Pour chaque, Pour défaire. */
function Frame({
  label,
  tone = "default",
  children,
}: {
  label: ReactNode;
  tone?: "default" | "danger" | "muted";
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-2 rounded-xl border p-3",
        tone === "danger" && "border-dashed border-destructive/50",
        tone === "muted" && "border-dashed",
      )}
    >
      <span
        className={cn(
          "self-start text-xs font-semibold",
          tone === "danger" ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {label}
      </span>
      {children}
    </div>
  );
}

/** A list of nodes, one under the other, joined by lines. */
function Flow({
  nodes,
  selection,
  empty,
}: {
  nodes: OutlineNode[];
  selection: Selection;
  empty?: string;
}) {
  if (nodes.length === 0) {
    return empty ? <p className="text-xs text-muted-foreground">{empty}</p> : null;
  }
  return (
    <div className="flex flex-col items-center">
      {nodes.map((node, index) => (
        <div key={nodeId(node)} className="flex flex-col items-center">
          {index > 0 && <Connector />}
          <Part node={node} selection={selection} />
        </div>
      ))}
    </div>
  );
}

/** A node with what it holds: the branches of a Si, the frames of Essayer and Pour chaque. */
function Part({ node, selection }: { node: OutlineNode; selection: Selection }) {
  switch (node.kind) {
    case "if":
      return (
        <div className="flex flex-col items-center">
          <NodeCard node={node} selection={selection} />
          {node.checks.length > 0 && (
            <div className="mt-2">
              <Frame label="La condition lit">
                <Flow nodes={node.checks} selection={selection} />
              </Frame>
            </div>
          )}
          <Connector />
          <div className="flex items-start gap-12">
            <Frame label="Alors">
              <Flow nodes={node.whenTrue} selection={selection} empty="Rien" />
            </Frame>
            <Frame label="Sinon">
              <Flow nodes={node.whenFalse} selection={selection} empty="Rien" />
            </Frame>
          </div>
        </div>
      );
    case "for":
      return (
        <Frame label={`Pour chaque · ${node.over}`}>
          <Flow nodes={node.body} selection={selection} empty="Rien" />
        </Frame>
      );
    case "try":
      return (
        <div className="flex flex-col items-center gap-2">
          <Frame
            label={
              <span className="flex items-center gap-1.5">
                <Shield aria-hidden className="size-3.5" /> Essayer ·{" "}
                <span className="font-mono">{node.key}</span>
              </span>
            }
          >
            <Flow nodes={node.try} selection={selection} empty="Rien" />
          </Frame>
          {node.catch.length > 0 && (
            <Frame label="En cas d'échec" tone="danger">
              <Flow nodes={node.catch} selection={selection} />
            </Frame>
          )}
          {node.finally.length > 0 && (
            <Frame label="Toujours" tone="muted">
              <Flow nodes={node.finally} selection={selection} />
            </Frame>
          )}
        </div>
      );
    case "step":
      return (
        <div className="flex flex-col items-center gap-2">
          <NodeCard node={node} selection={selection} />
          {node.undo.length > 0 && (
            <Frame label="Pour défaire" tone="muted">
              <Flow nodes={node.undo} selection={selection} />
            </Frame>
          )}
        </div>
      );
    default:
      return <NodeCard node={node} selection={selection} />;
  }
}

/** How a workflow starts, at the top of its organigramme. */
function TriggerCard({ workflow }: { workflow: IndexedWorkflow }) {
  const { trigger } = workflow;
  const [Icon, text] =
    trigger.type === "event"
      ? [Zap, trigger.event ?? trigger.reference?.local ?? "un événement"]
      : trigger.type === "http"
        ? [Globe, [trigger.method, trigger.path].filter(Boolean).join(" ") || "une requête HTTP"]
        : trigger.type === "manual"
          ? [Hand, "à la main"]
          : [Zap, "déclencheur inconnu"];
  return (
    <div className="flex w-[300px] max-w-full items-center gap-2 rounded-lg border bg-muted/50 px-3 py-2 text-sm">
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="text-xs text-muted-foreground">Lancé par</span>
      <span className="truncate font-mono">{text}</span>
    </div>
  );
}

/**
 * The organigramme of a workflow, read from its code (ADR 0019): its trigger at the top, then each
 * part in the order of the code, down to its end. Read only for now: a click opens the drawer.
 */
export function Organigram({
  workflow,
  selected,
  onSelect,
}: {
  workflow: IndexedWorkflow;
  selected: string | undefined;
  onSelect: (node: OutlineNode) => void;
}) {
  const selection = { selected, onSelect };
  const answers = workflow.trigger.type === "http";
  return (
    <div
      role="group"
      aria-label={`Organigramme de ${workflow.slug ?? workflow.declaredAs ?? "ce workflow"}`}
      className="flex min-w-max flex-col items-center p-8"
    >
      <TriggerCard workflow={workflow} />
      <Connector />
      <Flow nodes={workflow.outline} selection={selection} empty="Aucune étape." />
      <Connector />
      <div className="flex items-center gap-2 rounded-full border px-3 py-1 text-xs text-muted-foreground">
        <Flag aria-hidden className="size-3.5" />
        {answers ? "Fin · la réponse part" : "Fin"}
      </div>
    </div>
  );
}
