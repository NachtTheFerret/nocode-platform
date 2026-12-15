import { type IndexedWorkflow, type OutlineNode } from "@repo/element-index";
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
import { Fragment, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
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
  renamable,
  Sentence,
  stepsIn,
} from "#src/components/organigram/outline-words";
import {
  type ActedStep,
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

// The pile of the final mockup (F-pile): the workflow one part under the other, as its code reads,
// its blocks indented under their header and folded with a chevron; the trigger at the top and the
// end at the bottom (ADR 0019). A click opens the drawer, which writes the part's settings; a « + »
// between two rows adds a part there (P8 of the big test).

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
  /** The action of the chosen step chosen from its row, by its place among them. */
  action: number | undefined;
  /** Chooses a part, or an action of a step: its drawer opens on it. */
  onSelect: (node: OutlineNode, action?: number) => void;
  text: string | undefined;
  /** Whether each foldable row is open, by its id; a row not in it is as it opens. */
  open: ReadonlyMap<string, boolean>;
  toggle: (id: string, opensAs: boolean) => void;
  /** None where nothing is written. */
  adds: Adds | undefined;
  /** Renames a part from its row; why it was refused. None where nothing is written. */
  rename: ((node: OutlineNode, name: string) => Promise<string | undefined>) | undefined;
  /**
   * The part just renamed, by where it starts: its row, drawn afresh under its new name, takes the
   * focus back once (`take`).
   */
  renamed: { mark: (at: number) => void; take: (at: number) => boolean };
  /** A merge on its way: the « + » stay where they are, disabled, and no row is renamed. */
  locked: boolean;
}

/** Where a part is: its depth, the group whose steps `rollback()` undoes, a try that catches. */
interface Place {
  depth: number;
  group: string | undefined;
  /** A failure here goes to the « En cas d'échec » of a try. */
  caught: boolean;
  /** In what undoes a step: it goes only in the code, and is renamed in its drawer. */
  undo?: boolean;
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
  const { t } = useTranslation("parts");
  if (open === undefined) return <span aria-hidden className="w-4 flex-none" />;
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={t(open ? "fold" : "unfold", { part: label })}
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

/** What a row says, a point between each. */
function Dotted({ items }: { items: ReactNode[] }) {
  return items.map((item, index) => (
    // oxlint-disable-next-line react/no-array-index-key -- the items never move
    <Fragment key={index}>
      {index > 0 && " · "}
      {item}
    </Fragment>
  ));
}

/** `POST` as a chip, then the address. */
function HttpDetail({ detail, more }: { detail: string; more: ReactNode[] }) {
  const [method, ...rest] = detail.split(" ");
  const url = rest.join(" ");
  if (!url) return <Detail mono>{detail}</Detail>;
  return (
    <>
      <span className="h-[18px] flex-none rounded bg-secondary px-[5px] font-mono text-[10.5px] leading-[18px] font-semibold text-foreground">
        {method}
      </span>
      <Detail>
        <Dotted items={[url, ...more]} />
      </Detail>
    </>
  );
}

/** What a part says after its type, on its row. */
function NodeDetail({ node, place }: { node: OutlineNode; place: Place }) {
  const { t } = useTranslation("parts");
  const { detail } = describe(node);
  switch (node.kind) {
    case "step": {
      const more: ReactNode[] = [
        attemptsOf(node),
        node.skipWith !== undefined && (
          <>
            <Trans
              t={t}
              i18nKey="ifStepFails"
              components={{ value: <CodeChip code={node.skipWith} /> }}
            />
          </>
        ),
        node.does === "transaction" && node.emits?.length
          ? t("emitsNamed", { events: node.emits.join(", ") })
          : "",
      ].filter(Boolean);
      if (node.does === "http" && !node.actions && detail) {
        return <HttpDetail detail={detail} more={more} />;
      }
      if (!detail && more.length === 0) return null;
      return more.length === 0 ? (
        // « 3 actions » is words, not code.
        <Detail mono={!node.actions || node.database !== undefined}>{detail}</Detail>
      ) : (
        <Detail>
          <Dotted items={detail ? [detail, ...more] : more} />
        </Detail>
      );
    }
    case "group":
    case "try": {
      const count = stepsIn(node.kind === "group" ? node.body : node.try);
      return <Detail>{t("stepCount", { count })}</Detail>;
    }
    case "if": {
      const key = keyOfCondition(node);
      const empty =
        node.whenFalse.length === 0
          ? t("branch.empty", { branch: t("branch.else") })
          : node.whenTrue.length === 0
            ? t("branch.empty", { branch: t("branch.then") })
            : undefined;
      return (
        <Detail>
          {key !== undefined && (
            <>
              <Trans
                t={t}
                i18nKey="ifCondition"
                components={{ condition: <Sentence words={conditionSaid(node.condition)} /> }}
              />
            </>
          )}
          {key !== undefined && empty && " · "}
          {empty}
        </Detail>
      );
    }
    case "for":
      // A loop over a list says what it goes over; one that repeats, its condition (J36).
      return node.while === undefined ? (
        <Detail>
          <Trans t={t} i18nKey="itemOf" components={{ items: <CodeChip code={node.over} /> }} />
        </Detail>
      ) : (
        <Detail>
          <Trans
            t={t}
            i18nKey="whileCondition"
            components={{ condition: <Sentence words={conditionSaid(node.while)} /> }}
          />
        </Detail>
      );
    case "rollback":
      // `rollback()` undoes the steps of the nearest group, or of the run (ADR 0023).
      return node.scope === "run" || place.group === undefined ? (
        <Detail>{t("undoes.run")}</Detail>
      ) : (
        <Detail>
          <Trans
            t={t}
            i18nKey="undoes.group"
            values={{ name: place.group }}
            components={{ group: <span className="font-mono text-foreground/85" /> }}
          />
        </Detail>
      );
    case "return":
      return <Detail>{node.value ? <CodeChip code={node.value} /> : t("nothing")}</Detail>;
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
  const { t } = useTranslation("parts");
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
              <Sentence words={conditionSaid(node.condition)} strong />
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
          {node.status === undefined ? (
            t("kinds.fail")
          ) : (
            <Trans
              t={t}
              i18nKey="failStatus"
              values={{ status: node.status }}
              components={{ status: <span className="font-mono" /> }}
            />
          )}
        </span>
      );
    case "rollback":
      return <span className="flex-none">{title}</span>;
    default:
      return <span className="flex-none">{type}</span>;
  }
}

/**
 * Where a part can be added, on the edge between two rows: a line and a round « + » at the indent
 * of its list, under the pointer, or by the chosen row, which Tab then reaches. Laid over the edge,
 * it moves no row; a deeper list's lies over its block's, which keeps the room left of its indent.
 */
function Gap({
  edge,
  depth,
  place,
  shown,
  locked,
}: {
  edge: "top" | "bottom";
  depth: number;
  place: AddPlace;
  /** Beside the chosen row: in sight, and in the order of the keyboard. */
  shown: boolean;
  locked: boolean;
}) {
  const { label } = place;
  const live = !locked && "group-hover/gap:opacity-100 group-focus-visible/gap:opacity-100";
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      // Elsewhere it is for the pointer only: the keyboard and a screen reader have those of the
      // chosen row, not one between every two rows.
      aria-hidden={shown ? undefined : true}
      tabIndex={shown ? 0 : -1}
      disabled={locked}
      onClick={(click) => place.open(click.currentTarget)}
      className={cn(
        "group/gap absolute right-0 outline-none",
        shown ? "h-[18px]" : "h-2.5 pointer-coarse:h-4",
        edge === "top" ? "top-0 -translate-y-1/2" : "bottom-0 translate-y-1/2",
      )}
      style={{ left: 8 + depth * INDENT - 2, zIndex: depth + 1 }}
    >
      <span
        aria-hidden
        className={cn(
          "absolute top-1/2 right-2 left-5 h-0.5 -translate-y-1/2 rounded-full bg-primary opacity-0",
          live,
        )}
      />
      <span
        aria-hidden
        className={cn(
          "absolute top-1/2 left-0 flex size-[18px] -translate-y-1/2 items-center justify-center rounded-full border border-primary bg-background text-primary opacity-0 group-focus-visible/gap:ring-2 group-focus-visible/gap:ring-ring",
          live,
          shown && (locked ? "opacity-50" : "opacity-100"),
        )}
      >
        <Plus className="size-3" />
      </span>
    </button>
  );
}

/** A part of a block that holds nothing: the « + » takes its place, « Sinon » before it. */
function EmptyBranch({
  depth,
  lead,
  text,
  label,
  locked,
  onOpen,
}: {
  depth: number;
  lead: ReactNode;
  text: string;
  /** Its name, which holds its words: what a screen reader says holds what is shown. */
  label: string;
  locked: boolean;
  onOpen: (opener: HTMLElement) => void;
}) {
  return (
    <li
      className="flex min-h-9 items-center gap-2 pr-2"
      style={{ paddingLeft: 8 + depth * INDENT + 22 }}
    >
      {lead && <Lead>{lead}</Lead>}
      <button
        type="button"
        aria-label={label}
        disabled={locked}
        onClick={(click) => onOpen(click.currentTarget)}
        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-dashed border-primary/60 px-2.5 text-xs text-primary outline-none hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 pointer-coarse:h-10"
      >
        <Plus aria-hidden className="size-3.5" /> {text}
      </button>
    </li>
  );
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
  const { t } = useTranslation("parts");
  const { icon: Icon, title, type } = describe(node);
  const id = nodeId(node);
  const chosen = context.selected === id;
  const failing = node.kind === "fail";
  const code = node.kind === "code" ? firstLine(context.text, node.at) : undefined;
  const button = useRef<HTMLButtonElement>(null);
  // A row renamed is drawn afresh under its new name: the focus comes back to it.
  const { take } = context.renamed;
  useEffect(() => {
    if (take(node.at.from)) button.current?.focus();
  }, [take, node.at.from]);
  const [naming, setNaming] = useState(false);
  const { rename } = context;
  const renames = rename && !context.locked && !place.undo && renamable(node) ? rename : undefined;
  const icon = (
    <Icon
      aria-hidden
      className={cn(
        "size-4 flex-none",
        failing ? "text-destructive" : chosen ? "text-primary" : "text-muted-foreground",
      )}
    />
  );
  return (
    <div
      className={cn(
        "flex min-h-10 items-center gap-1.5 rounded-lg pr-2 hover:bg-accent/60",
        chosen && "bg-selected ring-1 ring-primary hover:bg-selected",
      )}
      style={{ paddingLeft: 8 + place.depth * INDENT }}
    >
      <Chevron open={open} label={title} onToggle={() => context.toggle(id, open === false)} />
      {naming && renames ? (
        <div className="flex min-h-10 min-w-0 flex-1 items-center gap-2 text-[13px]">
          {icon}
          {lead && <Lead>{lead}</Lead>}
          <NameField
            name={title}
            onRename={async (name) => {
              const refused = await renames(node, name);
              if (refused === undefined) context.renamed.mark(node.at.from);
              return refused;
            }}
            onDone={(renamed) => {
              setNaming(false);
              if (!renamed) requestAnimationFrame(() => button.current?.focus());
            }}
          />
          <span className="flex-none">{type}</span>
        </div>
      ) : (
        <button
          ref={button}
          type="button"
          aria-pressed={chosen}
          // The second click of a double-click is the double-click's: it leaves the drawer open.
          onClick={(click) => {
            if (click.detail < 2) context.onSelect(node);
          }}
          onDoubleClick={() => {
            if (!renames) return;
            // A double-click on the chosen row took it off at its first click: it is chosen again.
            if (context.selected !== id) context.onSelect(node);
            setNaming(true);
          }}
          onKeyDown={(key) => {
            if (key.key === "F2" && renames) {
              key.preventDefault();
              setNaming(true);
            }
          }}
          className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-md text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {icon}
          {lead && <Lead>{lead}</Lead>}
          <Name node={node} />
          {node.kind === "code" && code ? (
            <Detail mono>{code}</Detail>
          ) : (
            <NodeDetail node={node} place={place} />
          )}
          {failing && place.caught && <After>{t("toCatch")}</After>}
          {node.kind === "code" && <After>{lines(node.at)}</After>}
        </button>
      )}
    </div>
  );
}

/**
 * The name of a row, being renamed: Entrée keeps it, Échap gives it up, leaving it keeps it too; a
 * name refused is said under it, the field kept.
 */
function NameField({
  name,
  onRename,
  onDone,
}: {
  name: string;
  /** Writes the name; why it was refused. */
  onRename: (name: string) => Promise<string | undefined>;
  /** The field goes: renamed, or given up. */
  onDone: (renamed: boolean) => void;
}) {
  const { t } = useTranslation("parts");
  const id = useId();
  const [refusal, setRefusal] = useState<string>();
  const [busy, setBusy] = useState(false);
  // What was last sent: leaving the field after a refusal sends it no second time.
  const sent = useRef<string | undefined>(undefined);
  const gone = useRef(false);
  // Opened by a double-click or F2 to type in: the focus in it, its text chosen to be typed over.
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const keep = async (typed: string) => {
    const value = typed.trim();
    if (gone.current || busy || value === sent.current) return;
    if (value === "" || value === name) {
      gone.current = true;
      onDone(false);
      return;
    }
    sent.current = value;
    setBusy(true);
    const refused = await onRename(value);
    setBusy(false);
    if (refused === undefined) {
      gone.current = true;
      onDone(true);
    } else setRefusal(refused);
  };
  return (
    <span className="flex min-w-0 flex-col gap-0.5 py-1">
      <input
        ref={field}
        aria-label={t("newNameOf", { name })}
        defaultValue={name}
        spellCheck={false}
        readOnly={busy}
        aria-invalid={refusal !== undefined || undefined}
        aria-describedby={refusal === undefined ? undefined : `${id}-refusal`}
        onChange={() => {
          sent.current = undefined;
        }}
        onKeyDown={(key) => {
          if (key.key === "Enter") {
            key.preventDefault();
            void keep(key.currentTarget.value);
          } else if (key.key === "Escape") {
            // Its own: the drawer stays open.
            key.preventDefault();
            gone.current = true;
            onDone(false);
          }
        }}
        onBlur={(blur) => void keep(blur.currentTarget.value)}
        className="h-7 w-52 max-w-full rounded-md border border-input bg-background px-2 font-mono text-[13px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-destructive"
      />
      {refusal !== undefined && (
        <span id={`${id}-refusal`} className="text-xs whitespace-normal text-destructive">
          {refusal}
        </span>
      )}
    </span>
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
  into,
}: {
  id: string;
  label: string;
  tone: "danger" | "muted";
  nodes: OutlineNode[];
  place: Place;
  context: Context;
  into: Into;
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
        <Rows
          nodes={nodes}
          place={{ ...place, depth: place.depth + 1 }}
          context={context}
          into={into}
        />
      )}
    </li>
  );
}

/** What a sub-row of a step is: a button the width of the row. */
const ACTION_BUTTON =
  "flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * An action of a step, under its row (P11 C): a click opens the step's drawer on it. A block of code
 * shows its lines in colour under the pointer; its status in a run is the step's, which the engine
 * replays whole.
 */
function ActionLine({
  step,
  row,
  index,
  depth,
  context,
}: {
  step: ActedStep;
  row: ActionRow;
  index: number;
  depth: number;
  context: Context;
}) {
  const chosen = context.selected === nodeId(step) && context.action === index;
  const Icon = row.icon;
  return (
    <li>
      <div
        className={cn(
          "flex min-h-8 items-center gap-1.5 rounded-lg pr-2 hover:bg-accent/60",
          chosen && "bg-selected ring-1 ring-primary hover:bg-selected",
        )}
        style={{ paddingLeft: 8 + depth * INDENT }}
      >
        <span aria-hidden className="w-4 flex-none" />
        <ActionButton
          code={row.kind === "code" ? actionCode(context.text, row.at) : undefined}
          chosen={chosen}
          onSelect={() => context.onSelect(step, index)}
          className={ACTION_BUTTON}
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
          {row.detail && <Detail mono={row.mono}>{row.detail}</Detail>}
          {row.kind === "code" && <After>{lines(row.at)}</After>}
        </ActionButton>
      </div>
    </li>
  );
}

/** A step folded with more than three actions: a line that sums them up, and unfolds it. */
function ActionSummary({
  rows,
  depth,
  onOpen,
}: {
  rows: readonly ActionRow[];
  depth: number;
  onOpen: () => void;
}) {
  const summary = actionSummary(rows);
  return (
    <div
      className="flex min-h-7 items-center pr-2"
      style={{ paddingLeft: 8 + depth * INDENT + 22 }}
    >
      <button
        type="button"
        aria-expanded={false}
        onClick={onOpen}
        className="min-w-0 truncate rounded-md text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        {summary.more > 0 ? `${summary.shown} · +${summary.more}` : summary.shown}
      </button>
    </div>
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
  const { t } = useTranslation("parts");
  const id = `undo:${nodeId(node)}`;
  const open = isOpen(context, id, false);
  const [undo] = node.undo;
  const undoKey = undo && "key" in undo ? undo.key : t("undo.key");
  const undoAttempts =
    undo?.kind === "step" && undo.attempts ? ` · ${t("attempts", { count: undo.attempts })}` : "";
  return (
    <li>
      <div
        className="flex h-8 items-center gap-1.5 pr-2 text-xs text-muted-foreground"
        style={{ paddingLeft: 8 + place.depth * INDENT }}
      >
        <Chevron
          open={open}
          label={t("undo.named", { name: undoKey })}
          onToggle={() => context.toggle(id, !open)}
        />
        <Undo2 aria-hidden className="size-3.5 flex-none" />
        <span className="truncate whitespace-nowrap">
          <Trans
            t={t}
            i18nKey="undo.of"
            values={{ name: undoKey }}
            components={{ step: <span className="font-mono text-foreground/85" /> }}
          />
          {undoAttempts}
        </span>
      </div>
      {open && (
        <Rows
          nodes={node.undo}
          place={{ ...place, depth: place.depth + 1, undo: true }}
          context={context}
        />
      )}
    </li>
  );
}

/**
 * A part and what it holds: the parts of a block under its header, a step's Pour défaire; the « + »
 * on its edges lie over it.
 */
function Item({
  node,
  place,
  context,
  lead,
  before,
  after,
}: {
  node: OutlineNode;
  place: Place;
  context: Context;
  lead?: ReactNode;
  /** The « + » on its top edge, first of its list; on its bottom edge, after it and what it holds. */
  before?: ReactNode;
  after?: ReactNode;
}) {
  const { t } = useTranslation("parts");
  const id = nodeId(node);
  const inner = { ...place, depth: place.depth + 1 };
  // What a step does, a row each: folded at once beyond three (P11 C).
  const acting = hasActions(node) ? node : undefined;
  const acted = acting && actionRows(acting.actions);
  const holds =
    node.kind === "group" ||
    node.kind === "try" ||
    node.kind === "for" ||
    node.kind === "if" ||
    (node.kind === "step" && (node.undo.length > 0 || acted !== undefined));
  const open = holds
    ? isOpen(context, id, acted === undefined || acted.length <= FOLDED_BEYOND)
    : undefined;
  const row = <Row node={node} place={place} context={context} open={open} lead={lead} />;
  const content = (() => {
    if (open === false && acted) {
      return (
        <>
          {row}
          <ActionSummary rows={acted} depth={place.depth} onOpen={() => context.toggle(id, true)} />
        </>
      );
    }
    if (!open) return row;
    switch (node.kind) {
      case "group":
        return (
          <>
            {row}
            <Rows
              nodes={node.body}
              place={{ ...inner, group: node.key }}
              context={context}
              into={{ block: node, label: t("in.group") }}
            />
          </>
        );
      case "for":
        return (
          <>
            {row}
            <Rows
              nodes={node.body}
              place={inner}
              context={context}
              into={{ block: node, label: t("in.loop") }}
            />
          </>
        );
      case "try":
        return (
          <>
            {row}
            <Rows
              nodes={node.try}
              place={{ ...inner, caught: node.catch.length > 0 }}
              context={context}
              into={{ block: node, branch: "try", label: t("in.try") }}
            />
            {(node.catch.length > 0 || node.finally.length > 0) && (
              <ol className="flex flex-col" style={guide(inner.depth)}>
                {node.catch.length > 0 && (
                  <Section
                    id={`catch:${id}`}
                    label={t("branch.catch")}
                    tone="danger"
                    nodes={node.catch}
                    place={inner}
                    context={context}
                    into={{ block: node, branch: "catch", label: t("in.catch") }}
                  />
                )}
                {node.finally.length > 0 && (
                  <Section
                    id={`finally:${id}`}
                    label={t("branch.finally")}
                    tone="muted"
                    nodes={node.finally}
                    place={inner}
                    context={context}
                    into={{ block: node, branch: "finally", label: t("in.finally") }}
                  />
                )}
              </ol>
            )}
          </>
        );
      case "if":
        return (
          <>
            {row}
            <Rows
              nodes={node.whenTrue}
              place={inner}
              context={context}
              lead={t("branch.then")}
              into={{ block: node, branch: "then", label: t("in.then") }}
            />
            <Rows
              nodes={node.whenFalse}
              place={inner}
              context={context}
              lead={t("branch.else")}
              into={{ block: node, branch: "else", label: t("in.else") }}
            />
          </>
        );
      case "step":
        return (
          <>
            {row}
            <ol className="flex flex-col" style={guide(inner.depth)}>
              {acting &&
                acted?.map((action, index) => (
                  <ActionLine
                    key={actionKey(action)}
                    step={acting}
                    row={action}
                    index={index}
                    depth={inner.depth}
                    context={context}
                  />
                ))}
              {node.undo.length > 0 && <UndoRow node={node} place={inner} context={context} />}
            </ol>
          </>
        );
      default:
        return row;
    }
  })();
  return (
    <li className={before || after ? "relative" : undefined}>
      {before}
      {content}
      {after}
    </li>
  );
}

/**
 * Parts one under the other; the first of a branch says which one it starts. Where parts can be
 * added (`into`), a « + » lies on the top edge of the first and on the bottom edge of each, but
 * after a return or a failure; in `run`, the last before what ends it adds at the end. A list with
 * no part shows its « + » in its place.
 */
function Rows({
  nodes,
  place,
  context,
  lead,
  into,
  bare = false,
}: {
  nodes: OutlineNode[];
  place: Place;
  context: Context;
  lead?: ReactNode;
  into?: Into;
  /** Its rows alone, in a list drawn around them. */
  bare?: boolean;
}) {
  const { adds, locked, selected } = context;
  const list = (children: ReactNode) =>
    bare ? (
      children
    ) : (
      <ol className="flex flex-col" style={guide(place.depth)}>
        {children}
      </ol>
    );
  // First in the list: in `run`, or in a part of a block, said as the drawer says it.
  const first = firstIn(into, adds);
  if (nodes.length === 0) {
    if (!first || !into) return null;
    const { text, label } = emptyIn(into, first);
    return list(
      <EmptyBranch
        depth={place.depth}
        lead={lead}
        text={text}
        label={label}
        locked={locked}
        onOpen={first.open}
      />,
    );
  }
  const chosen = nodes.findIndex((node) => nodeId(node) === selected);
  const after = (index: number) => {
    const at = afterIn(nodes, index, into, adds);
    return (
      at && (
        <Gap
          edge="bottom"
          depth={place.depth}
          place={at}
          shown={chosen === index || chosen === index + 1}
          locked={locked}
        />
      )
    );
  };
  return list(
    nodes.map((node, index) => (
      <Item
        key={nodeId(node)}
        node={node}
        place={place}
        context={context}
        lead={index === 0 ? lead : undefined}
        before={
          index === 0 &&
          first && (
            <Gap
              edge="top"
              depth={place.depth}
              place={first}
              shown={chosen === 0}
              locked={locked}
            />
          )
        }
        after={after(index)}
      />
    )),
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
  const { t } = useTranslation("parts");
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
            <Trans
              t={t}
              i18nKey="trigger.event"
              values={{ event }}
              components={{ event: <span className="font-mono font-semibold" /> }}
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
      {route && <HttpDetail detail={route} more={[]} />}
      {inputFields && inputFields.length > 0 && (
        <Detail>
          <Trans
            t={t}
            i18nKey="trigger.input"
            values={{ fields: inputFields.join(", ") }}
            components={{ fields: <span className="font-mono" /> }}
          />
        </Detail>
      )}
      <After>{t("trigger.label")}</After>
    </li>
  );
}

/**
 * The pile of a workflow, read from its code (ADR 0019): its trigger, then each part in the order
 * of the code, its blocks indented and folded on demand, down to its end. A click opens the drawer;
 * a « + » between two rows adds a part there.
 */
export function Pile({
  workflow,
  text,
  inputFields,
  drawerOpen = false,
  selected,
  selectedAction,
  onSelect,
  adds,
  onRename,
  locked = false,
  label,
  inPage = false,
}: {
  workflow: IndexedWorkflow;
  /** The text of the file, for the first line of each block of code. */
  text: string | undefined;
  /** The fields of the event that starts it, as the index of the branch knows them. */
  inputFields?: string[] | undefined;
  /** The room the drawer takes at the right. */
  drawerOpen?: boolean;
  selected: string | undefined;
  /** The action of the chosen step chosen from its row, by its place among them. */
  selectedAction?: number | undefined;
  onSelect: (node: OutlineNode, action?: number) => void;
  /** Opens the menu that adds a part, at its « + »; none where it is read only. */
  adds?: Adds | undefined;
  /** Renames a part from its row, on a double-click or F2; none where it is read only. */
  onRename?: ((node: OutlineNode, name: string) => Promise<string | undefined>) | undefined;
  /** A merge on its way: the « + » stay in their place, disabled, as the drawer's buttons. */
  locked?: boolean;
  /** What a reader of the screen hears it named: « Pile de … » in the editor. */
  label?: string;
  /** In a page, left where its section is, rather than a pane of its own that scrolls. */
  inPage?: boolean;
}) {
  const { t } = useTranslation("parts");
  const [open, setOpen] = useState<ReadonlyMap<string, boolean>>(new Map());
  const renamedAt = useRef<number | undefined>(undefined);
  const renamed = useMemo(
    () => ({
      mark: (at: number) => {
        renamedAt.current = at;
      },
      take: (at: number) => {
        if (renamedAt.current !== at) return false;
        renamedAt.current = undefined;
        return true;
      },
    }),
    [],
  );
  const context: Context = {
    selected,
    action: selectedAction,
    onSelect,
    text,
    open,
    toggle: (id, opensAs) => setOpen((current) => new Map(current).set(id, opensAs)),
    adds,
    rename: onRename,
    renamed,
    locked,
  };
  const end = endOf(workflow.trigger);
  const named = workflow.slug ?? workflow.declaredAs;
  const pile = (
    <ol
      aria-label={label ?? (named === undefined ? t("stackOfThis") : t("stackOf", { name: named }))}
      className={cn("flex max-w-[56rem] flex-col", !inPage && "px-4 pt-3 pb-16")}
      // Centred, and left where it is when the drawer opens, which takes its right: a row moves
      // not from under the pointer, and a double-click on a name renames the part.
      style={
        inPage
          ? undefined
          : {
              marginLeft: "max(0px, calc((100% - 56rem) / 2))",
              ...(drawerOpen ? { marginRight: "25rem" } : {}),
            }
      }
    >
      <TriggerRow workflow={workflow} inputFields={inputFields} />
      <Rows
        nodes={workflow.outline}
        place={{ depth: 0, group: undefined, caught: false }}
        context={context}
        into={{ run: true }}
        bare
      />
      <li className="flex min-h-10 items-center gap-2 pr-2 pl-[30px] text-[13px]">
        <span className="flex items-center gap-2" title={end.title}>
          <Flag aria-hidden className="size-4 flex-none text-muted-foreground" />
          {end.text}
        </span>
      </li>
    </ol>
  );
  return inPage ? pile : <div className="h-full overflow-auto">{pile}</div>;
}
