import { blockCode, methodCode, type OutlineNode, type PartPlace } from "@repo/element-index";
import { Code, Plus, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import { CodeText } from "#src/components/code-text";
import { FormError } from "#src/components/form";
import { CodeBlockField } from "#src/components/organigram/code-block-field";
import { describe, lines } from "#src/components/organigram/outline-words";
import { type MakeEdit, type PartAt, PartSettings } from "#src/components/organigram/part-settings";
import { hasValues, PartValues, type ValuesContext } from "#src/components/organigram/part-values";
import { ActionList, actionRows, hasActions } from "#src/components/organigram/step-actions";
import { Button } from "#src/components/ui/button";
import { DrawerEdge, useDrawerWidth } from "#src/components/ui/drawer-edge";
import { IconButton } from "#src/components/ui/icon-button";
import { Segmented } from "#src/components/ui/segmented";
import { cn } from "#src/lib/utils";

/** The parts whose settings the drawer writes. */
const SETTINGS = new Set<OutlineNode["kind"]>([
  "step",
  "sleep",
  "wait",
  "fail",
  "rollback",
  "group",
  "code",
]);

/** How the drawer shows a database step: the form of its query, or the code of its method. */
type View = "form" | "code";

const VIEWS = ["form", "code"] as const satisfies View[];

type Branch = Extract<PartPlace, { first: number }>["branch"];

/** A part of a block: one of its branches, or its only body. */
type Inside = Branch | "group" | "loop";

/** Where a new part can go in a block: first in each of its parts. */
function placesIn(node: OutlineNode): { inside: NonNullable<Inside>; branch?: Branch }[] {
  switch (node.kind) {
    case "group":
      return [{ inside: "group" }];
    case "for":
      return [{ inside: "loop" }];
    case "try":
      return [
        { inside: "try", branch: "try" },
        { inside: "catch", branch: "catch" },
        { inside: "finally", branch: "finally" },
      ];
    case "if":
      return [
        { inside: "then", branch: "then" },
        { inside: "else", branch: "else" },
      ];
    default:
      return [];
  }
}

/** A line of the drawer: what, then its value. */
function Row({
  term,
  children,
  mono = false,
}: {
  term: string;
  children: React.ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs font-medium text-muted-foreground">{term}</dt>
      <dd className={mono ? "font-mono text-sm break-all" : "text-sm"}>{children}</dd>
    </div>
  );
}

/**
 * The drawer of a part of the organigramme or the pile: its settings, which it writes in the code
 * (ADR 0019), what the code says of it, and the way to its line in the Code view. Échap closes it,
 * unless it waits behind another tab. Its parent draws it afresh for each part chosen: nothing
 * typed for one shows for another.
 */
export function StepDrawer({
  node,
  undoing = false,
  onClose,
  onShowCode,
  onEdit,
  onAdd,
  busy = false,
  hidden = false,
  readOnly,
  locked = false,
  values,
  text,
  action,
}: {
  node: OutlineNode;
  /** It is the step that undoes another: it takes no part after it, and goes only in the code. */
  undoing?: boolean;
  onClose: () => void;
  onShowCode: (line: number) => void;
  /** Writes an edit in the code; none: the drawer only reads. */
  onEdit?: MakeEdit | undefined;
  /**
   * Opens the menu that adds a part next to this one, under the button that opens it, said in
   * words: the place is taken from the part as it is when the part is added.
   */
  onAdd?:
    | ((
        node: OutlineNode,
        place: (found: OutlineNode) => PartPlace,
        where: string,
        opener: HTMLElement,
      ) => void)
    | undefined;
  /** An edit is on its way: a removal waits for it. */
  busy?: boolean;
  /** Behind another tab of its workflow: an Échap typed there is not for it. */
  hidden?: boolean;
  /** Why the file is read only here: a protected branch, a generated file. */
  readOnly?: string | undefined;
  /**
   * A merge on its way: the drawer stays as it is, its fields disabled, what is typed in them
   * kept, and nothing is written.
   */
  locked?: boolean;
  /** What its values can refer to; none: they are only read. */
  values?: ValuesContext | undefined;
  /** The text the outline was read in: where a block of code takes its code. */
  text?: string | undefined;
  /** The action chosen from its row in the pile, by its place among the rows of the step. */
  action?: number | undefined;
}) {
  const { t } = useTranslation(["parts", "common"]);
  const { icon: Icon, type, title, detail } = describe(node);
  // What a step does, a row each (P11 C): its section says it, in place of its detail.
  const acted = hasActions(node) ? actionRows(node.actions) : undefined;
  // Supprimer asks first; why it could not be removed.
  const [confirming, setConfirming] = useState(false);
  const size = useDrawerWidth("step");
  const [removal, setRemoval] = useState<string>();
  const [removing, setRemoving] = useState(false);
  // The focus goes into the question, on its safe answer, and back to Supprimer when it is not
  // removed: the button it was on is gone, and an Échap from the page would close the drawer.
  const removeButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (confirming) cancelButton.current?.focus();
    else if (wasConfirming.current) removeButton.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);
  const cancel = () => {
    setConfirming(false);
    setRemoval(undefined);
  };
  const part: PartAt = undoing ? { at: node.at.from, undo: true } : { at: node.at.from };
  // A step written as a method is read in its method, not where run calls it (ADR 0023).
  const place = node.kind === "step" && node.method ? node.method : node.at;
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      // An Échap a field or a dialog took for itself does not close the drawer.
      if (event.key !== "Escape" || event.defaultPrevented || hidden) return;
      if (event.target instanceof Element && event.target.closest("[role=dialog]")) return;
      onClose();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose, hidden]);
  // Nothing runs after a return or a failure, and what undoes a step is placed in the code.
  const addsAfter = !undoing && node.kind !== "return" && node.kind !== "fail";
  const inside = placesIn(node);
  const disabled = readOnly !== undefined || locked;
  // The code of a step written as a method (F-tiroirs-donnees): a database step shows it in
  // place of the form of its query, on its « Code » side; a step whose method no form says shows
  // it as a block of code. An HTTP step keeps its form alone.
  const methodAt = node.kind === "step" ? node.method : undefined;
  const shown = useMemo(
    () => (text !== undefined && methodAt ? methodCode(text, methodAt) : undefined),
    [text, methodAt],
  );
  const [view, setView] = useState<View>("form");
  const query = node.kind === "step" && node.database !== undefined && shown !== undefined;
  const noForm =
    node.kind === "step" &&
    shown !== undefined &&
    node.database === undefined &&
    !(node.request && !node.calls);
  const methodField =
    onEdit && shown !== undefined ? (
      <CodeBlockField
        current={shown}
        editOf={(code) => ({ kind: "method", ...part, code })}
        disabled={disabled}
        onEdit={onEdit}
      />
    ) : undefined;
  const remove = async () => {
    if (!onEdit) return;
    setRemoving(true);
    try {
      const why = await onEdit({ kind: "remove", ...part });
      setRemoval(why);
      if (why !== undefined) setConfirming(false);
    } finally {
      setRemoving(false);
    }
  };
  return (
    <aside
      aria-label={`${title} · ${type}`}
      className="absolute inset-y-0 right-0 z-10 flex w-[25rem] max-w-full flex-col border-l bg-popover shadow-lg"
      style={{ width: size.width }}
    >
      <DrawerEdge label={t("drawer.width")} size={size} />
      <div className="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4">
        <span className="flex size-6 items-center justify-center rounded-md border bg-muted">
          <Icon aria-hidden className="size-3.5" />
        </span>
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
          <span className={cn((node.kind !== "if" || detail) && "font-mono")}>{title}</span>{" "}
          <span className="font-medium text-muted-foreground">· {type}</span>
        </h2>
        <IconButton label={t("common:actions.close")} title={t("drawer.close")} onClick={onClose}>
          <X aria-hidden />
        </IconButton>
      </div>
      <div className="flex flex-col gap-5 overflow-auto p-4">
        {onEdit &&
          // Read only, an if has nothing here: its condition is the « Condition » row below.
          (SETTINGS.has(node.kind) ||
            (values && hasValues(node) && !(node.kind === "if" && readOnly !== undefined))) && (
            <section aria-label={t("drawer.settings")} className="flex flex-col gap-4">
              {query && (
                <Segmented
                  label={t("drawer.view")}
                  size="sm"
                  value={view}
                  options={VIEWS.map((value) => ({ value, label: t(`drawer.views.${value}`) }))}
                  className="self-start"
                  onChange={setView}
                />
              )}
              {readOnly !== undefined && (
                <p className="text-xs text-muted-foreground">
                  {t("drawer.readOnly", { reason: readOnly })}
                </p>
              )}
              {values && hasValues(node) && (
                <PartValues
                  node={node}
                  part={part}
                  context={values}
                  readOnly={readOnly !== undefined}
                  disabled={disabled}
                  onEdit={onEdit}
                  queryCode={query && view === "code" ? methodField : undefined}
                />
              )}
              {noForm && methodField}
              {node.kind === "code" ? (
                text !== undefined && (
                  // Its code in colour, written in its place (lot 8 of the big test).
                  <CodeBlockField
                    current={blockCode(text, node.at)}
                    editOf={(code) => ({ kind: "code", ...part, code })}
                    disabled={disabled}
                    onEdit={onEdit}
                  />
                )
              ) : (
                <PartSettings node={node} part={part} disabled={disabled} onEdit={onEdit} />
              )}
            </section>
          )}
        {acted && <ActionList rows={acted} chosen={action} text={text} onShowCode={onShowCode} />}
        <dl className="flex flex-col gap-4">
          {"fullKey" in node && (
            <Row term={t("drawer.key")} mono>
              {node.fullKey}
            </Row>
          )}
          {detail && node.kind !== "if" && !acted && (
            <Row
              term={
                node.kind === "step" && node.does === "function"
                  ? t("drawer.calledFunction")
                  : t("drawer.detail")
              }
              mono
            >
              {/* What it gives back is code: in the colours of the editor (lot 8 of the big test). */}
              {node.kind === "return" && node.value ? (
                <CodeText code={node.value} expression />
              ) : (
                detail
              )}
            </Row>
          )}
          {!onEdit && node.kind === "step" && node.attempts !== undefined && (
            <Row term={t("drawer.attempts")}>{node.attempts}</Row>
          )}
          {node.kind === "step" && node.emits && node.emits.length > 0 && (
            <Row term={t("drawer.emits")} mono>
              {node.emits.join(", ")}
            </Row>
          )}
          {/* Whole, where the drawer does not write it: read only, a long one is cut in a field. */}
          {node.kind === "if" &&
            !(onEdit && values && hasValues(node) && readOnly === undefined) && (
              <Row term={t("drawer.condition")} mono>
                {node.condition}
              </Row>
            )}
          {node.kind === "for" &&
            (node.while === undefined ? (
              <Row term={t("drawer.forEach")} mono>
                {node.over}
              </Row>
            ) : (
              <Row term={t("drawer.repeatWhile")} mono>
                {node.while}
              </Row>
            ))}
          {/* The way there beside where it is: one line, not a button alone under the list. */}
          <Row term={place === node.at ? t("drawer.inCode") : t("drawer.method")}>
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>{lines(place)}</span>
              <Button variant="outline" size="xs" onClick={() => onShowCode(place.line)}>
                <Code aria-hidden /> {t("drawer.showCode")}
              </Button>
            </span>
          </Row>
        </dl>
        {onEdit && onAdd && readOnly === undefined && !undoing && (
          <section
            aria-label={t("drawer.addAndDelete")}
            className="flex flex-col gap-2 border-t pt-4"
          >
            {/* Side by side, Supprimer last: the drawer stays short (lot 8 of the big test). */}
            <div className="flex flex-wrap gap-2">
              {addsAfter && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={locked}
                  onClick={(click) =>
                    onAdd(
                      node,
                      (found) => ({ after: found.at.from }),
                      t("place.after", { name: title }),
                      click.currentTarget,
                    )
                  }
                >
                  <Plus aria-hidden /> {t("drawer.addAfter")}
                </Button>
              )}
              {inside.map(({ inside: part, branch }) => (
                <Button
                  key={part}
                  variant="outline"
                  size="sm"
                  disabled={locked}
                  onClick={(click) =>
                    onAdd(
                      node,
                      (found) => ({ first: found.at.from, ...(branch ? { branch } : {}) }),
                      t("place.inBlock", { place: t(`in.${part}`), name: title }),
                      click.currentTarget,
                    )
                  }
                >
                  <Plus aria-hidden /> {t(`drawer.in.${part}`)}
                </Button>
              ))}
              {!confirming && (
                <Button
                  ref={removeButton}
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:text-destructive"
                  disabled={locked}
                  onClick={() => {
                    setRemoval(undefined);
                    setConfirming(true);
                  }}
                >
                  <Trash2 aria-hidden /> {t("drawer.delete")}
                </Button>
              )}
            </div>
            {confirming && (
              <div
                role="group"
                aria-label={t("drawer.deletePart")}
                className="flex flex-col gap-2 rounded-md border border-destructive/40 p-3"
                onKeyDown={(event) => {
                  // Échap there answers no, and leaves the drawer open.
                  if (event.key !== "Escape" || removing) return;
                  event.preventDefault();
                  cancel();
                }}
              >
                <p className="text-sm">
                  <Trans
                    t={t}
                    i18nKey="drawer.confirmDelete"
                    values={{ name: title }}
                    components={{ part: <span className="font-mono" /> }}
                  />
                </p>
                <div className="flex gap-2">
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={busy || removing || locked}
                    onClick={() => void remove()}
                  >
                    <Trash2 aria-hidden /> {t("drawer.yesDelete")}
                  </Button>
                  <Button
                    ref={cancelButton}
                    variant="ghost"
                    size="sm"
                    disabled={removing}
                    onClick={cancel}
                  >
                    {t("common:actions.cancel")}
                  </Button>
                </div>
              </div>
            )}
            <FormError message={removal} />
          </section>
        )}
      </div>
    </aside>
  );
}
