import { type IndexedWorkflow, type OutlineNode } from "@repo/element-index";
import {
  ChevronDown,
  ChevronRight,
  CircleX,
  CornerDownLeft,
  Flag,
  Globe,
  Group,
  type LucideIcon,
  Minus,
  OctagonX,
  Plus,
  Repeat,
  RotateCw,
  Shield,
  Undo2,
  Zap,
} from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import { CodeChip } from "#src/components/code-text";
import {
  type AddPlace,
  type Adds,
  afterIn,
  emptyIn,
  firstIn,
  type Into,
} from "#src/components/organigram/adding";
import {
  attemptsOf,
  conditionSaid,
  describe,
  endOf,
  firstLine,
  keyOfCondition,
  lines,
  nodeId,
  Sentence,
  stepsIn,
  stops,
} from "#src/components/organigram/outline-words";
import {
  ActionButton,
  actionCode,
  actionKey,
  type ActionRow,
  actionRows,
  actionSummary,
  FOLDED_BEYOND,
  hasActions,
} from "#src/components/organigram/step-actions";
import { cn } from "#src/lib/utils";

// The organigramme of the final mockup (V2-organigramme, FINAL-RULES 24 to 27): 300 px nodes, an
// icon square and the type at the right, wires with an arrow, Si with its two branches side by
// side, the frames of Essayer and Pour chaque, Pour défaire folded in its step, the end as a pill.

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

/**
 * A « + » that adds a part where it is: on the wire between two nodes, above the first of a list or
 * under its last. Shown to the pointer over it; beside the chosen node, always shown and reached
 * with Tab. Out of the chosen node, it is out of the tab order and of what a screen reader reads:
 * one on every wire would double what it reads of the chart.
 */
function AddGap({
  place,
  edge,
  shown,
  locked,
}: {
  place: AddPlace;
  /** On the wire it is in the middle of; above the node it is on, or under it. */
  edge: "middle" | "top" | "bottom";
  shown: boolean;
  locked: boolean;
}) {
  const live = !locked && "group-hover/add:opacity-100 group-focus-visible/add:opacity-100";
  return (
    <button
      type="button"
      aria-label={place.label}
      title={place.label}
      aria-hidden={shown ? undefined : true}
      tabIndex={shown ? 0 : -1}
      disabled={locked}
      onClick={(click) => place.open(click.currentTarget)}
      className={cn(
        "group/add absolute left-1/2 z-10 flex h-4 w-10 -translate-x-1/2 items-center justify-center outline-none",
        edge === "middle" && "top-1/2 -translate-y-1/2",
        edge === "top" && "bottom-full",
        edge === "bottom" && "top-full",
      )}
    >
      <span
        className={cn(
          "flex size-4 items-center justify-center rounded-full border border-primary bg-card text-primary opacity-0 group-focus-visible/add:ring-2 group-focus-visible/add:ring-ring",
          live,
          shown && (locked ? "opacity-50" : "opacity-100"),
        )}
      >
        <Plus aria-hidden className="size-3" />
      </span>
    </button>
  );
}

/** In the place of a list with no part: a dashed box that adds the first. */
function EmptyAdd({
  text,
  label,
  open,
  locked,
}: {
  text: string;
  label: string;
  open: AddPlace["open"];
  locked: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={locked}
      onClick={(click) => open(click.currentTarget)}
      className="inline-flex h-[34px] w-max items-center gap-1.5 rounded-[10px] border border-dashed border-primary/60 px-3 text-xs whitespace-nowrap text-primary outline-none hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
    >
      <Plus aria-hidden className="size-3.5" /> {text}
    </button>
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
  /** The action of the chosen step chosen from its box, by its place among them. */
  action?: number | undefined;
  /** Chooses a part, or an action of a step: its drawer opens on it. */
  onSelect: (node: OutlineNode, action?: number) => void;
  /** The text of the file: the first line of a block of code. */
  text: string | undefined;
  /** None where nothing is written. */
  adds?: Adds | undefined;
  /** A merge on its way: the « + » stay where they are, disabled. */
  locked?: boolean;
}

const NODE =
  "flex w-[300px] max-w-full flex-col gap-1 rounded-[10px] border border-node-border bg-card px-3 py-[9px] text-left text-[12.5px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring";

/** One node: a button that opens its drawer, and for a step, its Pour défaire folded under it. */
function NodeCard({ node, selection }: { node: OutlineNode; selection: Selection }) {
  const { t } = useTranslation("parts");
  const [unfolded, setUnfolded] = useState(false);
  const { icon, type, title, detail } = describe(node);
  const chosen = selection.selected === nodeId(node);
  // What a step does, a box each: folded at once beyond three (P11 C), until it is folded by hand.
  const acted = hasActions(node) ? actionRows(node.actions) : undefined;
  const [actionsOpenAs, setActionsOpenAs] = useState<boolean>();
  const actionsOpen = actionsOpenAs ?? (acted !== undefined && acted.length <= FOLDED_BEYOND);
  // A card that holds more than its button: its actions, its Pour défaire.
  const framed = node.kind === "step" && (node.undo.length > 0 || acted !== undefined);
  // Its detail says how many actions it does, not a query.
  const counted = node.kind === "step" && acted !== undefined && node.database === undefined;
  // The key in mono, or the condition of a Si in words; the type at the right.
  const keyed = "key" in node || node.kind === "if";
  const words = node.kind === "if" ? conditionSaid(node.condition) : undefined;
  const inWords = node.kind === "if" && keyOfCondition(node) === undefined;
  const main = (
    <button
      type="button"
      aria-pressed={chosen}
      onClick={() => selection.onSelect(node)}
      className={cn(
        NODE,
        framed && "w-full rounded-b-none border-0 hover:bg-accent",
        // Room for the chevron of its actions, at the right of its title.
        acted && "pr-10",
        chosen && !framed && "border-primary bg-selected ring-1 ring-primary",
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
      {node.kind === "step" && node.does === "http" && !node.actions && detail ? (
        <HttpLine detail={detail} />
      ) : node.kind === "if" && words ? (
        !inWords && (
          <Line title={node.condition}>
            <Trans
              t={t}
              i18nKey="ifCondition"
              components={{ condition: <Sentence words={words} /> }}
            />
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
          // « 3 actions » is words, not code.
          <Line mono={node.kind !== "fail" && !counted} title={detail}>
            {detail}
          </Line>
        )
      )}
      {node.kind === "step" && attemptsOf(node) && <Line>{attemptsOf(node)}</Line>}
      {node.kind === "step" && node.skipWith !== undefined && (
        <Line>
          <Trans
            t={t}
            i18nKey="onFailure"
            components={{ value: <CodeChip code={node.skipWith} /> }}
          />
        </Line>
      )}
      {node.kind === "step" &&
        node.does === "transaction" &&
        node.emits &&
        node.emits.length > 0 && (
          <Line>
            <Trans
              t={t}
              i18nKey="emits"
              values={{ events: node.emits.join(", ") }}
              components={{ events: <span className="font-mono" /> }}
            />
          </Line>
        )}
    </button>
  );
  if (node.kind !== "step" || !framed) return main;
  const [undo] = node.undo;
  const undoKey = undo && "key" in undo ? undo.key : t("undo.key");
  const undoAttempts =
    undo?.kind === "step" && undo.attempts ? ` · ${t("attempts", { count: undo.attempts })}` : "";
  const undoDetail = undo?.kind === "step" && undo.detail ? ` · ${undo.detail}` : "";
  const summary = acted && actionSummary(acted);
  return (
    <div className="flex flex-col items-center">
      <div
        className={cn(
          "relative w-[300px] max-w-full overflow-hidden rounded-[10px] border border-node-border bg-card",
          chosen && "border-primary bg-selected ring-1 ring-primary",
        )}
      >
        {main}
        {acted && (
          <>
            {/* At the right of its title, out of its button: what the step does folds there. */}
            <button
              type="button"
              aria-expanded={actionsOpen}
              aria-label={t(actionsOpen ? "actions.fold" : "actions.unfold", { name: title })}
              onClick={() => setActionsOpenAs(!actionsOpen)}
              className="absolute top-[9px] right-2 flex size-[22px] items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              {actionsOpen ? (
                <ChevronDown aria-hidden className="size-3.5" />
              ) : (
                <ChevronRight aria-hidden className="size-3.5" />
              )}
            </button>
            {actionsOpen ? (
              <ol
                aria-label={t("actions.of", { name: title })}
                className="flex flex-col gap-1 px-2.5 pb-2.5"
              >
                {acted.map((row, index) => (
                  <ActionBox
                    key={actionKey(row)}
                    step={node}
                    row={row}
                    index={index}
                    selection={selection}
                  />
                ))}
              </ol>
            ) : (
              summary && (
                <div className="px-2.5 pb-2.5">
                  <button
                    type="button"
                    aria-expanded={false}
                    onClick={() => setActionsOpenAs(true)}
                    className="flex h-[26px] w-full min-w-0 items-center gap-1.5 rounded-md border border-dashed border-node-border px-2 text-left text-xs whitespace-nowrap text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="min-w-0 truncate">{summary.shown}</span>
                    {summary.more > 0 && (
                      <span className="ml-auto h-[18px] flex-none rounded bg-secondary px-[5px] font-mono text-[11px] leading-[18px] text-foreground/85">
                        +{summary.more}
                      </span>
                    )}
                  </button>
                </div>
              )
            )}
          </>
        )}
        {undo && (
          <button
            type="button"
            aria-expanded={unfolded}
            title={`${t("undo.named", { name: undoKey })}${undoDetail}${undoAttempts}`}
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
            <Trans
              t={t}
              i18nKey="undo.of"
              values={{ name: undoKey }}
              components={{ step: <span className="font-mono text-foreground/85" /> }}
            />
            {undoAttempts}
          </button>
        )}
      </div>
      {/* Unfolded, it leaves the card: a frame of its own under the step, as wide as it needs. */}
      {unfolded && (
        <>
          <span aria-hidden className="h-2.5 w-px bg-wire" />
          <Part label={t("undo.title")} tone="muted" icon={Undo2}>
            <Flow nodes={node.undo} selection={selection} />
          </Part>
        </>
      )}
    </div>
  );
}

/**
 * An action of a step, a box in its card (P11 C), in the order of its code: a click opens the
 * step's drawer on it. A block of code shows its lines in colour under the pointer.
 */
function ActionBox({
  step,
  row,
  index,
  selection,
}: {
  step: OutlineNode;
  row: ActionRow;
  index: number;
  selection: Selection;
}) {
  const chosen = selection.selected === nodeId(step) && selection.action === index;
  const Icon = row.icon;
  return (
    <li>
      <ActionButton
        code={row.kind === "code" ? actionCode(selection.text, row.at) : undefined}
        chosen={chosen}
        onSelect={() => selection.onSelect(step, index)}
        className={cn(
          "flex h-[26px] w-full min-w-0 items-center gap-1.5 rounded-md border border-node-border bg-canvas px-2 text-left text-xs whitespace-nowrap outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
          chosen && "border-primary bg-selected ring-1 ring-primary hover:bg-selected",
        )}
      >
        <Icon
          aria-hidden
          className={cn(
            "size-3.5 flex-none",
            row.kind === "no-row"
              ? "text-destructive"
              : chosen
                ? "text-primary"
                : "text-muted-foreground",
          )}
        />
        <span className="flex-none">{row.label}</span>
        {row.detail && (
          <span
            className={cn("min-w-0 truncate text-muted-foreground", row.mono && "font-mono")}
            title={row.detail}
          >
            {row.detail}
          </span>
        )}
        {row.kind === "code" && (
          <span className="ml-auto flex-none pl-2 text-muted-foreground">{lines(row.at)}</span>
        )}
      </ActionButton>
    </li>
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
  const { t } = useTranslation("parts");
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
          {node.status === undefined ? (
            t("kinds.fail")
          ) : (
            <Trans
              t={t}
              i18nKey="failStatus"
              values={{ status: node.status }}
              components={{ status: <span className="font-mono" /> }}
            />
          )}{" "}
          {node.message && <span>{t("quoted", { text: node.message })}</span>}
        </span>
      </button>
      {insideTry && (
        <span className="mt-1 text-[11px] whitespace-nowrap text-muted-foreground">
          {t("toCatch")}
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
  const { t } = useTranslation("parts");
  const chosen = selection.selected === nodeId(node);
  const verb = node.leaves === undefined ? t("kinds.return") : t("kinds.leave");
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
          <Trans
            t={t}
            i18nKey="returnValue"
            components={{
              value: node.value ? (
                <CodeChip code={node.value} />
              ) : (
                <span className="text-muted-foreground">{t("nothing")}</span>
              ),
            }}
          />
        </span>
      ) : (
        <span className="truncate">
          {node.value ? (
            <Trans
              t={t}
              i18nKey="leaveWith"
              components={{ value: <CodeChip code={node.value} /> }}
            />
          ) : (
            t("kinds.leave")
          )}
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
  into,
}: {
  side: "left" | "right";
  label: string;
  nodes: OutlineNode[];
  selection: Selection;
  insideTry: boolean;
  /** Something follows the Si: the branches that go on join it. */
  merges: boolean;
  into: Into;
}) {
  const { t } = useTranslation("parts");
  // Where parts are added, a branch with none says where its first goes, and its wire leaves room
  // for the « + » above its first part.
  const adding = selection.adds !== undefined;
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
      {nodes.length === 0 && !adding ? (
        <span className={cn(LABEL, "border-dashed text-muted-foreground")}>
          {t("branch.empty", { branch: label })}
        </span>
      ) : (
        <>
          <span className={cn(LABEL, "bg-card")}>{label}</span>
          <Wire height={adding ? 10 : 8} />
          {/* A Si at the end of a branch that joins: it joins first, then the branch does. */}
          <Flow
            nodes={nodes}
            selection={selection}
            insideTry={insideTry}
            continues={merges}
            into={into}
          />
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
  const { t } = useTranslation("parts");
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
      const left = (Math.min(...points) / width) * 100;
      const right = 100 - (Math.max(...points) / width) * 100;
      // Measured again each time the steps are shown: an equal bar keeps the state, or the Si and
      // all it holds would render again for nothing.
      setJoin((was) => (was?.left === left && was.right === right ? was : { left, right }));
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
      aria-label={t("branches", { name: describe(node).title })}
      className="relative grid w-max grid-cols-[max-content_max-content]"
    >
      <Branch
        side="left"
        label={t("branch.then")}
        nodes={node.whenTrue}
        selection={selection}
        insideTry={insideTry}
        merges={followed}
        into={{ block: node, branch: "then", label: t("in.then") }}
      />
      <Branch
        side="right"
        label={t("branch.else")}
        nodes={node.whenFalse}
        selection={selection}
        insideTry={insideTry}
        merges={followed}
        into={{ block: node, branch: "else", label: t("in.else") }}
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

/**
 * A list of nodes, one under the other, joined by wires. Where parts can be added (`into`), a « + »
 * lies above the first, on each wire, and under the last, but after a return or a failure; in
 * `run`, the last before what ends it adds at the end. A list with no part shows its « + » in its
 * place.
 */
function Flow({
  nodes,
  selection,
  insideTry = false,
  continues = false,
  into,
}: {
  nodes: OutlineNode[];
  selection: Selection;
  insideTry?: boolean;
  /** Something follows the whole list: the end of the workflow, after its own flow. */
  continues?: boolean;
  /** None in what undoes a step: it goes only in the code. */
  into?: Into;
}) {
  const { adds, locked = false } = selection;
  const first = firstIn(into, adds);
  if (nodes.length === 0) {
    if (!first || !into) return null;
    const { text, label } = emptyIn(into, first);
    return <EmptyAdd text={text} label={label} open={first.open} locked={locked} />;
  }
  const chosen = nodes.findIndex((node) => nodeId(node) === selection.selected);
  return (
    <div className="flex flex-col items-center">
      {nodes.map((node, index) => {
        const before = index > 0 ? afterIn(nodes, index - 1, into, adds) : undefined;
        const after = index === nodes.length - 1 ? afterIn(nodes, index, into, adds) : undefined;
        return (
          <div key={nodeId(node)} className="flex flex-col items-center">
            {index > 0 &&
              (before ? (
                <span className="relative flex flex-col items-center">
                  <Wire />
                  <AddGap
                    place={before}
                    edge="middle"
                    shown={chosen === index - 1 || chosen === index}
                    locked={locked}
                  />
                </span>
              ) : (
                <Wire />
              ))}
            <div className={cn("flex flex-col items-center", (index === 0 || after) && "relative")}>
              {index === 0 && first && (
                <AddGap place={first} edge="top" shown={chosen === 0} locked={locked} />
              )}
              <Piece
                node={node}
                selection={selection}
                insideTry={insideTry}
                followed={index < nodes.length - 1 || continues}
              />
              {after && (
                <AddGap place={after} edge="bottom" shown={chosen === index} locked={locked} />
              )}
            </div>
          </div>
        );
      })}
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
  const { t } = useTranslation("parts");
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
                {node.while === undefined ? (
                  <>
                    <Trans
                      t={t}
                      i18nKey="forEachOf"
                      components={{ items: <CodeChip code={node.over} /> }}
                    />
                  </>
                ) : (
                  <>
                    <Trans
                      t={t}
                      i18nKey="repeatWhile"
                      components={{ condition: <Sentence words={conditionSaid(node.while)} /> }}
                    />
                  </>
                )}
              </span>
            </>
          }
        >
          <div className="flex flex-col items-center px-3 py-4">
            <Flow
              nodes={node.body}
              selection={selection}
              insideTry={insideTry}
              into={{ block: node, label: t("in.loop") }}
            />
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
              <span className="text-[11.5px] text-muted-foreground">{t("kinds.group")}</span>
              <span className="ml-auto flex-none text-[11.5px] text-muted-foreground">
                {t("stepCount", { count })}
              </span>
            </button>
          }
        >
          <div className="flex flex-col items-center px-3 py-4">
            <Flow
              nodes={node.body}
              selection={selection}
              insideTry={insideTry}
              into={{ block: node, label: t("in.group") }}
            />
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
              <span className="text-[11.5px] text-muted-foreground">{t("kinds.try")}</span>
              <span className="ml-auto text-[11.5px] text-muted-foreground">
                {t("stepCount", { count })}
              </span>
            </button>
          }
        >
          <div className="flex flex-col items-center px-3 py-4">
            <Flow
              nodes={node.try}
              selection={selection}
              insideTry={node.catch.length > 0}
              into={{ block: node, branch: "try", label: t("in.try") }}
            />
          </div>
          {(node.catch.length > 0 || node.finally.length > 0) && (
            <div className="flex flex-col gap-3 border-t px-3 py-3.5">
              {node.catch.length > 0 && (
                <Part label={t("branch.catch")} tone="danger">
                  <Flow
                    nodes={node.catch}
                    selection={selection}
                    into={{ block: node, branch: "catch", label: t("in.catch") }}
                  />
                </Part>
              )}
              {node.finally.length > 0 && (
                <Part label={t("branch.finally")} tone="muted">
                  <Flow
                    nodes={node.finally}
                    selection={selection}
                    into={{ block: node, branch: "finally", label: t("in.finally") }}
                  />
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
  const { t } = useTranslation("parts");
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
              <Trans
                t={t}
                i18nKey="trigger.event"
                values={{ event }}
                components={{ event: <span className="font-mono font-medium" /> }}
              />
            </>
          ) : route !== undefined ? (
            t("trigger.route")
          ) : trigger.type === "manual" ? (
            t("trigger.manual")
          ) : (
            t("trigger.unknown")
          )}
        </span>
        <span className="ml-auto flex-none text-[11.5px] text-muted-foreground">
          {t("trigger.label")}
        </span>
      </span>
      {route && <HttpLine detail={route} />}
      {inputFields && inputFields.length > 0 && (
        <Line>
          <Trans
            t={t}
            i18nKey="trigger.input"
            values={{ fields: inputFields.join(", ") }}
            components={{ fields: <span className="font-mono" /> }}
          />
        </Line>
      )}
    </div>
  );
}

/**
 * The organigramme of a workflow, read from its code (ADR 0019): its trigger at the top, then each
 * part in the order of the code, down to its end. A click opens the drawer; where parts are added,
 * a « + » on a wire adds one there.
 */
export function Organigram({
  workflow,
  text,
  inputFields,
  drawerOpen = false,
  selected,
  selectedAction,
  onSelect,
  adds,
  locked = false,
}: {
  workflow: IndexedWorkflow;
  /** The text of the file, for the first line of each block of code. */
  text: string | undefined;
  /** The fields of the event that starts it, as the index of the branch knows them. */
  inputFields?: string[] | undefined;
  /** The room the drawer takes at the right: the chart centres in what it leaves. */
  drawerOpen?: boolean;
  selected: string | undefined;
  /** The action of the chosen step chosen from its box, by its place among them. */
  selectedAction?: number | undefined;
  onSelect: (node: OutlineNode, action?: number) => void;
  /** None where nothing is written: no « + ». */
  adds?: Adds | undefined;
  /** A merge on its way: the « + » stay where they are, disabled. */
  locked?: boolean;
}) {
  const { t } = useTranslation("parts");
  const [zoom, setZoom] = useState(1);
  const scroller = useRef<HTMLDivElement>(null);
  // A chart wider than the pane opens on its middle, where its trigger is, not on its left side:
  // once for each workflow shown, not each time its tab shows it again (the Activity around it
  // runs its effects again then, and the place it was scrolled to stays). First drawn behind
  // another tab, it waits to be shown: its sizes are known then.
  const shown = `${workflow.path}#${workflow.declaredAs ?? ""}`;
  const centered = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || centered.current === shown) return;
    centered.current = shown;
    element.scrollLeft = (element.scrollWidth - element.clientWidth) / 2;
  }, [shown]);
  const selection = { selected, action: selectedAction, onSelect, text, adds, locked };
  const end = endOf(workflow.trigger);
  const named = workflow.slug ?? workflow.declaredAs;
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
          aria-label={
            named === undefined ? t("flowchartOfThis") : t("flowchartOf", { name: named })
          }
          className="flex min-w-max flex-col items-center px-3 pt-5 pb-16"
          style={{ zoom }}
        >
          <TriggerNode workflow={workflow} inputFields={inputFields} />
          <Wire />
          {/* With no part, where parts are added: the « + » in the place of the first. */}
          {workflow.outline.length > 0 || adds ? (
            <>
              <Flow nodes={workflow.outline} selection={selection} continues into={{ run: true }} />
              <Wire />
            </>
          ) : null}
          <span
            title={end.title}
            className={cn(PILL, "border-node-border bg-card text-muted-foreground")}
          >
            <Flag aria-hidden className="size-3.5" />
            {end.text}
          </span>
        </div>
      </div>
      <div
        role="group"
        aria-label={t("zoom.label")}
        className="absolute bottom-4 left-4 inline-flex items-center gap-0.5 rounded-[9px] border bg-popover p-0.5"
      >
        <button
          type="button"
          aria-label={t("zoom.out")}
          title={t("zoom.out")}
          onClick={() => zoomTo(zoom - 0.1)}
          className="flex size-7 items-center justify-center rounded-[7px] text-muted-foreground hover:bg-accent"
        >
          <Minus aria-hidden className="size-4" />
        </button>
        <button
          type="button"
          title={t("zoom.reset")}
          onClick={() => setZoom(1)}
          className="h-7 rounded-[7px] px-1.5 font-mono text-xs tabular-nums hover:bg-accent"
        >
          {t("zoom.level", { percent: Math.round(zoom * 100) })}
        </button>
        <button
          type="button"
          aria-label={t("zoom.in")}
          title={t("zoom.in")}
          onClick={() => zoomTo(zoom + 0.1)}
          className="flex size-7 items-center justify-center rounded-[7px] text-muted-foreground hover:bg-accent"
        >
          <Plus aria-hidden className="size-4" />
        </button>
      </div>
    </div>
  );
}
