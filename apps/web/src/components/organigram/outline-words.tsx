import {
  conditionInWords,
  type KeyedNode,
  type Location,
  type OutlineNode,
  type Words,
} from "@repo/element-index";
import {
  Code,
  CornerDownLeft,
  Globe,
  Group,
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
} from "lucide-react";

import { cn } from "#src/lib/utils";

// What the views of a workflow say of each part of its outline (ADR 0019): the organigramme, the
// pile and the frames of the code use the same words.

/** A node's identity in the views of a workflow: its key as the journal has it, or its place. */
export const nodeId = (node: OutlineNode) =>
  "fullKey" in node ? node.fullKey : `${node.kind}@${node.at.from}`;

/** The parts a part holds, in the order of the code. */
function partsIn(node: OutlineNode): OutlineNode[] {
  switch (node.kind) {
    case "group":
    case "for":
      return node.body;
    case "try":
      return [...node.try, ...node.catch, ...node.finally];
    case "if":
      return [...node.checks, ...node.whenTrue, ...node.whenFalse];
    case "step":
      return node.undo;
    default:
      return [];
  }
}

/** Where a part is in its outline: the index of each part that holds it, then its own. */
export function pathTo(outline: OutlineNode[], target: OutlineNode): number[] | undefined {
  for (const [index, node] of outline.entries()) {
    if (node === target || nodeId(node) === nodeId(target)) return [index];
    const inner = pathTo(partsIn(node), target);
    if (inner) return [index, ...inner];
  }
  return undefined;
}

/**
 * A part chosen before the outline was read again: by its key, or for a part with none, whose
 * place moves with the text, at the same place of the outline when it is of the same kind.
 */
export function findChosen(
  outline: OutlineNode[],
  chosen: { id: string; kind: OutlineNode["kind"]; path: number[] },
): OutlineNode | undefined {
  let found: OutlineNode | undefined;
  const visit = (nodes: OutlineNode[]) => {
    for (const node of nodes) {
      if (found) return;
      if (nodeId(node) === chosen.id) found = node;
      else visit(partsIn(node));
    }
  };
  visit(outline);
  if (found) return found;
  let nodes = outline;
  let node: OutlineNode | undefined;
  for (const index of chosen.path) {
    node = nodes[index];
    if (!node) return undefined;
    nodes = partsIn(node);
  }
  return node?.kind === chosen.kind ? node : undefined;
}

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
      // An ordinary `try` has no key: a group around it names its steps (ADR 0023).
      return { icon: Shield, type: "Essayer", title: "Essayer" };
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
export const plain = (words: Words[]) => words.map((piece) => piece.text).join("");

/** A condition in words, what it reads in mono: « Si `delivered` est vide ». */
export function Sentence({ words, strong = false }: { words: Words[]; strong?: boolean }) {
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
export function keyOfCondition(node: Extract<OutlineNode, { kind: "if" }>) {
  const [check] = node.checks;
  return node.checks.length === 1 && check && "key" in check ? check.key : undefined;
}

/** How many keyed parts a list holds, at any depth: « 6 étapes ». */
export function stepsIn(nodes: OutlineNode[]): number {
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
export function attemptsOf(node: Extract<KeyedNode, { kind: "step" }>) {
  if (node.attempts === undefined || node.attempts <= 1) return undefined;
  const delay = node.backoff?.replace(/^(\d+)(ms|s|m|h|d)$/, "$1 $2");
  return `${node.attempts} essais${delay ? `, ${delay} puis doublé` : ""}`;
}

/** The first line of code a block holds, as it is written. */
export function firstLine(text: string | undefined, at: Location) {
  return text
    ?.slice(at.from, at.to)
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "" && !line.startsWith("//"));
}

/**
 * Whether a list of nodes ends the block it is in: it fails, answers, or each branch of its last Si
 * does. What follows a Si is reached only by the branches that do not stop.
 */
export function stops(nodes: OutlineNode[]): boolean {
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
