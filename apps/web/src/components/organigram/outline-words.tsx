import {
  conditionInWords,
  type DbCondition,
  type DbConnective,
  type DbOperation,
  type DbOperator,
  type KeyedNode,
  type Location,
  type OutlineNode,
  type StepAction,
  type Trigger,
  type Words,
} from "@repo/element-index";
import {
  Code,
  CornerDownLeft,
  Database,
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

import { CodeChip } from "#src/components/code-text";
import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";
import { cn } from "#src/lib/utils";

// What the views of a workflow say of each part of its outline (ADR 0019): the organigramme, the
// pile and the marks of the code use the same words.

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

/** A part as the views know it between two readings of the outline: its id, its kind, its place. */
export interface PartRef {
  id: string;
  kind: OutlineNode["kind"];
  path: number[];
}

/** What a part is known by now, to find it again in a later reading. */
export function refOf(outline: OutlineNode[], node: OutlineNode): PartRef {
  return { id: nodeId(node), kind: node.kind, path: pathTo(outline, node) ?? [] };
}

/** Whether a part has no key: its id is its place, which moves with the text. */
export const unkeyed = (ref: PartRef) => ref.id.startsWith(`${ref.kind}@`);

/**
 * A part chosen before the outline was read again: by its key, or, `byPlace`, at the same place of
 * the outline when it is of the same kind. A part with no key is only found by its place, whose
 * offset moves with the text; one with a key only by its key, unless it was just renamed.
 */
export function findChosen(
  outline: OutlineNode[],
  chosen: PartRef,
  byPlace = unkeyed(chosen),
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
  if (found || !byPlace) return found;
  return atPlace(outline, chosen);
}

/** The part at the place of a ref in the outline, when it is of the same kind. */
export function atPlace(outline: OutlineNode[], ref: PartRef): OutlineNode | undefined {
  let nodes = outline;
  let node: OutlineNode | undefined;
  for (const index of ref.path) {
    node = nodes[index];
    if (!node) return undefined;
    nodes = partsIn(node);
  }
  return node?.kind === ref.kind ? node : undefined;
}

/** The first part, in the order of the code, that starts at an offset. */
export function partAt(outline: OutlineNode[], offset: number): OutlineNode | undefined {
  for (const node of outline) {
    if (node.at.from === offset) return node;
    const inner = partAt(partsIn(node), offset);
    if (inner) return inner;
  }
  return undefined;
}

/**
 * Whether a part is the step that undoes another: the reader gives it the place of the call of the
 * step it undoes, so an edit names it by that place and `undo` (ADR 0023).
 */
export function undoesStep(outline: OutlineNode[], target: OutlineNode): boolean {
  let found = false;
  const visit = (nodes: OutlineNode[]) => {
    for (const node of nodes) {
      if (found) return;
      if (
        node.kind === "step" &&
        node.at.from === target.at.from &&
        node.undo.some((undo) => nodeId(undo) === nodeId(target))
      ) {
        found = true;
      } else visit(partsIn(node));
    }
  };
  visit(outline);
  return found;
}

/** What a database step does, in the editor's words (F-tiroirs-donnees). */
export const DB_OPERATIONS = wordsOf(
  ["read", "list", "count", "sum", "insert", "update", "delete"],
  (operation) => i18n.t(`parts:database.${operation}`),
);

/** A comparison of a `where` as it reads: `gte` is `≥`, `ilike` « contient ». */
export const DB_SYMBOLS: Record<DbOperator, string> = {
  eq: "=",
  ne: "≠",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  get ilike() {
    return i18n.t("parts:operators.ilike");
  },
  get inArray() {
    return i18n.t("parts:operators.inArray");
  },
  get isNull() {
    return i18n.t("parts:operators.isNull");
  },
  get isNotNull() {
    return i18n.t("parts:operators.isNotNull");
  },
};

/** How the conditions of a `where` hold together, as they read: `or` is « ou ». */
export const DB_CONNECTIVES: Record<DbConnective, string> = wordsOf(["and", "or"], (connective) =>
  i18n.t(`parts:connectives.${connective}`),
);

/** A condition of the code in words, in the language shown. */
export const conditionSaid = (condition: string) =>
  conditionInWords(
    condition,
    wordsOf(
      ["and", "or", "not", "contains", "containsNot", "empty", "notEmpty", "true", "false"],
      (word) => i18n.t(`parts:condition.${word}`),
    ),
  );

/** The table a database step names: its name in the database, or its variable. */
export const tableOfStep = (database: DbOperation) => database.tableName ?? database.table.local;

const conditionWords = ({ column, operator, value }: DbCondition) =>
  [column, DB_SYMBOLS[operator], value?.code].filter(Boolean).join(" ");

/**
 * What a database step says on its card: its table, then what a row must hold (`où id =
 * orderId et (status = "paid" ou total < 3)`) or how many columns an insert writes, and how many
 * rows a read of rows gives at most.
 */
export function databaseDetail(database: DbOperation) {
  const { where, values } = database;
  const conditions =
    where && "conditions" in where && where.conditions.length > 0
      ? i18n.t("parts:where", {
          conditions: where.conditions
            .map((item) =>
              "connective" in item
                ? `(${item.conditions.map(conditionWords).join(` ${DB_CONNECTIVES[item.connective]} `)})`
                : conditionWords(item),
            )
            .join(` ${DB_CONNECTIVES[where.connective]} `),
        })
      : undefined;
  const count = values && "fields" in values ? values.fields.length : undefined;
  const written =
    database.operation === "insert" && count !== undefined
      ? i18n.t("parts:values", { count })
      : undefined;
  const most =
    database.operation === "list" && database.limit !== undefined
      ? i18n.t("parts:atMost", { value: database.limit })
      : undefined;
  // A total names the column it adds up: `chantier_hours.hours`.
  const read =
    database.summed === undefined
      ? tableOfStep(database)
      : `${tableOfStep(database)}.${database.summed}`;
  return [read, conditions ?? written, most].filter(Boolean).join(" · ");
}

/** « 3 actions »: what a step does, a query's check counted as an action of its own (P11). */
export function actionCount(actions: readonly StepAction[]) {
  const count = actions.reduce(
    (total, action) => total + (action.kind === "database" && action.database.noRow ? 2 : 1),
    0,
  );
  return i18n.t("parts:actions.count", { count });
}

/** « ligne 12 », « lignes 12–18 ». */
export const lines = (at: Location) =>
  at.line === at.endLine
    ? i18n.t("parts:line", { line: at.line })
    : i18n.t("parts:lines", { from: at.line, to: at.endLine });

/**
 * A part with a name of its own to change: a key, or the method of a step (V3: « Identifiant »);
 * not a step that calls a function, whose name is the function's.
 */
export const renamable = (node: OutlineNode): node is Extract<OutlineNode, { key: unknown }> =>
  "key" in node && !(node.kind === "step" && node.calls);

/** What a node is, in the editor's words, and its icon (FINAL-RULES 27, 41). */
export function describe(node: OutlineNode): {
  icon: LucideIcon;
  type: string;
  title: string;
  detail?: string;
} {
  switch (node.kind) {
    case "step": {
      if (node.database) {
        const detail = databaseDetail(node.database);
        return {
          icon: Database,
          type: DB_OPERATIONS[node.database.operation],
          title: node.key,
          detail,
        };
      }
      if (node.actions?.length) {
        // It does more than one thing (P11): an HTTP call among them makes it no « Appel HTTP ».
        const [icon, type] =
          node.does === "transaction"
            ? [Layers, i18n.t("parts:kinds.transaction")]
            : [Code, i18n.t("parts:kinds.code")];
        return { icon, type, title: node.key, detail: actionCount(node.actions) };
      }
      const [icon, type] =
        node.does === "http"
          ? [Globe, i18n.t("parts:kinds.http")]
          : node.does === "function"
            ? [SquareFunction, i18n.t("parts:kinds.function")]
            : node.does === "transaction"
              ? [Layers, i18n.t("parts:kinds.transaction")]
              : [Code, i18n.t("parts:kinds.code")];
      return { icon, type, title: node.key, ...(node.detail ? { detail: node.detail } : {}) };
    }
    case "sleep": {
      // Written as plain code, a pause with no key of its own is `sleep`: its duration says more.
      const named = node.key !== "sleep";
      return {
        icon: Moon,
        type: i18n.t("parts:kinds.sleep"),
        title: named ? node.key : (node.duration ?? node.key),
        ...(named && node.duration ? { detail: node.duration } : {}),
      };
    }
    case "wait": {
      // And a wait with no key of its own is `wait:<event>`: the event says it.
      const named = !node.key.startsWith("wait:");
      return {
        icon: Hourglass,
        type: i18n.t("parts:kinds.wait"),
        title: named ? node.key : (node.event ?? node.key),
        detail: [
          named ? node.event : undefined,
          node.timeout ? i18n.t("parts:atMost", { value: node.timeout }) : undefined,
        ]
          .filter(Boolean)
          .join(" · "),
      };
    }
    case "try":
      // An ordinary `try` has no key: a group around it names its steps (ADR 0023).
      return { icon: Shield, type: i18n.t("parts:kinds.try"), title: i18n.t("parts:kinds.try") };
    case "group":
      return { icon: Group, type: i18n.t("parts:kinds.group"), title: node.key };
    case "emit":
      return {
        icon: Send,
        type: i18n.t("parts:kinds.emit"),
        title: i18n.t("parts:kinds.emit"),
        ...(node.event ? { detail: node.event } : {}),
      };
    case "rollback":
      return {
        icon: Undo2,
        type: i18n.t("parts:kinds.undo"),
        title:
          node.scope === "run" ? i18n.t("parts:kinds.undoRun") : i18n.t("parts:kinds.undoBlock"),
      };
    case "if": {
      // A condition a step reads has that step's key; any other is its sentence (FINAL-RULES 27).
      const key = keyOfCondition(node);
      const sentence = plain(conditionSaid(node.condition));
      return key === undefined
        ? { icon: Split, type: i18n.t("parts:kinds.if"), title: sentence }
        : {
            icon: Split,
            type: i18n.t("parts:kinds.if"),
            title: key,
            detail: i18n.t("parts:ifSentence", { sentence }),
          };
    }
    case "for":
      return node.while === undefined
        ? {
            icon: Repeat,
            type: i18n.t("parts:kinds.for"),
            title: i18n.t("parts:kinds.for"),
            detail: node.over,
          }
        : {
            icon: Repeat,
            type: i18n.t("parts:kinds.repeat"),
            title: i18n.t("parts:kinds.repeat"),
            detail: i18n.t("parts:whileSentence", { sentence: plain(conditionSaid(node.while)) }),
          };
    case "fail":
      return {
        icon: OctagonX,
        type: i18n.t("parts:kinds.fail"),
        title: node.status === undefined ? i18n.t("parts:kinds.fail") : String(node.status),
        ...(node.message ? { detail: i18n.t("parts:quoted", { text: node.message }) } : {}),
      };
    case "return":
      return {
        icon: CornerDownLeft,
        type:
          node.leaves === undefined ? i18n.t("parts:kinds.return") : i18n.t("parts:kinds.leave"),
        title:
          node.leaves === undefined ? i18n.t("parts:kinds.return") : i18n.t("parts:kinds.leave"),
        detail: node.value || i18n.t("parts:nothing"),
      };
    case "code":
      return { icon: Code, type: i18n.t("parts:kinds.block"), title: i18n.t("parts:kinds.block") };
  }
}

/** What the end of a workflow says, by what starts it: whether someone waits for what it gives. */
export function endOf(trigger: Trigger): { text: string; title: string } {
  switch (trigger.type) {
    case "http":
      return {
        text: i18n.t("parts:end.http"),
        title: i18n.t("parts:end.httpHint"),
      };
    case "event":
      return {
        text: i18n.t("parts:end.event"),
        title: i18n.t("parts:end.eventHint"),
      };
    case "manual":
      return {
        text: i18n.t("parts:end.manual"),
        title: i18n.t("parts:end.manualHint"),
      };
    default:
      return {
        text: i18n.t("parts:end.unknown"),
        title: i18n.t("parts:end.unknownHint"),
      };
  }
}

/** A sentence as plain text: a name, a tooltip. */
export const plain = (words: Words[]) => words.map((piece) => piece.text).join("");

/** A condition in words, what it reads as pills of code: « Si `delivered` est vide ». */
export function Sentence({ words, strong = false }: { words: Words[]; strong?: boolean }) {
  return words.map((piece, index) =>
    piece.code ? (
      <CodeChip
        // oxlint-disable-next-line react/no-array-index-key -- the pieces never move
        key={index}
        code={piece.text}
        className={cn(strong && "font-medium")}
      />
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
  return delay
    ? i18n.t("parts:attemptsDoubled", { count: node.attempts, delay })
    : i18n.t("parts:attempts", { count: node.attempts });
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
