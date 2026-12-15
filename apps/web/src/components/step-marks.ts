import {
  type EditorState,
  type Extension,
  Facet,
  type Range,
  RangeSet,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Text,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  gutter,
  GutterMarker,
  gutterLineClass,
  hoverTooltip,
  keymap,
  showTooltip,
} from "@codemirror/view";
import type { OutlineNode } from "@repo/element-index";
import type { LucideIcon } from "lucide-react";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import {
  attemptsOf,
  describe,
  keyOfCondition,
  nodeId,
} from "#src/components/organigram/outline-words";
import { i18n } from "#src/i18n/i18n";

// The marks of the steps in the code of a workflow (P9 A of the big test, in place of the frames of
// V2-code): the icon of each part `run` calls in a narrow gutter, on its first line, and nothing
// between the lines. The part the caret is in has an accent bar along its lines, and the method of
// its step is lit. The icon, or the name of a step's method, opens a card: its type, its key, its
// attempts, and the way to its drawer.

/** The outline of the workflow a file declares, and the text it was read in. */
export interface StepOutline {
  text: string;
  nodes: OutlineNode[];
}

/** One part: its lines, in the document as it is now. */
export interface StepMark {
  id: string;
  node: OutlineNode;
  /** Its key and its type, as the organigramme says them: « label · Appel HTTP ». */
  label: string;
  /** The start of its first line, the end of its last one. */
  from: number;
  to: number;
  /** The lines of its method, for a step written as one. */
  method: { from: number; to: number } | undefined;
}

interface Marks {
  marks: readonly StepMark[];
  /** The innermost part the caret is in. */
  active: string | undefined;
  decorations: DecorationSet;
  /** The lines of the method lit, in every gutter. */
  lineClasses: RangeSet<GutterMarker>;
  /** The icons, and the bar of the part the caret is in. */
  gutter: RangeSet<GutterMarker>;
}

/** The outline read from the text the editor shows: its marks are drawn once the text is its. */
export const setOutline = StateEffect.define<StepOutline | undefined>();

/** What opens the drawer of a part: the card's « Ouvrir dans le tiroir ». */
const openPartFacet = Facet.define<
  (node: OutlineNode) => void,
  ((node: OutlineNode) => void) | undefined
>({ combine: (values) => values[0] });

/** What the mark of a part says: its key and its type, as the organigramme does. */
export function markLabel(node: OutlineNode): string {
  const { type, title, detail } = describe(node);
  switch (node.kind) {
    case "step":
    case "sleep":
    case "wait":
    case "group":
      return `${title} · ${type}`;
    case "if": {
      const key = keyOfCondition(node);
      return key === undefined ? type : `${key} · ${type}`;
    }
    case "emit":
      return detail ? `${detail} · ${type}` : type;
    case "rollback":
      return title;
    default:
      return type;
  }
}

/**
 * The marks of an outline, outer first: each part but code, on its lines. A line marks one part:
 * a second one that starts on it (`return this.price(2)`, a step in a condition) is in the first.
 * What undoes a step is a method of its own: it is not marked where run calls the step.
 */
export function marksOf(nodes: OutlineNode[], doc: Text): StepMark[] {
  const marks: StepMark[] = [];
  const startLines = new Set<number>();
  const line = (number: number) => doc.line(Math.min(Math.max(number, 1), doc.lines));
  const visit = (node: OutlineNode) => {
    if (node.kind !== "code" && !startLines.has(node.at.line)) {
      startLines.add(node.at.line);
      marks.push({
        id: nodeId(node),
        node,
        label: markLabel(node),
        from: line(node.at.line).from,
        to: line(node.at.endLine).to,
        method:
          node.kind === "step" && node.method
            ? { from: line(node.method.line).from, to: line(node.method.endLine).to }
            : undefined,
      });
    }
    switch (node.kind) {
      case "group":
      case "for":
        node.body.forEach(visit);
        break;
      case "try":
        [...node.try, ...node.catch, ...node.finally].forEach(visit);
        break;
      case "if":
        [...node.checks, ...node.whenTrue, ...node.whenFalse].forEach(visit);
        break;
      default:
        break;
    }
  };
  nodes.forEach(visit);
  return marks;
}

/** The innermost part a position is in: the one that starts last. */
function markAt(marks: readonly StepMark[], position: number) {
  let found: StepMark | undefined;
  for (const mark of marks) {
    if (mark.from <= position && position <= mark.to && (!found || mark.from > found.from)) {
      found = mark;
    }
  }
  return found?.id;
}

/** The React roots of the icons drawn: an icon goes with its element. */
const roots = new WeakMap<Node, Root>();

/** The icon of a part, in the gutter on its first line. */
class IconMarker extends GutterMarker {
  constructor(
    readonly id: string,
    readonly icon: LucideIcon,
    readonly label: string,
  ) {
    super();
  }

  override eq(other: GutterMarker) {
    return (
      other instanceof IconMarker &&
      other.id === this.id &&
      other.icon === this.icon &&
      other.label === this.label
    );
  }

  override toDOM() {
    const element = document.createElement("span");
    element.className = "cm-step-mark";
    element.dataset.step = this.id;
    element.dataset.label = this.label;
    // The icons of the console are React's (lucide): a root of its own, as the search panel has.
    const root = createRoot(element);
    root.render(createElement(this.icon, { "aria-hidden": true, size: 14, strokeWidth: 2 }));
    roots.set(element, root);
    return element;
  }

  override destroy(dom: Node) {
    const root = roots.get(dom);
    roots.delete(dom);
    // Not in the middle of a render of the page, which may be what updates the editor.
    if (root) queueMicrotask(() => root.unmount());
  }
}

/** A line of the part the caret is in: the accent along its gutter. */
class BarMarker extends GutterMarker {
  override elementClass = "cm-step-active";
  override eq(other: GutterMarker) {
    return other instanceof BarMarker;
  }
}
const BAR = new BarMarker();

/** The class a gutter element of a lit line takes, as its code does. */
class LineClass extends GutterMarker {
  override elementClass = "cm-step-method";
  override eq(other: GutterMarker) {
    return other instanceof LineClass;
  }
}
const LIT = new LineClass();

/** The icons, the bar of the part the caret is in, and the lines of its method lit. */
function decorate(state: EditorState, marks: readonly StepMark[], active: string | undefined) {
  const { doc } = state;
  const icons: Range<GutterMarker>[] = marks.map((mark) =>
    new IconMarker(mark.id, describe(mark.node).icon, mark.label).range(mark.from),
  );
  const chosen = marks.find((mark) => mark.id === active);
  if (chosen) {
    const last = doc.lineAt(chosen.to).number;
    for (let number = doc.lineAt(chosen.from).number; number <= last; number++) {
      icons.push(BAR.range(doc.line(number).from));
    }
  }
  const lines = new RangeSetBuilder<Decoration>();
  const lit = new RangeSetBuilder<GutterMarker>();
  if (chosen?.method) {
    const first = doc.lineAt(chosen.method.from).number;
    const last = doc.lineAt(Math.min(chosen.method.to, doc.length)).number;
    for (let number = first; number <= last; number++) {
      const { from } = doc.line(number);
      lines.add(from, from, Decoration.line({ class: "cm-step-method" }));
      lit.add(from, from, LIT);
    }
  }
  return {
    decorations: lines.finish(),
    lineClasses: lit.finish(),
    gutter: RangeSet.of(icons, true),
  };
}

const marksField = StateField.define<Marks>({
  create: () => ({
    marks: [],
    active: undefined,
    decorations: Decoration.none,
    lineClasses: RangeSet.empty,
    gutter: RangeSet.empty,
  }),
  update(value, transaction) {
    let { marks } = value;
    if (transaction.docChanged && marks.length > 0) {
      // Typed since the last reading: the marks follow the text until the next one.
      const { changes } = transaction;
      marks = marks
        .map((mark) => ({
          ...mark,
          from: changes.mapPos(mark.from, 1),
          to: changes.mapPos(mark.to, -1),
          method: mark.method && {
            from: changes.mapPos(mark.method.from, 1),
            to: changes.mapPos(mark.method.to, -1),
          },
        }))
        .filter((mark) => mark.from <= mark.to);
    }
    for (const effect of transaction.effects) {
      if (!effect.is(setOutline)) continue;
      if (effect.value === undefined) marks = [];
      // A reading of an older text: its places are not those of this one, the next one will be.
      else if (effect.value.text === transaction.state.doc.toString()) {
        marks = marksOf(effect.value.nodes, transaction.state.doc);
      }
    }
    const active = markAt(marks, transaction.state.selection.main.head);
    if (marks === value.marks && active === value.active) return value;
    return { marks, active, ...decorate(transaction.state, marks, active) };
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.decorations),
    gutterLineClass.from(field, (value) => value.lineClasses),
  ],
});

/** The card of a part shown from its icon: which, and where. */
interface Card {
  id: string;
  pos: number;
}
const setCard = StateEffect.define<Card | null>();

/** How long a card stays once the pointer leaves its icon: the time to reach it. */
const CARD_LEAVE_MS = 300;
const closing = new WeakMap<EditorView, ReturnType<typeof setTimeout>>();

function keepCard(view: EditorView) {
  clearTimeout(closing.get(view));
  closing.delete(view);
}

function leaveCard(view: EditorView) {
  keepCard(view);
  closing.set(
    view,
    setTimeout(() => {
      closing.delete(view);
      if (view.state.field(cardField, false)) view.dispatch({ effects: setCard.of(null) });
    }, CARD_LEAVE_MS),
  );
}

/** The card of a part: its type, its key, what it does, its attempts, and its drawer. */
function cardOf(view: EditorView, mark: StepMark) {
  const { type, title, detail } = describe(mark.node);
  const dom = document.createElement("div");
  dom.className = "cm-step-card";
  const line = (className: string, text: string) => {
    const element = document.createElement("div");
    element.className = className;
    element.textContent = text;
    dom.append(element);
  };
  line("cm-step-card-type", type);
  line("cm-step-card-key", title);
  if (detail) line("cm-step-card-detail", detail);
  const attempts = mark.node.kind === "step" ? attemptsOf(mark.node) : undefined;
  if (attempts) line("cm-step-card-detail", attempts);
  const open = view.state.facet(openPartFacet);
  if (open) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cm-step-card-open";
    button.textContent = i18n.t("fields:openInDrawer");
    button.addEventListener("click", () => {
      keepCard(view);
      if (view.state.field(cardField, false)) view.dispatch({ effects: setCard.of(null) });
      open(mark.node);
    });
    dom.append(button);
  }
  // From its icon, the card stays while the pointer is on it.
  dom.addEventListener("mouseenter", () => keepCard(view));
  dom.addEventListener("mouseleave", () => leaveCard(view));
  return { dom };
}

const cardField = StateField.define<Card | null>({
  create: () => null,
  update(value, transaction) {
    let card = value;
    if (card && transaction.docChanged) {
      card = { ...card, pos: transaction.changes.mapPos(card.pos) };
    }
    for (const effect of transaction.effects) {
      if (effect.is(setCard)) card = effect.value;
      // Another reading: a part that is no longer there has no card.
      if (effect.is(setOutline)) card = null;
    }
    return card;
  },
  provide: (field) =>
    showTooltip.compute([field], (state) => {
      const card = state.field(field);
      const mark = card && state.field(marksField).marks.find((known) => known.id === card.id);
      if (!card || !mark) return null;
      return { pos: card.pos, above: false, create: (view) => cardOf(view, mark) };
    }),
});

/** The gutter of the marks: an icon opens the card of its part. */
const marksGutter = gutter({
  class: "cm-step-gutter",
  markers: (view) => view.state.field(marksField).gutter,
  domEventHandlers: {
    mouseover(view, line, event) {
      const icon = (event.target as Element | null)?.closest?.<HTMLElement>(".cm-step-mark");
      const id = icon?.dataset.step;
      if (!id) return false;
      keepCard(view);
      const card = view.state.field(cardField);
      if (card?.id !== id) view.dispatch({ effects: setCard.of({ id, pos: line.from }) });
      return false;
    },
    mouseout(view, _line, event) {
      if (!(event.target as Element | null)?.closest?.(".cm-step-mark")) return false;
      leaveCard(view);
      return false;
    },
  },
});

/** The name of a method, as it is declared: `async label() {`, after its decorators. */
const DECLARED =
  /^\s*(?:(?:public|private|protected|static|override)\s+)*(?:async\s+)?\*?\s*([A-Za-z_$][\w$]*)\s*[(<]/d;

/** Where the name of a step's method is written: where it is declared, and where run calls it. */
function namesOf(doc: Text, mark: StepMark) {
  if (!mark.method) return [];
  const names: { from: number; to: number }[] = [];
  let name: string | undefined;
  const last = doc.lineAt(Math.min(mark.method.to, doc.length)).number;
  for (let number = doc.lineAt(mark.method.from).number; number <= last; number++) {
    const line = doc.line(number);
    if (line.text.trimStart().startsWith("@")) continue;
    const indices = DECLARED.exec(line.text)?.indices?.[1];
    if (!indices) continue;
    name = line.text.slice(indices[0], indices[1]);
    names.push({ from: line.from + indices[0], to: line.from + indices[1] });
    break;
  }
  if (name === undefined) return names;
  const call = doc.lineAt(mark.from);
  const at = call.text.indexOf(`this.${name}(`);
  if (at !== -1) {
    const from = call.from + at + "this.".length;
    names.push({ from, to: from + name.length });
  }
  return names;
}

/** The card of a step from the name of its method, in the code. */
const methodHover = hoverTooltip(
  (view, position) => {
    for (const mark of view.state.field(marksField).marks) {
      const name = namesOf(view.state.doc, mark).find(
        (range) => range.from <= position && position <= range.to,
      );
      if (name) {
        return {
          pos: name.from,
          end: name.to,
          above: true,
          create: (editor) => cardOf(editor, mark),
        };
      }
    }
    return null;
  },
  { hoverTime: 300 },
);

/** Échap closes the card of an icon. */
const cardKeys = keymap.of([
  {
    key: "Escape",
    run: (view) => {
      if (!view.state.field(cardField, false)) return false;
      view.dispatch({ effects: setCard.of(null) });
      return true;
    },
  },
]);

const marksTheme = EditorView.theme({
  ".cm-step-gutter .cm-gutterElement": {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: "18px",
    color: "var(--muted-foreground)",
  },
  ".cm-step-gutter .cm-gutterElement.cm-step-active": {
    boxShadow: "inset 2px 0 0 var(--primary)",
  },
  ".cm-step-gutter .cm-gutterElement.cm-step-active .cm-step-mark": { color: "var(--primary)" },
  ".cm-step-mark": { display: "inline-flex", cursor: "default" },
  ".cm-line.cm-step-method": {
    backgroundColor: "color-mix(in oklch, var(--primary) 12%, transparent)",
  },
  ".cm-gutters .cm-gutterElement.cm-step-method": {
    backgroundColor: "color-mix(in oklch, var(--primary) 12%, transparent)",
    color: "var(--foreground)",
  },
  ".cm-step-card": {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: "11rem",
    maxWidth: "20rem",
    padding: "8px 10px",
    fontFamily: "var(--font-sans)",
    fontSize: "12px",
    lineHeight: "1.4",
  },
  ".cm-step-card-type": { color: "var(--muted-foreground)", fontSize: "11px" },
  ".cm-step-card-key": {
    fontFamily: "var(--font-mono)",
    fontWeight: "600",
    color: "var(--foreground)",
    overflowWrap: "anywhere",
  },
  ".cm-step-card-detail": { color: "var(--muted-foreground)", overflowWrap: "anywhere" },
  ".cm-step-card-open": {
    alignSelf: "flex-start",
    marginTop: "6px",
    padding: "2px 8px",
    border: "1px solid var(--border)",
    borderRadius: "6px",
    background: "transparent",
    color: "var(--foreground)",
    font: "inherit",
    cursor: "pointer",
  },
  ".cm-step-card-open:hover": { backgroundColor: "var(--muted)" },
  ".cm-step-card-open:focus-visible": { outline: "2px solid var(--ring)", outlineOffset: "1px" },
});

/**
 * The marks of the steps of a workflow in its code: give them its outline with `setOutline`.
 * `openPart` opens the drawer of a part, from its card.
 */
export function stepMarks(openPart?: (node: OutlineNode) => void): Extension {
  return [
    marksField,
    cardField,
    marksGutter,
    methodHover,
    cardKeys,
    marksTheme,
    openPart ? openPartFacet.of(openPart) : [],
  ];
}
