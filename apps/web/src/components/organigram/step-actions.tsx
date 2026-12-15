import { PreviewCard } from "@base-ui/react/preview-card";
import type { Location, OutlineNode, StepAction } from "@repo/element-index";
import {
  Code,
  CornerDownLeft,
  Database,
  Globe,
  type LucideIcon,
  OctagonX,
  Pencil,
  Plus,
  Send,
  Trash2,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";

import { CodeText } from "#src/components/code-text";
import { databaseDetail, lines } from "#src/components/organigram/outline-words";
import { Button } from "#src/components/ui/button";
import { SURFACE } from "#src/components/ui/menu";
import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";
import { cn } from "#src/lib/utils";

// The actions of a step written as a method (P11 C of the big test): a row each, in the order of
// its code, under the step, which keeps its status in a run: the engine replays the step whole.

/** A step that has actions to show. */
export type ActedStep = Extract<OutlineNode, { kind: "step" }> & { actions: StepAction[] };

export const hasActions = (node: OutlineNode): node is ActedStep =>
  node.kind === "step" && node.actions !== undefined && node.actions.length > 0;

/** One row of the actions of a step: a query's check is a row of its own, « Si absent ». */
export interface ActionRow {
  icon: LucideIcon;
  /** « Lire », « Si absent », « Appel HTTP »… */
  label: string;
  /** What it does, in a few words: its table and its conditions, its event, its value. */
  detail?: string;
  /** In mono: a name, a value, an address. */
  mono: boolean;
  /** Its lines in the file. */
  at: Location;
  kind: StepAction["kind"] | "no-row";
}

const DATABASE_LABELS = wordsOf(
  ["read", "list", "count", "sum", "insert", "update", "delete"],
  (operation) => i18n.t(`parts:actions.database.${operation}`),
);

/** The lines of a query's check: after the query, to the end of its action. */
const checkLines = (action: Location, query: Location): Location => {
  const line = Math.min(query.endLine + 1, action.endLine);
  return { from: query.to, to: action.to, line, endLine: action.endLine };
};

/** The rows of the actions of a step, in the order of its code. */
export function actionRows(actions: readonly StepAction[]): ActionRow[] {
  return actions.flatMap((action): ActionRow[] => {
    switch (action.kind) {
      case "database": {
        const { database } = action;
        const row: ActionRow = {
          icon:
            database.operation === "insert"
              ? Plus
              : database.operation === "update"
                ? Pencil
                : database.operation === "delete"
                  ? Trash2
                  : Database,
          label: DATABASE_LABELS[database.operation],
          detail: databaseDetail(database),
          mono: true,
          at: { ...action.at, to: database.at.to, endLine: database.at.endLine },
          kind: "database",
        };
        const { noRow } = database;
        if (!noRow) return [row];
        const failure = [
          noRow.status ?? noRow.asCode?.status,
          noRow.message === undefined
            ? noRow.asCode?.message
            : i18n.t("parts:quoted", { text: noRow.message }),
        ]
          .filter((part) => part !== undefined)
          .join(" ");
        return [
          row,
          {
            icon: OctagonX,
            label: i18n.t("parts:actions.noRow"),
            detail: failure
              ? i18n.t("parts:actions.failWith", { failure })
              : i18n.t("parts:kinds.fail"),
            mono: false,
            at: checkLines(action.at, database.at),
            kind: "no-row",
          },
        ];
      }
      case "http":
        return [
          {
            icon: Globe,
            label: i18n.t("parts:kinds.http"),
            ...(action.detail ? { detail: action.detail } : {}),
            mono: true,
            at: action.at,
            kind: "http",
          },
        ];
      case "emit": {
        const event = action.event ?? action.reference?.local;
        return [
          {
            icon: Send,
            label: i18n.t("parts:kinds.emit"),
            ...(event ? { detail: event } : {}),
            mono: true,
            at: action.at,
            kind: "emit",
          },
        ];
      }
      case "return":
        return [
          {
            icon: CornerDownLeft,
            label: i18n.t("parts:kinds.return"),
            detail: action.value || i18n.t("parts:nothing"),
            mono: action.value !== "",
            at: action.at,
            kind: "return",
          },
        ];
      case "code":
        return [
          {
            icon: Code,
            label: i18n.t("parts:kinds.block"),
            mono: false,
            at: action.at,
            kind: "code",
          },
        ];
    }
  });
}

/** Folded beyond three rows (P11 C): a line sums them up instead. */
export const FOLDED_BEYOND = 3;

/**
 * What a folded step does, in a line: its first three actions, a query by its table and an
 * emission by its event (« Lire orders · Émettre order.cancelled »), then how many more.
 */
export function actionSummary(rows: readonly ActionRow[]) {
  const words = rows
    .slice(0, FOLDED_BEYOND)
    .map((row) =>
      row.kind === "database" && row.detail
        ? `${row.label} ${row.detail.split(" · ")[0]}`
        : row.kind === "emit" && row.detail
          ? `${row.label} ${row.detail}`
          : row.label,
    );
  return { shown: words.join(" · "), more: Math.max(0, rows.length - FOLDED_BEYOND) };
}

/**
 * The button of an action, in the pile or the organigramme: a click chooses it. A block of code
 * shows its lines in colour under the pointer (P11 A): the code is a block, not a label.
 */
export function ActionButton({
  code,
  chosen,
  onSelect,
  className,
  children,
}: {
  /** The code of an action « Code »; none for the others. */
  code: string | undefined;
  chosen: boolean;
  onSelect: () => void;
  className: string;
  children: ReactNode;
}) {
  if (code === undefined) {
    return (
      <button type="button" aria-pressed={chosen} onClick={onSelect} className={className}>
        {children}
      </button>
    );
  }
  return (
    <PreviewCard.Root>
      {/* Sooner than the 600 ms of Base UI: the code is what the row is hovered for. */}
      <PreviewCard.Trigger
        delay={300}
        render={<button type="button" aria-pressed={chosen} onClick={onSelect} />}
        className={className}
      >
        {children}
      </PreviewCard.Trigger>
      <PreviewCard.Portal>
        <PreviewCard.Positioner
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="z-50"
        >
          <PreviewCard.Popup className={cn(SURFACE, "max-w-[36rem] p-1.5")}>
            <CodeText code={code} className="text-xs" />
          </PreviewCard.Popup>
        </PreviewCard.Positioner>
      </PreviewCard.Portal>
    </PreviewCard.Root>
  );
}

/** The code of an action, as written: its lines, the first one whole. */
export function actionCode(text: string | undefined, at: Location) {
  if (text === undefined) return undefined;
  const lineStart = text.lastIndexOf("\n", at.from - 1) + 1;
  const indent = /^[ \t]*/.exec(text.slice(lineStart, at.from))?.[0] ?? "";
  // Its lines without the indentation of the first: as the code view shows them, moved left.
  return text
    .slice(at.from, at.to)
    .split("\n")
    .map((line, index) => (index > 0 && line.startsWith(indent) ? line.slice(indent.length) : line))
    .join("\n");
}

/** A row's identity among those of its step: its kind and where it starts. */
export const actionKey = (row: ActionRow) => `${row.kind}@${row.at.from}`;

/**
 * The actions of a step in its drawer, in the order of its code: a block of code with its lines in
 * colour, each with the way to its lines. The one chosen from its row in the pile is marked, and
 * scrolled to.
 */
export function ActionList({
  rows,
  chosen,
  text,
  onShowCode,
}: {
  rows: readonly ActionRow[];
  /** The place of the action chosen among the rows. */
  chosen: number | undefined;
  text: string | undefined;
  onShowCode: (line: number) => void;
}) {
  const { t } = useTranslation("parts");
  const id = useId();
  const chosenItem = useRef<HTMLLIElement>(null);
  useEffect(() => {
    chosenItem.current?.scrollIntoView({ block: "nearest" });
  }, [chosen]);
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="text-xs font-medium text-muted-foreground">
        {t("actions.title")}
      </h3>
      <ol className="flex flex-col gap-1.5">
        {rows.map((row, index) => {
          const Icon = row.icon;
          const code = row.kind === "code" ? actionCode(text, row.at) : undefined;
          const marked = index === chosen;
          return (
            <li
              key={actionKey(row)}
              ref={marked ? chosenItem : undefined}
              aria-current={marked || undefined}
              className={cn(
                "flex min-w-0 flex-col gap-1.5 rounded-md border px-2.5 py-1.5",
                marked && "border-primary bg-selected",
              )}
            >
              <span className="flex min-w-0 items-center gap-2 text-sm">
                <Icon
                  aria-hidden
                  className={cn(
                    "size-3.5 flex-none",
                    row.kind === "no-row" ? "text-destructive" : "text-muted-foreground",
                  )}
                />
                <span className="flex-none font-medium">{row.label}</span>
                {row.detail && (
                  <span
                    className={cn(
                      "min-w-0 truncate text-xs text-muted-foreground",
                      row.mono && "font-mono",
                    )}
                    title={row.detail}
                  >
                    {row.detail}
                  </span>
                )}
                {/* Its lines name it: « Voir dans le code » is the step's, below. */}
                <Button
                  variant="ghost"
                  size="xs"
                  className="ml-auto flex-none text-muted-foreground"
                  title={t("drawer.showCode")}
                  onClick={() => onShowCode(row.at.line)}
                >
                  <Code aria-hidden /> {lines(row.at)}
                </Button>
              </span>
              {code && <CodeText code={code} className="text-xs" />}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
